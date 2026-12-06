// The engine's source of truth is src/analysis.js; scripts/build.mjs copies it
// next to this file so the deployed public/ directory is self-contained.
import { parseRepo, pickFiles, analyse, gradeFor } from './analysis.js';

const API_ROOT = 'https://api.github.com';
const RAW_ROOT = 'https://raw.githubusercontent.com';
const MAX_FILE_BYTES = 80 * 1024;
const MAX_TOTAL_BYTES = 600 * 1024;
const BATCH_SIZE = 4;
const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 52;

const form = document.getElementById('scan-form');
const input = document.getElementById('repo-input');
const input2 = document.getElementById('repo-input-2');
const button = document.getElementById('scan-btn');
const progress = document.getElementById('progress');
const errorBox = document.getElementById('error');
const result = document.getElementById('result');
const resultHeading = document.getElementById('result-heading');

const gauge = document.getElementById('gauge');
const gaugeFill = document.getElementById('gauge-fill');
const scoreValue = document.getElementById('score-value');
const scoreSr = document.getElementById('score-sr');
const repoLink = document.getElementById('repo-link');
const repoName = document.getElementById('repo-name');
const gradeValue = document.getElementById('grade-value');
const summary = document.getElementById('summary');
const tally = document.getElementById('tally');
const coverage = document.getElementById('coverage');
const findingsWrap = document.getElementById('findings');
const findingsTitle = document.getElementById('findings-title');
const resultOffer = document.getElementById('resultOffer');
const share = document.getElementById('share');
const shareLink = document.getElementById('share-link');
const copyBtn = document.getElementById('copy-btn');
const copyStatus = document.getElementById('copy-status');

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let scanning = false;
let scanToken = 0;

/* helpers */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function copyText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const text = String(value)
    .replace(/\s*[\u2014\u2013]\s*/g, ', ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return text || fallback;
}

function setProgress(message) {
  progress.textContent = message;
  progress.hidden = false;
}

function clearProgress() {
  progress.hidden = true;
  progress.textContent = '';
}

function clearError() {
  errorBox.hidden = true;
  errorBox.replaceChildren();
  input.removeAttribute('aria-invalid');
}

function showError(title, detail) {
  clearProgress();
  errorBox.replaceChildren();
  errorBox.append(el('strong', null, title));
  if (detail) errorBox.append(el('p', null, detail));
  errorBox.hidden = false;
  input.setAttribute('aria-invalid', 'true');
}

