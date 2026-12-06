import { runBrowserAssessment, pickBrowserFiles } from './assessment-engine.js';
import { ScanError, getRepoMeta, getTree, sampleFiles } from './github.js';
import { el, copyString, renderResultView } from './render-result.js';
import {
  appendLocalHistory, clearLocalHistory, historyEnabled, readLocalHistory,
  setHistoryEnabled,
} from './results-lib.js';
import { initSponsor } from './sponsor.js';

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
  repoName: document.getElementById('repo-name'),
  repoLink: document.getElementById('repo-link'),
  repoNote: document.getElementById('repo-note'),
  summary: document.getElementById('summary'),
  coverage: document.getElementById('coverage'),
  areaCards: document.getElementById('area-cards'),
  findingFilters: document.getElementById('finding-filters'),
  findings: document.getElementById('findings'),
  findingsTitle: document.getElementById('findings-title'),
  workingWell: document.getElementById('working-well'),
  upgradeTitle: document.getElementById('upgrade-title'),
  upgradeDetail: document.getElementById('upgrade-detail'),
  upgradeFiles: document.getElementById('upgrade-files'),
  upgradeTools: document.getElementById('upgrade-tools'),
  upgradeMore: document.getElementById('upgrade-more'),
};

const share = document.getElementById('share');
const shareLink = document.getElementById('share-link');
const copyBtn = document.getElementById('copy-btn');
const copySummaryBtn = document.getElementById('copy-summary-btn');
const printBtn = document.getElementById('print-btn');
const copyStatus = document.getElementById('copy-status');
const copyRepoUrlBtn = document.getElementById('copy-repo-url-btn');
const historyToggle = document.getElementById('history-toggle');
const clearHistoryBtn = document.getElementById('clear-history-btn');
const historyList = document.getElementById('history-list');
const historyStatus = document.getElementById('history-status');

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let scanning = false;
let scanToken = 0;
let lastMarkdown = '';
let lastRepoUrl = '';
let lastRepoFullName = '';

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function track(name, props) {
  const api = window.slopcheckAnalytics;
  if (api && typeof api.track === 'function') api.track(name, props || {});
}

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

function renderHistory() {
  if (!historyList) return;
  const entries = readLocalHistory(browserStorage());
  historyList.replaceChildren();
  if (!historyEnabled(browserStorage())) {
    historyList.append(el('p', 'muted', 'Local history is off. No scan is saved in this browser.'));
    return;
  }
  if (entries.length === 0) {
    historyList.append(el('p', 'muted', 'No scans saved yet.'));
    return;
  }
  const list = el('ul', 'plain-list');
  for (const entry of entries) {
    const item = el('li');
    const link = el('a', null, entry.repoFullName);
    link.href = `/?repo=${encodeURIComponent(entry.repoFullName)}`;
    item.append(link);
    list.append(item);
  }
  historyList.append(list);
}

