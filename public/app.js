// The engine's source of truth is src/analysis.js; scripts/build.mjs copies it
// next to this file so the deployed public/ directory is self-contained.
import { parseRepo, pickFiles, analyse, gradeFor } from './analysis.js';
import { ScanError, getRepoMeta, getTree, sampleFiles } from './github.js';
import { el, buildSummaryText, copyString, renderResultView } from './render-result.js';

const form = document.getElementById('scan-form');
const input = document.getElementById('repo-input');
const button = document.getElementById('scan-btn');
const exampleBtn = document.getElementById('example-btn');
const progress = document.getElementById('progress');
const progressLabel = document.getElementById('progress-label');
const progressFill = document.getElementById('progress-fill');
const errorBox = document.getElementById('error');
const result = document.getElementById('result');
const resultHeading = document.getElementById('result-heading');

const dom = {
  gauge: document.getElementById('gauge'),
  gaugeFill: document.getElementById('gauge-fill'),
  scoreValue: document.getElementById('score-value'),
  scoreSr: document.getElementById('score-sr'),
  repoLink: document.getElementById('repo-link'),
  repoName: document.getElementById('repo-name'),
  gradeValue: document.getElementById('grade-value'),
  summary: document.getElementById('summary'),
  tally: document.getElementById('tally'),
  coverage: document.getElementById('coverage'),
  findingsWrap: document.getElementById('findings'),
  findingsTitle: document.getElementById('findings-title'),
  resultCtaTitle: document.getElementById('result-cta-title'),
  resultCtaDetail: document.getElementById('result-cta-detail'),
};

const share = document.getElementById('share');
const shareLink = document.getElementById('share-link');
const copyBtn = document.getElementById('copy-btn');
const copySummaryBtn = document.getElementById('copy-summary-btn');
const printBtn = document.getElementById('print-btn');
const copyStatus = document.getElementById('copy-status');
const copyRepoUrlBtn = document.getElementById('copy-repo-url-btn');

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let scanning = false;
let scanToken = 0;
let lastSummaryText = '';
let lastRepoUrl = '';

function setProgress(message, percent = 25) {
  if (progressLabel) progressLabel.textContent = message;
  if (progressFill) progressFill.style.width = `${Math.min(100, Math.max(8, percent))}%`;
  progress.hidden = false;
}

function clearProgress() {
  progress.hidden = true;
  if (progressLabel) progressLabel.textContent = '';
  if (progressFill) progressFill.style.width = '0%';
}

function clearError() {
  errorBox.hidden = true;
  errorBox.replaceChildren();
  input.removeAttribute('aria-invalid');
}

function errorKind(title) {
  if (title === 'Enter a repository') return 'invalid_input';
  if (title === 'Repository is empty') return 'empty_repository';
  if (title === 'Nothing to sample') return 'nothing_to_sample';
  if (title === 'Could not read the sampled files') return 'fetch_failed';
  return 'scan_error';
}

function showError(title, detail) {
  clearProgress();
  errorBox.replaceChildren();
  errorBox.append(el('strong', null, title));
  errorBox.dataset.analyticsError = errorKind(title);
  if (detail) errorBox.append(el('p', null, detail));
  errorBox.hidden = false;
  input.setAttribute('aria-invalid', 'true');
}

function setBusy(isBusy) {
  scanning = isBusy;
  button.disabled = isBusy;
  if (exampleBtn) exampleBtn.disabled = isBusy;
  button.textContent = isBusy ? 'Scanning...' : 'Scan repo';
  form.setAttribute('aria-busy', isBusy ? 'true' : 'false');
}