function setBusy(isBusy) {
  scanning = isBusy;
  button.disabled = isBusy;
  button.textContent = isBusy ? 'Scanning…' : 'Scan repo';
  form.setAttribute('aria-busy', isBusy ? 'true' : 'false');
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function capitalise(value) {
  const text = copyText(value);
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

function formatGrade(grade) {
  if (grade === null || grade === undefined) return '';
  if (typeof grade === 'string' || typeof grade === 'number') return copyText(grade);
  if (typeof grade === 'object') {
    const value = grade.label ?? grade.grade ?? grade.name;
    return value === undefined || value === null ? '' : copyText(value);
  }
  return '';
}

function severityCounts(findings) {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const finding of findings) {
    const severity = String(finding && finding.severity ? finding.severity : '').toLowerCase();
    if (severity in counts) counts[severity] += 1;
  }
  return counts;
}

function joinCounts(parts) {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function listSentence(counts) {
  const parts = [];
  if (counts.high > 0) parts.push(`${counts.high} high`);
  if (counts.medium > 0) parts.push(`${counts.medium} medium`);
  if (counts.low > 0) parts.push(`${counts.low} low`);
  return joinCounts(parts);
}

function coverageText(value, sampledCount, totalPaths, bytesRead) {
  if (typeof value === 'string' && value.trim()) return copyText(value);
  let sampled = sampledCount;
  let total = totalPaths;
  let extra = '';
  if (value && typeof value === 'object') {
    sampled = numberOr(
      value.sampled,
      numberOr(value.sampledFiles, numberOr(value.filesSampled, numberOr(value.files, sampled)))
    );
    total = numberOr(value.total, numberOr(value.totalFiles, numberOr(value.treeFiles, total)));
    if (value.truncated === true) extra = ' The file tree was truncated by GitHub.';
  }
  const kb = Math.round((bytesRead || 0) / 1024);
  const read = kb > 0 ? ` (${kb} KB read)` : '';
  return `Sampled ${sampled} of ${total} files${read}.${extra}`;
}

function pathUrl(owner, repo, branch, path) {
  const safePath = String(path).split('/').map(encodeURIComponent).join('/');
  const safeBranch = String(branch || 'HEAD').split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${safeBranch}/${safePath}`;
}

/* GitHub */

class ScanError extends Error {
  constructor(title, detail) {
    super(title);
    this.title = title;
    this.detail = detail;
  }
}

function errorFromResponse(response, body) {
  const message = body && typeof body.message === 'string' ? body.message : '';
  const remaining = response.headers.get('x-ratelimit-remaining');
  const limited =
    response.status === 429 ||
    (response.status === 403 && (remaining === '0' || /rate limit/i.test(message)));

  if (limited) {
    return new ScanError(
      'GitHub rate limit reached',
      'Unauthenticated GitHub allows 60 API requests per hour per IP address. Wait for the hour to reset, or try again from another network.'
    );
  }
  if (response.status === 404) {
    return new ScanError(
      'Repository not available',
      'GitHub returned 404. The repository may be private, renamed or misspelled. Ship Readiness can only read public repositories.'
    );
  }
  if (response.status === 409) {
    return new ScanError(
      'Repository is empty',
      'GitHub reports no commits on the default branch, so there is nothing to scan yet.'
    );
  }
  if (response.status === 451) {
    return new ScanError(
      'Repository not available',
      'GitHub will not serve this repository. It may be blocked for legal reasons.'
    );
  }
  const detail = message
    ? `GitHub returned ${response.status}: ${message}`
    : `GitHub returned an unexpected error (${response.status}). Try again shortly.`;
  return new ScanError('GitHub request failed', detail);
}

async function getJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    });
  } catch (error) {
    throw new ScanError(
      error && error.name === 'AbortError' ? 'GitHub did not respond' : 'Could not reach GitHub',
      error && error.name === 'AbortError'
        ? 'The request took longer than 20 seconds. Try again, or try a smaller repository.'
        : 'The request failed before a response arrived. Check your connection and try again.'
    );
  } finally {
    clearTimeout(timer);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw errorFromResponse(response, body);
  return body;
}

async function getRepoMeta(owner, repo) {
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
}

async function getTree(owner, repo, branch) {
  // A ref can contain slashes (feature/x); encode each segment, not the slash.
  const ref = String(branch || 'HEAD')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${ref}?recursive=1`);
}

async function fetchRawFile(owner, repo, branch, path) {
  const safePath = String(path).split('/').map(encodeURIComponent).join('/');
  const safeBranch = String(branch || 'HEAD').split('/').map(encodeURIComponent).join('/');
  const url = `${RAW_ROOT}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${safeBranch}/${safePath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_FILE_BYTES) return null;
    return { path, bytes: buffer.byteLength, text: new TextDecoder('utf-8').decode(buffer) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function sampleFiles(owner, repo, branch, chosen) {
  const files = {};
  let bytesRead = 0;
  let exceededBudget = false;

  for (let index = 0; index < chosen.length; index += BATCH_SIZE) {
    const batch = chosen.slice(index, index + BATCH_SIZE);
    const fetched = await Promise.all(batch.map((path) => fetchRawFile(owner, repo, branch, path)));
    for (const item of fetched) {
      if (!item) continue;
      if (bytesRead + item.bytes > MAX_TOTAL_BYTES) {
        exceededBudget = true;
        continue;
      }
      files[item.path] = item.text;
      bytesRead += item.bytes;
    }
    if (exceededBudget) break;
  }

  return { files, bytesRead };
}

/* rendering */

function renderGauge(score, tone) {
  const safeScore = Math.min(100, Math.max(0, numberOr(score, 0)));
  const offset = GAUGE_CIRCUMFERENCE * (1 - safeScore / 100);
  gaugeFill.style.strokeDashoffset = String(offset);
  scoreValue.textContent = String(Math.round(safeScore));
  scoreSr.textContent = `Risk score ${Math.round(safeScore)} out of 100.`;
  gauge.dataset.band = tone === 'high' ? 'high' : tone === 'medium' ? 'medium' : 'low';
}

function renderTally(counts) {
  tally.replaceChildren();
  const rows = [
    ['high', 'High'],
    ['medium', 'Medium'],
    ['low', 'Low'],
  ];
  for (const [key, label] of rows) {
    const item = el('li');
    const dot = el('span', `dot ${key}`);
    dot.setAttribute('aria-hidden', 'true');
    const count = el('b', null, String(counts[key]));
    item.append(dot, document.createTextNode(`${label} `), count);
    tally.append(item);
  }
}

function findingRow(label, content) {
  const row = el('div', 'row');
  row.append(el('dt', null, label));
  const value = el('dd');
  if (content instanceof Node) value.append(content);
  else value.textContent = content;
  row.append(value);
  return row;
}

function evidenceNode(evidence, resolve) {
  const items = Array.isArray(evidence) ? evidence : [];
  const list = el('ul', 'evidence-list');
  for (const raw of items) {
    const path = typeof raw === 'string' ? raw : raw && typeof raw.path === 'string' ? raw.path : '';
    if (!path) continue;
    const where = resolve(path);
    const item = el('li');
    const link = el('a', null, path);
    link.href = pathUrl(where.owner, where.repo, where.branch, where.path);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = `Open ${path} on GitHub`;
    item.append(link);
    list.append(item);
  }
  if (list.children.length === 0) {
    return el('span', 'evidence-empty', 'No individual file. This finding is about the repository as a whole.');
  }
  return list;
}

function renderFindings(findings, resolve) {
  findingsWrap.replaceChildren();
  findingsTitle.textContent = findings.length > 0 ? `Findings (${findings.length})` : 'Findings';

  if (findings.length === 0) {
    const clean = el('div', 'clean');
    clean.append(
      el('strong', null, 'No findings in this sample.'),
      el(
        'p',
        null,
        'Every check ran against the files that were read and none of them fired. That is not a clean bill of health. The scan reads a sample, and it cannot see how the code behaves. Read what it cannot do before relying on this result.'
      )
    );
    findingsWrap.append(clean);
    return;
  }

  const rank = { high: 0, medium: 1, low: 2 };
  const ordered = findings.slice().sort((a, b) => {
    const aRank = rank[String(a && a.severity).toLowerCase()] ?? 3;
    const bRank = rank[String(b && b.severity).toLowerCase()] ?? 3;
    if (aRank !== bRank) return aRank - bRank;
    return numberOr(b && b.points, 0) - numberOr(a && a.points, 0);
  });

  ordered.forEach((finding, index) => {
    const severity = String(finding && finding.severity ? finding.severity : 'low').toLowerCase();
    const article = el('article', `finding ${severity}`);
    const headingId = `finding-title-${index}`;
    article.setAttribute('aria-labelledby', headingId);

    const head = el('div', 'finding-head');
    const badge = el('span', `sev ${severity}`, severity === 'high' ? 'High' : severity === 'medium' ? 'Medium' : 'Low');
    const title = el('h3', null, copyText(finding && finding.title, 'Untitled finding'));
    title.id = headingId;
    head.append(badge, title);
    article.append(head);

    const description = el('dl');
    description.append(
      findingRow('What was checked', copyText(finding && finding.checked, 'Not stated.')),
      findingRow('Why it matters', copyText(finding && finding.why, 'Not stated.')),
      findingRow('Confidence', capitalise(finding && finding.confidence) || 'Unknown'),
      findingRow('Limitation', copyText(finding && finding.limitation, 'Not stated.')),
      findingRow('Evidence', evidenceNode(finding && finding.evidence, resolve))
    );
    article.append(description);
    findingsWrap.append(article);
  });
}

function shareUrlFor(repos) {
  const first = `${repos[0].parsed.owner}/${repos[0].parsed.repo}`;
  try {
    const url = new URL(window.location.href);
    const search = new URLSearchParams();
    search.set('repo', first);
    repos.slice(1).forEach((r) => search.append('repo2', `${r.parsed.owner}/${r.parsed.repo}`));
    url.search = search.toString();
    url.hash = '';
    return url.toString();
  } catch {
    return `?repo=${encodeURIComponent(first)}`;
  }
}

function makeResolver(repos) {
  const primary = repos[0];
  const others = repos.slice(1);
  return (path) => {
    for (const r of others) {
      const prefix = `${r.parsed.repo}/`;
      if (path.startsWith(prefix)) {
        return {
          owner: r.parsed.owner,
          repo: r.parsed.repo,
          branch: r.branch,
          path: path.slice(prefix.length),
        };
      }
    }
    return { owner: primary.parsed.owner, repo: primary.parsed.repo, branch: primary.branch, path };
  };
}

function renderResult({ meta, paths, files, analysis, repos, bytesRead }) {
  const findings = Array.isArray(analysis && analysis.findings) ? analysis.findings : [];
  const counts = severityCounts(findings);
  const score = numberOr(analysis && analysis.score, 0);
  const gradeObject =
    analysis && analysis.grade && typeof analysis.grade === 'object'
      ? analysis.grade
      : typeof gradeFor === 'function'
        ? gradeFor(score)
        : null;
  const grade = formatGrade(gradeObject) || '-';

  const labels = repos.map((r) => `${r.parsed.owner}/${r.parsed.repo}`);
  const primary = repos[0];

  repoName.textContent = labels.join(' + ');
  repoLink.href = `https://github.com/${encodeURIComponent(primary.parsed.owner)}/${encodeURIComponent(primary.parsed.repo)}`;
  repoLink.title = labels.join(' + ');
  gradeValue.textContent = grade;

  renderGauge(score, gradeObject && gradeObject.tone);
  renderTally(counts);

  const gradeLine = copyText(gradeObject && gradeObject.line);
  const scopeNote =
    labels.length > 1 ? ` Two repositories were read as one codebase (${labels.join(' and ')}).` : '';
  const countsSentence =
    findings.length === 0
      ? 'No findings in the sampled files.'
      : `${findings.length} ${findings.length === 1 ? 'finding' : 'findings'} in the sampled files (${listSentence(counts)}), ordered from most to least serious.`;
  summary.textContent = [gradeLine, countsSentence, scopeNote].filter(Boolean).join(' ');

  const totalPaths = Array.isArray(paths) ? paths.length : 0;
  coverage.textContent = coverageText(analysis && analysis.coverage, Object.keys(files).length, totalPaths, bytesRead);

  renderFindings(findings, makeResolver(repos));

  const url = shareUrlFor(repos);
  shareLink.value = url;
  copyStatus.textContent = '';
  copyBtn.textContent = 'Copy link';
  share.hidden = false;
  try {
    window.history.replaceState(null, '', url);
  } catch {
    /* History can fail on file://; the scan still works. */
  }

  result.setAttribute('data-score', String(Math.round(score)));
  result.setAttribute('data-grade', grade);
  result.setAttribute('data-findings', String(findings.length));
  if (resultOffer) resultOffer.hidden = findings.length === 0;

  result.hidden = false;
  resultHeading.focus({ preventScroll: true });
  result.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
}

/* main flow */

const MAX_FILES_TOTAL = 40;

async function readRepo(parsed, token) {
  setProgress(`Contacting GitHub for ${parsed.repo}`);
  const meta = await getRepoMeta(parsed.owner, parsed.repo);
  if (token !== scanToken) return null;

  const branch = meta && meta.default_branch ? meta.default_branch : 'HEAD';

  setProgress(`Reading the file tree for ${parsed.repo}`);
  const tree = await getTree(parsed.owner, parsed.repo, branch);
  if (token !== scanToken) return null;

  const entries = tree && Array.isArray(tree.tree) ? tree.tree : [];
  const paths = entries
    .filter((entry) => entry && entry.type === 'blob' && typeof entry.path === 'string')
    .map((entry) => entry.path);

  if (paths.length === 0) {
    throw new ScanError(
      `Repository ${parsed.owner}/${parsed.repo} is empty`,
      'There are no files on its default branch, so there is nothing to scan.'
    );
  }

  return { parsed, meta, tree, branch, paths };
}

/** Even share of the sample budget, with leftovers filling any shortfall. */
function allocateSample(picks) {
  const share = Math.ceil(MAX_FILES_TOTAL / picks.length);
  const taken = picks.map((list) => list.slice(0, share));
  let remaining = MAX_FILES_TOTAL - taken.reduce((n, list) => n + list.length, 0);
  for (let i = 0; i < picks.length && remaining > 0; i += 1) {
    if (picks[i].length <= taken[i].length) continue;
    const extra = picks[i].slice(taken[i].length, taken[i].length + remaining);
    taken[i] = taken[i].concat(extra);
    remaining -= extra.length;
  }
  return taken;
}

async function runScan(rawInput, rawInput2) {
  if (scanning) return;
  clearError();
  result.hidden = true;
  setBusy(true);
  const token = ++scanToken;

  let parsed;
  try {
    parsed = typeof parseRepo === 'function' ? parseRepo(String(rawInput || '').trim()) : null;
  } catch {
    parsed = null;
  }

  if (!parsed || !parsed.owner || !parsed.repo) {
    setBusy(false);
    showError(
      'Enter a repository',
      'Use owner/repository, for example octocat/hello-world, or paste the full GitHub URL.'
    );
    input.focus();
    return;
  }

  let parsedSecond = null;
  const secondInput = String(rawInput2 || '').trim();
  if (secondInput) {
    try {
      parsedSecond = parseRepo(secondInput);
    } catch {
      parsedSecond = null;
    }
    if (!parsedSecond || !parsedSecond.owner) {
      setBusy(false);
      showError(
        'The second repository does not look right',
        'Leave it empty, or use owner/repository for the second one as well.'
      );
      if (input2) input2.focus();
      return;
    }
    if (parsedSecond.owner === parsed.owner && parsedSecond.repo === parsed.repo) {
      setBusy(false);
      showError('The same repository twice', 'Remove the second one, or enter a different repository.');
      return;
    }
  }

  try {
    const targets = parsedSecond ? [parsed, parsedSecond] : [parsed];
    const scans = [];
    for (const target of targets) {
      const scan = await readRepo(target, token);
      if (!scan) return;
      scans.push(scan);
    }

    const picks = scans.map((scan) => {
      let chosen = [];
      try {
        chosen = typeof pickFiles === 'function' ? pickFiles(scan.paths) : [];
      } catch {
        chosen = [];
      }
      return Array.isArray(chosen) ? chosen.filter((path) => typeof path === 'string' && path) : [];
    });

    if (picks.every((list) => list.length === 0)) {
      throw new ScanError(
        'Nothing to sample',
        'The repository has files, but none that Ship Readiness recognises as source or configuration. It may be a data, media or documentation repository.'
      );
    }

    const allocated = allocateSample(picks);
    const mergedPaths = [];
    const mergedFiles = {};
    let bytesRead = 0;
    let truncated = false;

    for (let i = 0; i < scans.length; i += 1) {
      const scan = scans[i];
      const chosen = allocated[i];
      if (scan.tree && scan.tree.truncated) truncated = true;
      // One namespace per repository: the second is read as a subdirectory, so
      // two package.json files cannot collapse into one entry.
      const prefix = i === 0 ? '' : `${scan.parsed.repo}/`;
      mergedPaths.push(...scan.paths.map((path) => prefix + path));
      if (chosen.length === 0) continue;

      setProgress(`Fetching ${chosen.length} sampled ${chosen.length === 1 ? 'file' : 'files'} from ${scan.parsed.repo}`);
      const sampled = await sampleFiles(scan.parsed.owner, scan.parsed.repo, scan.branch, chosen);
      if (token !== scanToken) return;

      bytesRead += sampled.bytesRead || 0;
      for (const [path, text] of Object.entries(sampled.files || {})) {
        // The second repository is read as a subdirectory of the first, so two
        // package.json files or two .env files cannot collide.
        mergedFiles[prefix + path] = text;
      }
    }

    if (Object.keys(mergedFiles).length === 0) {
      throw new ScanError(
        'Could not read the sampled files',
        'The files could not be fetched from GitHub. They may have moved, or the raw file host may be busy. Try again in a moment.'
      );
    }

    setProgress('Scoring');
    const metaForAnalysis = {
      ...(scans[0].meta || {}),
      truncated,
    };
    const analysis = analyse({ meta: metaForAnalysis, paths: mergedPaths, files: mergedFiles });
    if (token !== scanToken) return;

    renderResult({
      meta: metaForAnalysis,
      paths: mergedPaths,
      files: mergedFiles,
      analysis: analysis || {},
      repos: scans.map(({ parsed: p, branch }) => ({ parsed: p, branch })),
      bytesRead,
    });

    input.value = `${parsed.owner}/${parsed.repo}`;
    if (input2) input2.value = parsedSecond ? `${parsedSecond.owner}/${parsedSecond.repo}` : '';
    clearProgress();
  } catch (error) {
    if (token !== scanToken) return;
    if (error instanceof ScanError) {
      showError(error.title, error.detail);
    } else {
      console.error(error);
      showError(
        'The scan could not finish',
        'Something failed while reading or scoring this repository. Try again. If it keeps happening, the repository may use a layout Ship Readiness does not handle.'
      );
    }
  } finally {
    if (token === scanToken) setBusy(false);
  }
}

/* events */

form.addEventListener('submit', (event) => {
  event.preventDefault();
  runScan(input.value, input2 ? input2.value : '').catch((error) => {
    console.error(error);
    setBusy(false);
  });
});

copyBtn.addEventListener('click', async () => {
  const value = shareLink.value;
  if (!value) return;
  let copied = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      copied = true;
    } else {
      shareLink.focus();
      shareLink.select();
      copied = document.execCommand('copy');
    }
  } catch {
    copied = false;
  }
  if (copied) {
    copyStatus.textContent = 'Link copied. Paste it into an email or a proposal.';
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => {
      copyBtn.textContent = 'Copy link';
    }, 2400);
  } else {
    shareLink.focus();
    shareLink.select();
    copyStatus.textContent = 'Select the link and copy it from the field.';
  }
});

input.addEventListener('input', () => {
  if (!errorBox.hidden) clearError();
});

/* load from ?repo=owner/name */

const params = new URLSearchParams(window.location.search);
const repoParam = params.get('repo');
const repo2Param = params.get('repo2');
if (repoParam) {
  input.value = repoParam;
  if (repo2Param && input2) input2.value = repo2Param;
  runScan(repoParam, repo2Param || '');
}