async function runScan(rawInput) {
  if (scanning) return;
  clearError();
  result.hidden = true;
  setBusy(true);
  const token = ++scanToken;

  let parsed = null;
  try {
    parsed = parseRepoValue(String(rawInput || '').trim());
  } catch {
    parsed = null;
  }

  if (!parsed || !parsed.owner || !parsed.repo) {
    setBusy(false);
    showError('Enter a repository', 'Use owner/repository, for example Axion-AU/zetto, or paste the full GitHub URL.');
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

    const chosen = pickBrowserFiles(paths);
    if (chosen.length === 0) {
      throw new ScanError('Nothing to sample', 'This repository has files, but none that the browser scanner recognises.');
    }

    setProgress(`Fetching ${chosen.length} sampled ${chosen.length === 1 ? 'file' : 'files'}`, 72);
    const sampled = await sampleFiles(parsed.owner, parsed.repo, branch, chosen);
    if (token !== scanToken) return;

    if (Object.keys(sampled.files).length === 0) {
      throw new ScanError('Could not read the sampled files', 'The files could not be fetched from GitHub. Try again in a moment.');
    }

    setProgress('Checking all four areas', 94);
    const metaForEngine = {
      ...meta,
      bytesRead: sampled.bytesRead,
      truncated: !!(tree && tree.truncated),
    };
    const assessment = runBrowserAssessment({
      tree: { paths, files: sampled.files },
      meta: metaForEngine,
      commitSha: (meta && meta.sha) || branch,
      repoName: `${parsed.owner}/${parsed.repo}`,
    });
    if (token !== scanToken) return;

    const url = shareUrlFor(parsed.owner, parsed.repo);
    const view = renderResultView(dom, {
      parsed,
      meta: metaForEngine,
      assessment,
      backlog: assessment.backlog,
      executive: assessment.executive,
      tree: assessment.tree,
      sampledPaths: chosen,
    }, { shareUrl: url });

    shareLink.value = url;
    copyStatus.textContent = '';
    copyBtn.textContent = 'Copy link';
    copySummaryBtn.textContent = 'Copy Markdown summary';
    copyRepoUrlBtn.textContent = 'Copy repo URL';
    share.hidden = false;

    lastRepoUrl = `https://github.com/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
    lastMarkdown = view.markdown;
    lastRepoFullName = view.repoFullName;

    if (historyEnabled(browserStorage())) {
      appendLocalHistory(browserStorage(), { repoFullName: lastRepoFullName });
      renderHistory();
    }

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
    track('scan_completed', { areas: view.areaCards.length, findings: view.findings.length });
  } catch (error) {
    if (token !== scanToken) return;
    if (error instanceof ScanError) {
      showError(error.title, error.detail);
    } else {
      console.error(error);
      showError('The scan could not finish', 'Something failed while reading or checking this repository. Try again.');
    }
  } finally {
    if (token === scanToken) setBusy(false);
  }
}

function parseRepoValue(value) {
  const raw = String(value || '').trim().replace(/\.git$/, '');
  let match = raw.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
  if (!match) match = raw.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) throw new Error('invalid');
  const owner = match[1];
  const repo = match[2].replace(/\.git$/, '');
  if (!owner || !repo || owner.includes('..') || repo.includes('..')) throw new Error('invalid');
  return { owner, repo };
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
    track('share_copied', { method: 'link' });
    window.setTimeout(() => { copyBtn.textContent = 'Copy link'; }, 2400);
  } else {
    shareLink.focus();
    shareLink.select();
    copyStatus.textContent = 'Select the link and copy it from the field.';
  }
});

if (copySummaryBtn) {
  copySummaryBtn.addEventListener('click', async () => {
    const copied = await copyString(lastMarkdown);
    if (copied) {
      copyStatus.textContent = 'Markdown summary copied to clipboard.';
      copySummaryBtn.textContent = 'Copied';
      track('share_copied', { method: 'markdown' });
      window.setTimeout(() => { copySummaryBtn.textContent = 'Copy Markdown summary'; }, 2400);
    } else {
      copyStatus.textContent = 'Could not copy the summary automatically.';
    }
  });
}

if (printBtn) {
  printBtn.addEventListener('click', () => {
    track('share_copied', { method: 'print' });
    window.print();
  });
}

if (copyRepoUrlBtn) {
  copyRepoUrlBtn.addEventListener('click', async () => {
    const repoUrl = lastRepoUrl || (lastRepoFullName
      ? `https://github.com/${lastRepoFullName}`
      : input.value);
    const copied = await copyString(repoUrl);
    if (copied) {
      copyRepoUrlBtn.textContent = 'Copied repo URL';
      track('share_copied', { method: 'repo_url' });
      window.setTimeout(() => { copyRepoUrlBtn.textContent = 'Copy repo URL'; }, 2400);
    }
  });
}

if (historyToggle) {
  historyToggle.checked = historyEnabled(browserStorage());
  historyToggle.addEventListener('change', () => {
    const enabled = historyToggle.checked;
    setHistoryEnabled(browserStorage(), enabled);
    if (!enabled) clearLocalHistory(browserStorage());
    else if (lastRepoFullName) appendLocalHistory(browserStorage(), { repoFullName: lastRepoFullName });
    track(enabled ? 'history_enabled' : 'history_disabled', {});
    if (historyStatus) historyStatus.textContent = enabled
      ? 'On. Recent scans are saved only in this browser.'
      : 'Off. No scan is saved in this browser.';
    renderHistory();
  });
}

if (clearHistoryBtn) {
  clearHistoryBtn.addEventListener('click', () => {
    clearLocalHistory(browserStorage());
    track('history_cleared', {});
    if (historyStatus) historyStatus.textContent = 'Local history cleared.';
    renderHistory();
  });
}

input.addEventListener('input', () => {
  if (!errorBox.hidden) clearError();
});

const repoParam = new URLSearchParams(window.location.search).get('repo');
initSponsor();
renderHistory();
if (historyStatus && historyToggle) {
  historyStatus.textContent = historyToggle.checked
    ? 'On. Recent scans are saved only in this browser.'
    : 'Off. No scan is saved in this browser.';
}
if (repoParam) {
  input.value = repoParam;
  runScan(repoParam);
}