function shareUrlFor(owner, repo) {
  try {
    const url = new URL(window.location.href);
    url.search = `?repo=${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    url.hash = '';
    return url.toString();
  } catch {
    return `?repo=${encodeURIComponent(`${owner}/${repo}`)}`;
  }
}

async function runScan(rawInput) {
  if (scanning) return;
  clearError();
  result.hidden = true;
  setBusy(true);
  const token = ++scanToken;

  let parsed = null;
  try {
    parsed = parseRepo(String(rawInput || '').trim());
  } catch {
    parsed = null;
  }

  if (!parsed || !parsed.owner || !parsed.repo) {
    setBusy(false);
    showError(
      'Enter a repository',
      'Use owner/repository, for example Axion-AU/zetto, or paste the full GitHub URL.'
    );
    input.focus();
    return;
  }

  try {
    setProgress('Contacting GitHub', 20);
    const meta = await getRepoMeta(parsed.owner, parsed.repo);
    if (token !== scanToken) return;

    const branch = meta && meta.default_branch ? meta.default_branch : 'HEAD';
    setProgress('Reading the file tree', 45);
    const tree = await getTree(parsed.owner, parsed.repo, branch);
    if (token !== scanToken) return;

    const entries = tree && Array.isArray(tree.tree) ? tree.tree : [];
    const paths = entries
      .filter((entry) => entry && entry.type === 'blob' && typeof entry.path === 'string')
      .map((entry) => entry.path);

    if (paths.length === 0) {
      throw new ScanError('Repository is empty', 'There are no files on the default branch, so there is nothing to scan.');
    }

    const chosen = (pickFiles(paths) || []).filter((p) => typeof p === 'string' && p);
    if (chosen.length === 0) {
      throw new ScanError('Nothing to sample', 'This repository has files, but none that Slopcheck recognises as source or configuration.');
    }

    setProgress(`Fetching ${chosen.length} sampled ${chosen.length === 1 ? 'file' : 'files'}`, 72);
    const sampled = await sampleFiles(parsed.owner, parsed.repo, branch, chosen);
    if (token !== scanToken) return;

    if (Object.keys(sampled.files).length === 0) {
      throw new ScanError('Could not read the sampled files', 'The files could not be fetched from GitHub. Try again in a moment.');
    }

    setProgress('Scoring findings', 94);
    const metaForAnalysis = { ...(meta || {}), truncated: !!(tree && tree.truncated) };
    const analysis = analyse({ meta: metaForAnalysis, paths, files: sampled.files });
    if (token !== scanToken) return;

    const rendered = renderResultView(dom, {
      meta: metaForAnalysis,
      paths,
      files: sampled.files,
      analysis: analysis || {},
      parsed,
      bytesRead: sampled.bytesRead,
      gradeFor,
    });

    const url = shareUrlFor(parsed.owner, parsed.repo);
    shareLink.value = url;
    copyStatus.textContent = '';
    copyBtn.textContent = 'Copy link';
    if (copySummaryBtn) copySummaryBtn.textContent = 'Copy summary';
    if (copyRepoUrlBtn) copyRepoUrlBtn.textContent = 'Copy repo URL';
    share.hidden = false;

    lastRepoUrl = rendered.repoUrl;
    lastSummaryText = buildSummaryText({
      owner: parsed.owner,
      repo: parsed.repo,
      score: rendered.score,
      grade: rendered.grade,
      findings: rendered.findings,
      sampledCount: rendered.sampledCount,
      totalPaths: rendered.totalPaths,
      shareUrl: url,
    });

    try {
      window.history.replaceState(null, '', url);
    } catch {
      /* ignore file:// history errors */
    }

    input.value = `${parsed.owner}/${parsed.repo}`;
    clearProgress();
    result.hidden = false;
    resultHeading.focus({ preventScroll: true });
    result.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
  } catch (error) {
    if (token !== scanToken) return;
    if (error instanceof ScanError) {
      showError(error.title, error.detail);
    } else {
      console.error(error);
      showError('The scan could not finish', 'Something failed while reading or scoring this repository. Try again.');
    }
  } finally {
    if (token === scanToken) setBusy(false);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  runScan(input.value).catch(() => setBusy(false));
});

if (exampleBtn) {
  exampleBtn.addEventListener('click', () => {
    input.value = 'Axion-AU/zetto';
    runScan('Axion-AU/zetto').catch(() => setBusy(false));
  });
}

copyBtn.addEventListener('click', async () => {
  if (!shareLink.value) return;
  const copied = await copyString(shareLink.value);
  if (copied) {
    copyStatus.textContent = 'Link copied. Paste it into an email or proposal.';
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => { copyBtn.textContent = 'Copy link'; }, 2400);
  } else {
    shareLink.focus();
    shareLink.select();
    copyStatus.textContent = 'Select the link and copy it from the field.';
  }
});

if (copySummaryBtn) {
  copySummaryBtn.addEventListener('click', async () => {
    const copied = await copyString(lastSummaryText);
    if (copied) {
      copyStatus.textContent = 'Plain-text summary copied to clipboard.';
      copySummaryBtn.textContent = 'Copied';
      window.setTimeout(() => { copySummaryBtn.textContent = 'Copy summary'; }, 2400);
    } else {
      copyStatus.textContent = 'Could not copy summary automatically.';
    }
  });
}

if (printBtn) {
  printBtn.addEventListener('click', () => window.print());
}

if (copyRepoUrlBtn) {
  copyRepoUrlBtn.addEventListener('click', async () => {
    const copied = await copyString(lastRepoUrl || input.value);
    if (copied) {
      copyRepoUrlBtn.textContent = 'Copied repo URL';
      window.setTimeout(() => { copyRepoUrlBtn.textContent = 'Copy repo URL'; }, 2400);
    }
  });
}

input.addEventListener('input', () => {
  if (!errorBox.hidden) clearError();
});

const repoParam = new URLSearchParams(window.location.search).get('repo');
if (repoParam) {
  input.value = repoParam;
  runScan(repoParam);
}
