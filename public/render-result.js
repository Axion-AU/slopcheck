/* DOM result rendering helpers for Slopcheck scanner. */

const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 52;

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function copyText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const text = String(value)
    .replace(/\s*[\u2014\u2013]\s*/g, ', ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return text || fallback;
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

function listSentence(counts) {
  const parts = [];
  if (counts.high > 0) parts.push(`${counts.high} high`);
  if (counts.medium > 0) parts.push(`${counts.medium} medium`);
  if (counts.low > 0) parts.push(`${counts.low} low`);
  if (parts.length <= 1) return parts[0] || '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function coverageText(value, sampledCount, totalPaths, bytesRead) {
  if (typeof value === 'string' && value.trim()) return copyText(value);
  let sampled = sampledCount;
  let total = totalPaths;
  let extra = '';
  if (value && typeof value === 'object') {
    sampled = numberOr(value.sampled, numberOr(value.sampledFiles, numberOr(value.files, sampled)));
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

export async function copyString(text) {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* Fall through to textarea copy fallback below. */
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'absolute';
    ta.style.left = '-9999px';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function buildSummaryText({ owner, repo, score, grade, findings, sampledCount, totalPaths, shareUrl }) {
  const lines = [
    `Slopcheck scan: ${owner}/${repo}`,
    `Risk index: ${Math.round(score)}/100 (lower is better; ${grade})`,
    `Coverage: sampled ${sampledCount} of ${totalPaths} files`,
    `Link: ${shareUrl}`,
    '',
  ];
  if (findings.length === 0) {
    lines.push('No structural findings fired in the 40-file sample.');
  } else {
    lines.push(`Findings (${findings.length}):`);
    for (const f of findings) {
      const ev = Array.isArray(f.evidence) && f.evidence.length ? ` [${f.evidence.join(', ')}]` : '';
      lines.push(`- [${String(f.severity || 'low').toUpperCase()}] ${copyText(f.title)}${ev}`);
    }
  }
  lines.push('', 'Note: Heuristic static scan, not a security audit.');
  return lines.join('\n');
}

function renderTally(tallyEl, counts) {
  tallyEl.replaceChildren();
  for (const [key, label] of [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]) {
    const item = el('li');
    const dot = el('span', `dot ${key}`);
    dot.setAttribute('aria-hidden', 'true');
    const count = el('b', null, String(counts[key]));
    item.append(dot, document.createTextNode(`${label} `), count);
    tallyEl.append(item);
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

function evidenceNode(evidence, owner, repo, branch) {
  const list = el('ul', 'evidence-list');
  for (const raw of Array.isArray(evidence) ? evidence : []) {
    const path = typeof raw === 'string' ? raw : raw && typeof raw.path === 'string' ? raw.path : '';
    if (!path) continue;
    const item = el('li');
    const link = el('a', null, path);
    link.href = pathUrl(owner, repo, branch, path);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = `Open ${path} on GitHub`;
    item.append(link);
    list.append(item);
  }
  if (list.children.length === 0) {
    return el('span', 'evidence-empty', 'No individual file. This finding covers the repository tree.');
  }
  return list;
}

function renderFindings(findingsWrap, findingsTitle, findings, owner, repo, branch) {
  findingsWrap.replaceChildren();
  findingsTitle.textContent = findings.length > 0 ? `Findings (${findings.length})` : 'Findings';

  if (findings.length === 0) {
    const clean = el('div', 'clean');
    clean.append(
      el('strong', null, 'No findings in this sample.'),
      el(
        'p',
        null,
        'Every check ran against the 40-file sample and none fired. Order the full-tree report if you need architecture, CI, and complete-tree verification.'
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
      findingRow('Scope note', copyText(finding && finding.limitation, 'Not stated.')),
      findingRow('Evidence', evidenceNode(finding && finding.evidence, owner, repo, branch))
    );
    article.append(description);
    findingsWrap.append(article);
  });
}

export function renderResultView(dom, { meta, paths, files, analysis, parsed, bytesRead, gradeFor }) {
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

  const repoFull = `${parsed.owner}/${parsed.repo}`;
  const repoUrl = `https://github.com/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  dom.repoName.textContent = repoFull;
  dom.repoLink.href = repoUrl;
  dom.gradeValue.textContent = grade;

  const safeScore = Math.min(100, Math.max(0, score));
  dom.gaugeFill.style.strokeDashoffset = String(GAUGE_CIRCUMFERENCE * (1 - safeScore / 100));
  dom.scoreValue.textContent = String(Math.round(safeScore));
  dom.scoreSr.textContent = `Risk index ${Math.round(safeScore)} out of 100 (lower is better).`;
  dom.gauge.dataset.band =
    gradeObject && gradeObject.tone === 'high'
      ? 'high'
      : gradeObject && gradeObject.tone === 'medium'
        ? 'medium'
        : 'low';

  renderTally(dom.tally, counts);

  const gradeLine = copyText(gradeObject && gradeObject.line);
  const countsSentence =
    findings.length === 0
      ? 'No findings in the sampled files.'
      : `${findings.length} ${findings.length === 1 ? 'finding' : 'findings'} in the sampled files (${listSentence(counts)}), ordered by weight.`;
  dom.summary.textContent = [gradeLine, countsSentence].filter(Boolean).join(' ');

  const totalPaths = Array.isArray(paths) ? paths.length : 0;
  const sampledCount = Object.keys(files).length;
  dom.coverage.textContent = coverageText(analysis && analysis.coverage, sampledCount, totalPaths, bytesRead);

  renderFindings(dom.findingsWrap, dom.findingsTitle, findings, parsed.owner, parsed.repo, meta.default_branch || 'HEAD');

  if (dom.resultCtaTitle && dom.resultCtaDetail) {
    const unread = Math.max(0, totalPaths - sampledCount);
    dom.resultCtaTitle.textContent = '';
    dom.resultCtaTitle.append(el('strong', null, `Get the full-tree report and ticket backlog for ${repoFull}`));
    dom.resultCtaDetail.textContent = unread > 0
      ? `This browser scan inspected ${sampledCount} of ${totalPaths} files (${unread} outside sample). The A$79 package reads all ${totalPaths} files, maps CI and module seams, and emails a PDF plus a Markdown backlog.`
      : `The A$79 package runs full-tree module depth, CI gate, and lockfile licence checks on ${repoFull}, then emails a PDF and Markdown ticket backlog.`;
  }

  return { score, grade, findings, totalPaths, sampledCount, repoUrl };
}
