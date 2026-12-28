/* SlopCheck Free unified browser scanner controller. */
import {
  buildPortableContract,
  formatAgentBrief,
  formatUnifiedPatchBundle,
  getEntitlement,
  ingestProjectSources,
  parseRepo,
  pickFiles,
  runBrowserAssessment,
  runPublicSitePreview,
} from './assessment-engine.js';
import { ScanError, getRepoMeta, getRepoRevision, getTree, sampleFiles } from './github.js';
import { updateScoreSharing } from './score-sharing.js';
import { updateResultAssessmentLinks } from './result-assessment-route.js';
import { mountSponsorSlot } from './ads.js';
import {
  el,
  buildSummaryText,
  copyString,
  renderFindingsList,
  renderResultView,
  renderUrlSurfaceView,
} from './render-result.js';
import { renderSitePreviewView } from './render-site-preview.js';

const HISTORY_KEY = 'slopcheck_local_history_v1';
const HISTORY_PREF_KEY = 'slopcheck_save_history_v1';

const form = document.getElementById('scan-form');
const input = document.getElementById('repo-input');
const urlInput = document.getElementById('url-input');
const zipFileInput = document.getElementById('zip-input');
const zipDropZone = document.getElementById('zip-dropzone');
const zipExportGuide = document.getElementById('zip-export-guide');
const sourceModeBtns = document.querySelectorAll('[data-source-mode]');
const githubPanel = document.getElementById('source-panel-github');
const zipPanel = document.getElementById('source-panel-zip');
const urlPanel = document.getElementById('source-panel-url');
const button = document.getElementById('scan-btn');
const zipPickerModal = document.getElementById('multi-repo-picker');
const zipPickerList = document.getElementById('multi-repo-options');

const progress = document.getElementById('progress');
const progressLabel = document.getElementById('progress-label');
const progressFill = document.getElementById('progress-fill');
const cancelScanBtn = document.getElementById('cancel-scan-btn');
const errorBox = document.getElementById('error');
const result = document.getElementById('result');
const resultHeading = document.getElementById('result-heading');
const sponsorSlot = document.getElementById('sponsor-slot');

const dom = {
  repoLink: document.getElementById('repo-link'),
  repoName: document.getElementById('repo-name'),
  repoNote: document.getElementById('repo-note'),
  gradeValue: document.getElementById('grade-value'),
  summary: document.getElementById('summary'),
  coverage: document.getElementById('coverage'),
  surfaceLimitations: document.getElementById('surface-limitations'),
  inventoryDetails: document.getElementById('inventory-details'),
  inventoryBody: document.getElementById('inventory-body'),
  areasGrid: document.getElementById('areas-grid'),
  workingWellWrap: document.getElementById('working-well'),
  areaFilters: document.querySelector('.area-filters'),
  findingsWrap: document.getElementById('findings'),
  findingsTitle: document.getElementById('findings-title'),
  remediationPanel: document.getElementById('remediation-panel'),
  remediationList: document.getElementById('remediation-list'),
  resultCtaTitle: document.getElementById('result-cta-title'),
  resultCtaDetail: document.getElementById('result-cta-detail'),
};

const filterBtns = document.querySelectorAll('[data-area-filter]');
const share = document.getElementById('share');
const sharePublicRow = document.getElementById('share-public-row');
const sharePrivateNote = document.getElementById('share-private-note');
const scoreSharing = document.getElementById('score-sharing');
const shareLink = document.getElementById('share-link');
const copyBtn = document.getElementById('copy-btn');
const copyAgentBtn = document.getElementById('copy-agent-btn');
const downloadJsonBtn = document.getElementById('download-json-btn');
const copySummaryBtn = document.getElementById('copy-summary-btn');
const printBtn = document.getElementById('print-btn');
const reportFeedbackBtn = document.getElementById('report-feedback-btn');
const copyStatus = document.getElementById('copy-status');
const copyRepoUrlBtn = document.getElementById('copy-repo-url-btn');
const resultStripeLink = document.getElementById('result-stripe-link');
const resultSourceIntakeLink = document.getElementById('result-source-intake-link');
const copyPatchBtn = document.getElementById('copy-patch-btn');
const downloadPatchBtn = document.getElementById('download-patch-btn');

const corpusOptInWrap = document.getElementById('corpus-optin-wrap');
const corpusOptIn = document.getElementById('corpus-optin');

const feedbackPanel = document.getElementById('feedback-panel');
const feedbackForm = document.getElementById('feedback-form');
const feedbackScope = document.getElementById('feedback-scope');
const feedbackRuleId = document.getElementById('feedback-rule-id');
const feedbackFindingId = document.getElementById('feedback-finding-id');
const feedbackEvidenceRef = document.getElementById('feedback-evidence-ref');
const feedbackKind = document.getElementById('feedback-kind');
const feedbackNote = document.getElementById('feedback-note');
const feedbackPreview = document.getElementById('feedback-preview');
const feedbackCancelBtn = document.getElementById('feedback-cancel-btn');
const feedbackStatus = document.getElementById('feedback-status');

const historyToggle = document.getElementById('history-opt-in');
const historySection = document.getElementById('local-history');
const historyList = document.getElementById('local-history-list');
const clearHistoryBtn = document.getElementById('clear-history-btn');

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let sourceMode = 'url';
let scanning = false;
let scanToken = 0;
let activeAbortController = null;
let lastRenderState = null;
let lastSummaryText = '';
let pendingZipFile = null;

function setProgress(message, percent = 25) {
  if (progressLabel) progressLabel.textContent = message;
  if (progressFill) progressFill.style.transform = `scaleX(${Math.min(1, Math.max(0.08, percent / 100))})`;
  if (progress) progress.hidden = false;
}

function clearProgress() {
  if (progress) progress.hidden = true;
  if (progressLabel) progressLabel.textContent = '';
  if (progressFill) progressFill.style.transform = 'scaleX(0)';
}

function clearError() {
  if (!errorBox) return;
  errorBox.hidden = true;
  errorBox.replaceChildren();
  input?.removeAttribute('aria-invalid');
  urlInput?.removeAttribute('aria-invalid');
}

function showError(title, detail) {
  clearProgress();
  if (!errorBox) return;
  errorBox.replaceChildren();
  errorBox.append(el('strong', null, title));
  if (detail) errorBox.append(el('p', null, detail));
  errorBox.hidden = false;
  if (sourceMode === 'github') input?.setAttribute('aria-invalid', 'true');
  if (sourceMode === 'url') urlInput?.setAttribute('aria-invalid', 'true');
}

function setBusy(isBusy) {
  scanning = isBusy;
  if (button) {
    button.disabled = isBusy;
    if (isBusy) {
      button.textContent = 'Assessing...';
    } else if (sourceMode === 'zip') {
      button.textContent = 'Assess ZIP archive';
    } else if (sourceMode === 'url') {
      button.textContent = 'Check the public page';
    } else {
      button.textContent = 'Assess repository';
    }
  }
  form?.setAttribute('aria-busy', isBusy ? 'true' : 'false');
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

function updateSourceMode(mode) {
  sourceMode = mode === 'zip' || mode === 'url' ? mode : 'github';
  const applyMode = () => {
    for (const btn of sourceModeBtns) {
      const active = btn.dataset.sourceMode === sourceMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (githubPanel) githubPanel.hidden = sourceMode !== 'github';
    if (zipPanel) zipPanel.hidden = sourceMode !== 'zip';
    if (urlPanel) urlPanel.hidden = sourceMode !== 'url';
    if (zipExportGuide) zipExportGuide.hidden = sourceMode !== 'zip';
    if (corpusOptInWrap) corpusOptInWrap.hidden = sourceMode !== 'github';
    if (zipPickerModal) zipPickerModal.hidden = true;
    clearError();
    setBusy(false);
  };
  if (document.startViewTransition && !reducedMotion.matches && document.body.contains(form)) {
    document.startViewTransition(applyMode);
  } else {
    applyMode();
  }
}

for (const btn of sourceModeBtns) {
  btn.addEventListener('click', () => updateSourceMode(btn.dataset.sourceMode));
}

if (cancelScanBtn) {
  cancelScanBtn.addEventListener('click', () => {
    if (!scanning) return;
    scanToken += 1;
    activeAbortController?.abort();
    activeAbortController = null;
    setBusy(false);
    showError('Scan cancelled', 'You cancelled the assessment before it finished.');
  });
}

function refreshHistoryUi() {
  if (!historySection || !historyList) return;
  let enabled = false;
  let items = [];
  try {
    enabled = window.localStorage?.getItem(HISTORY_PREF_KEY) === '1';
    if (enabled) items = JSON.parse(window.localStorage?.getItem(HISTORY_KEY) || '[]');
  } catch {
    enabled = false;
  }
  if (historyToggle) historyToggle.checked = enabled;
  if (!enabled || !Array.isArray(items) || items.length === 0) {
    historySection.hidden = true;
    return;
  }
  historySection.hidden = false;
  historyList.replaceChildren();
  for (const entry of items.slice(0, 6)) {
    const li = el('li');
    const txt = `${entry.repoFull} · ${entry.verdict} (${entry.sampledFiles} files, ${entry.when})`;
    if (entry.privateSource) {
      li.append(el('span', null, `${txt} [Local ZIP]`));
    } else {
      const a = el('a', null, txt);
      a.href = `/?repo=${encodeURIComponent(entry.repoFull)}`;
      li.append(a);
    }
    historyList.append(li);
  }
}

function saveHistoryEntry(rendered) {
  if (rendered.mode === 'url-surface') return;
  try {
    if (window.localStorage?.getItem(HISTORY_PREF_KEY) !== '1') return;
    const prev = JSON.parse(window.localStorage.getItem(HISTORY_KEY) || '[]');
    const next = [
      {
        repoFull: rendered.repoFull,
        verdict: rendered.verdictLabel,
        sampledFiles: rendered.coverage.sampledFiles,
        privateSource: rendered.privateSource,
        when: new Date().toLocaleDateString('en-AU'),
      },
      ...prev.filter((i) => i.repoFull !== rendered.repoFull),
    ].slice(0, 8);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    refreshHistoryUi();
  } catch {
    /* ignore storage errors */
  }
}

if (historyToggle) {
  historyToggle.addEventListener('change', () => {
    try {
      if (historyToggle.checked) window.localStorage.setItem(HISTORY_PREF_KEY, '1');
      else {
        window.localStorage.removeItem(HISTORY_PREF_KEY);
        window.localStorage.removeItem(HISTORY_KEY);
      }
      refreshHistoryUi();
    } catch {
      /* ignore */
    }
  });
}

if (clearHistoryBtn) {
  clearHistoryBtn.addEventListener('click', () => {
    try {
      window.localStorage.removeItem(HISTORY_KEY);
      refreshHistoryUi();
    } catch {
      /* ignore */
    }
  });
}

function buildFeedbackPayload() {
  const scope = feedbackScope?.value === 'finding' ? 'finding' : 'report';
  const payload = {
    kind: feedbackKind?.value || 'false_positive',
    scope,
    tier: 'free',
    ruleId: feedbackRuleId?.value || 'report-overall',
    ruleVersion: lastRenderState?.portableContract?.rulesetVersion || '4.2.0',
    revision: lastRenderState?.portableContract?.source?.revision || lastRenderState?.branch || null,
  };
  if (feedbackFindingId?.value) payload.findingId = feedbackFindingId.value;
  if (feedbackEvidenceRef?.value) payload.evidenceRef = feedbackEvidenceRef.value;
  const note = String(feedbackNote?.value || '').trim();
  if (note) payload.note = note;
  return payload;
}

function refreshFeedbackPreview() {
  if (!feedbackPreview) return;
  feedbackPreview.textContent = JSON.stringify(buildFeedbackPayload(), null, 2);
}

function openFeedbackPanel(findingItem = null) {
  if (!feedbackPanel) return;
  if (findingItem) {
    if (feedbackScope) feedbackScope.value = 'finding';
    if (feedbackRuleId) feedbackRuleId.value = findingItem.ruleId || findingItem.id || 'finding';
    if (feedbackFindingId) feedbackFindingId.value = findingItem.findingId || findingItem.id || '';
    if (feedbackEvidenceRef) feedbackEvidenceRef.value = Array.isArray(findingItem.evidence) && findingItem.evidence[0] ? String(findingItem.evidence[0]).slice(0, 160) : '';
  } else {
    if (feedbackScope) feedbackScope.value = 'report';
    if (feedbackRuleId) feedbackRuleId.value = 'report-overall';
    if (feedbackFindingId) feedbackFindingId.value = '';
    if (feedbackEvidenceRef) feedbackEvidenceRef.value = '';
  }
  if (feedbackStatus) feedbackStatus.textContent = '';
  refreshFeedbackPreview();
  feedbackPanel.hidden = false;
  feedbackPanel.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'nearest' });
}

function downloadTextFile(filename, mimeType, text) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function insertCompactCta() {
  document.getElementById('result-cta-compact')?.remove();
  const scorecard = document.getElementById('scorecard');
  const href = resultStripeLink?.getAttribute('href');
  if (!scorecard || !href) return;
  const card = document.createElement('div');
  card.id = 'result-cta-compact';
  card.className = 'result-cta compact';
  const copy = document.createElement('div');
  copy.className = 'result-cta-copy';
  const title = document.createElement('p');
  title.innerHTML = '<strong>Want the full-tree report?</strong>';
  const detail = document.createElement('p');
  detail.textContent = 'A$79. Full-tree assessment, PDF report, prioritised Markdown backlog and JSON evidence by email in 30 to 90 minutes.';
  copy.append(title, detail);
  const actions = document.createElement('div');
  actions.className = 'result-cta-actions';
  const link = document.createElement('a');
  link.className = 'btn';
  link.href = href;
  link.textContent = 'Get the report (A$79)';
  link.setAttribute('data-funnel', 'upgrade_intent');
  link.setAttribute('data-funnel-props', '{"price":79,"currency":"AUD","tier":"fix-report","source_cta":"result-top"}');
  actions.append(link);
  card.append(copy, actions);
  scorecard.insertAdjacentElement('afterend', card);
}

function showRenderedOutcome(resultBundle, parsed, meta) {
  if (feedbackPanel) feedbackPanel.hidden = true;
  const rendered = renderResultView(dom, {
    resultBundle,
    parsed,
    meta,
    onOpenFeedback: (item) => openFeedbackPanel(item),
  });
  lastRenderState = rendered;
  updateResultAssessmentLinks(resultStripeLink, resultSourceIntakeLink, rendered.privateSource ? 'zip' : 'github');
  if (dom.areasGrid) dom.areasGrid.hidden = false;
  if (resultStripeLink) resultStripeLink.textContent = 'Get the report (A$79)';
  if (sponsorSlot) sponsorSlot.hidden = false;
  insertCompactCta();
  const findingsSubtitle = document.getElementById('findings-subtitle');
  if (findingsSubtitle) findingsSubtitle.textContent = 'Every computed finding in scope is shown in full, with file evidence and a copyable prompt for your coding agent.';

  for (const btn of filterBtns) {
    btn.classList.toggle('active', btn.dataset.areaFilter === 'all');
  }

  const shareUrl = rendered.privateSource ? null : shareUrlFor(rendered.owner, rendered.repo);
  if (share) share.hidden = false;
  if (sharePublicRow) sharePublicRow.hidden = rendered.privateSource;
  if (sharePrivateNote) sharePrivateNote.hidden = !rendered.privateSource;
  if (shareLink && shareUrl) shareLink.value = shareUrl;
  if (copyRepoUrlBtn) copyRepoUrlBtn.hidden = rendered.privateSource;
  if (copyStatus) copyStatus.textContent = '';

  lastSummaryText = buildSummaryText({
    mode: 'source',
    repoFull: rendered.repoFull,
    verdictLabel: rendered.verdictLabel,
    areas: rendered.areas,
    findings: rendered.findings,
    coverage: rendered.coverage,
    shareUrl,
  });

  // Funnel instrumentation reads these from the DOM; no repository names or
  // source content enter the analytics payload.
  if (result) {
    const legacyScore = resultBundle?.legacy?.score;
    result.setAttribute('data-repo-public', String(!rendered.privateSource));
    result.setAttribute('data-source-mode', rendered.privateSource ? 'zip' : 'github');
    result.setAttribute('data-grade', rendered.verdictLabel || '');
    result.setAttribute('data-findings', String(rendered.findings.length));
    if (Number.isFinite(legacyScore)) result.setAttribute('data-score', String(Math.round(legacyScore)));
    else result.removeAttribute('data-score');
  }

  if (!rendered.privateSource) {
    try {
      window.history.replaceState(null, '', shareUrl);
    } catch {
      /* ignore */
    }
  }

  updateScoreSharing(rendered, meta?.treeSha);
  saveHistoryEntry(rendered);
  if (sponsorSlot) {
    sponsorSlot.hidden = false;
    mountSponsorSlot(sponsorSlot);
  }

  clearProgress();
  if (result) result.hidden = false;
  resultHeading?.focus({ preventScroll: true });
  result?.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
}

function showUrlSurfaceOutcome(urlResult) {
  if (feedbackPanel) feedbackPanel.hidden = true;
  const rendered = renderUrlSurfaceView(dom, urlResult, {
    onSwitchMode: (mode) => {
      updateSourceMode(mode);
      window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    },
    onOpenFeedback: (item) => openFeedbackPanel(item),
  });
  rendered.portableContract = buildPortableContract({ urlResult });
  lastRenderState = rendered;
  updateResultAssessmentLinks(resultStripeLink, resultSourceIntakeLink, 'url');
  if (dom.areasGrid) dom.areasGrid.hidden = false;
  if (resultStripeLink) resultStripeLink.textContent = 'Get the report (A$79)';
  insertCompactCta();
  const findingsSubtitle = document.getElementById('findings-subtitle');
  if (findingsSubtitle) findingsSubtitle.textContent = 'Every computed finding in scope is shown in full, with file evidence and a copyable prompt for your coding agent.';

  if (share) share.hidden = false;
  if (sharePublicRow) sharePublicRow.hidden = true;
  if (sharePrivateNote) sharePrivateNote.hidden = true;
  if (scoreSharing) scoreSharing.hidden = true;
  if (copyRepoUrlBtn) copyRepoUrlBtn.hidden = true;
  if (copyStatus) copyStatus.textContent = '';

  lastSummaryText = buildSummaryText({
    mode: 'url-surface',
    repoFull: rendered.repoFull,
    verdictLabel: rendered.verdictLabel,
    areas: rendered.areas,
    findings: rendered.findings,
    coverage: rendered.coverage,
    shareUrl: null,
  });

  if (result) {
    result.setAttribute('data-repo-public', 'true');
    result.setAttribute('data-source-mode', 'url');
    result.setAttribute('data-grade', rendered.verdictLabel || '');
    result.setAttribute('data-findings', String(rendered.findings.length));
    result.removeAttribute('data-score');
  }

  if (sponsorSlot) {
    sponsorSlot.hidden = false;
    mountSponsorSlot(sponsorSlot);
  }

  clearProgress();
  if (result) result.hidden = false;
  resultHeading?.focus({ preventScroll: true });
  result?.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
}

function showSitePreviewOutcome(preview, source) {
  if (feedbackPanel) feedbackPanel.hidden = true;
  document.getElementById('result-cta-compact')?.remove();
  const targetUrl = source.finalUrl || source.requestedUrl;
  const shareUrl = `https://slopcheck.axionventures.com.au/?url=${encodeURIComponent(targetUrl)}`;
  const rendered = renderSitePreviewView(dom, preview, {
    url: targetUrl,
    shareUrl,
    cssCount: (source.css || []).length,
  });
  lastRenderState = rendered;
  updateResultAssessmentLinks(resultStripeLink, resultSourceIntakeLink, 'url');
  if (resultStripeLink) resultStripeLink.textContent = 'Get the report (A$79)';

  if (share) share.hidden = true;
  if (sharePublicRow) sharePublicRow.hidden = true;
  if (sharePrivateNote) sharePrivateNote.hidden = true;
  if (scoreSharing) scoreSharing.hidden = true;
  if (copyRepoUrlBtn) copyRepoUrlBtn.hidden = true;
  if (copyStatus) copyStatus.textContent = '';
  if (sponsorSlot) sponsorSlot.hidden = true;

  lastSummaryText = [
    `SlopCheck public page preview: ${targetUrl}`,
    "",
    ...preview.findings.map(
      (finding) =>
        `${finding.title}\nWhy it matters: ${finding.why}\nWhat we found: ${finding.evidence}\nWhat to do: ${finding.action}`,
    ),
  ].join("\n");

  if (result) {
    result.setAttribute('data-repo-public', 'true');
    result.setAttribute('data-source-mode', 'url');
    result.setAttribute('data-grade', rendered.verdictLabel || '');
    result.setAttribute('data-findings', String(preview.findings.length));
    result.removeAttribute('data-score');
  }

  clearProgress();
  if (result) result.hidden = false;
  resultHeading?.focus({ preventScroll: true });
  result?.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
}

function looksLikeWebsite(value) {
  const v = String(value || '').trim();
  if (!v || /github\.com/i.test(v)) return false;
  if (/^https?:\/\//i.test(v)) return true;
  return /^[^/\s]+\.[^/\s]+(?:\/.*)?$/.test(v);
}

async function runGithubScan(rawInput) {
  if (scanning) return;
  const raw = String(rawInput || '').trim();
  if (looksLikeWebsite(raw)) {
    if (urlInput) urlInput.value = raw;
    updateSourceMode('url');
    return runUrlScan(raw);
  }
  clearError();
  if (zipPickerModal) zipPickerModal.hidden = true;
  if (result) result.hidden = true;
  setBusy(true);
  document.dispatchEvent(new CustomEvent('slopcheck-scan-started', { detail: { repo_public: true, source_mode: 'github' } }));
  const token = ++scanToken;
  activeAbortController?.abort();
  const controller = new AbortController();
  activeAbortController = controller;

  let parsed = null;
  try {
    parsed = parseRepo(raw);
  } catch {
    parsed = null;
  }

  if (!parsed || !parsed.owner || !parsed.repo) {
    setBusy(false);
    showError(
      'Enter a public GitHub repository',
      'Use owner/repository (for example expressjs/express), paste the full GitHub URL, switch to Published App URL for a live site, or switch to Local ZIP to upload private source.'
    );
    input?.focus();
    return;
  }

  try {
    const freeEntitlement = getEntitlement('slopcheck-free');
    setProgress('Contacting GitHub', 20);
    const [meta, revision] = await Promise.all([
      getRepoMeta(parsed.owner, parsed.repo, { signal: controller.signal }),
      getRepoRevision(parsed.owner, parsed.repo, { signal: controller.signal }),
    ]);
    if (token !== scanToken) return;

    const branch = revision?.sha || meta?.default_branch || 'HEAD';
    setProgress('Reading the repository tree', 42);
    const tree = await getTree(parsed.owner, parsed.repo, branch, { signal: controller.signal });
    if (token !== scanToken) return;

    const entries = Array.isArray(tree?.tree) ? tree.tree : [];
    const paths = entries.filter((e) => e && e.type === 'blob' && typeof e.path === 'string').map((e) => e.path);
    if (paths.length === 0) {
      throw new ScanError('Repository is empty', 'GitHub reports no files on the default branch.');
    }

    const chosen = (pickFiles(paths, freeEntitlement.limits.githubMaxFiles || 250) || []).filter(Boolean);
    if (chosen.length === 0) {
      throw new ScanError('Nothing recognised to assess', 'This repository contains no supported source or configuration files.');
    }

    setProgress(`Fetching ${chosen.length} prioritised files`, 60);
    const sampled = await sampleFiles(parsed.owner, parsed.repo, branch, chosen, {
      signal: controller.signal,
      onProgress(done, total) {
        if (token === scanToken) {
          const pct = 60 + Math.round((done / Math.max(1, total)) * 25);
          setProgress(`Fetched ${done} of ${total} prioritised files`, pct);
        }
      },
    });
    if (token !== scanToken) return;

    if (Object.keys(sampled.files).length === 0) {
      throw new ScanError('Could not read sampled files', 'The files could not be fetched from GitHub. Try again shortly.');
    }

    setProgress('Running four-area v4.1 assessment', 90);
    const metaForAnalysis = { ...(meta || {}), treeSha: revision?.commit?.tree?.sha || tree?.sha, truncated: Boolean(tree?.truncated) || Boolean(sampled.truncated) };
    const assessed = await runBrowserAssessment({
      repoName: `${parsed.owner}/${parsed.repo}`,
      branch,
      meta: metaForAnalysis,
      paths,
      files: sampled.files,
      bytesRead: sampled.bytesRead,
      truncated: metaForAnalysis.truncated,
      privateSource: false,
      failedReads: sampled.failedReads,
      oversizedFiles: sampled.oversizedFiles,
      binaryFiles: sampled.binaryFiles,
      emptyFiles: sampled.emptyFiles,
      budgetSkipped: sampled.budgetSkipped,
      chosenCount: chosen.length,
    });
    if (token !== scanToken) return;

    input.value = `${parsed.owner}/${parsed.repo}`;
    showRenderedOutcome(assessed, parsed, metaForAnalysis);

    // Strictly opt-in research corpus submission (never runs when unchecked)
    if (corpusOptIn?.checked === true) {
      fetch('/api/corpus-optin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo: `${parsed.owner}/${parsed.repo}`,
          commitSha: branch,
          sourceKind: 'github',
          consent: true,
          languages: assessed.assessment?.profile?.languages || [],
          appType: assessed.assessment?.profile?.applicationType || 'software',
          coverageSummary: {
            inspectedFiles: assessed.coverage?.sampledFiles || 0,
            eligibleFiles: assessed.coverage?.eligibleFiles || 0,
            truncated: Boolean(assessed.coverage?.truncated),
          },
        }),
      }).catch(() => {});
    }
  } catch (error) {
    if (token !== scanToken) return;
    if (error instanceof ScanError) showError(error.title, error.detail);
    else {
      console.error(error);
      showError('The scan could not finish', error?.message || 'Something failed while assessing this repository.');
    }
  } finally {
    if (token === scanToken) {
      activeAbortController = null;
      setBusy(false);
    }
  }
}

async function runZipScan(file, selectedRepoId = null) {
  if (!file) {
    showError('Choose a ZIP archive', 'Drop a repository .zip archive or click Choose ZIP file first.');
    return;
  }
  clearError();
  if (zipPickerModal) zipPickerModal.hidden = true;
  if (result) result.hidden = true;
  setBusy(true);
  document.dispatchEvent(new CustomEvent('slopcheck-scan-started', { detail: { repo_public: false, source_mode: 'zip' } }));
  const token = ++scanToken;
  pendingZipFile = file;

  try {
    setProgress('Validating and unpacking ZIP safely in your browser', 35);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sub = await ingestProjectSources({
      zipInputs: [{ name: file.name, bytes }],
      tierId: 'slopcheck-free',
      selectedRepoId,
    });
    if (token !== scanToken) return;

    if (!sub.ok) {
      if (sub.code === 'multi_repo_requires_selection' && zipPickerModal && zipPickerList) {
        clearProgress();
        zipPickerList.replaceChildren();
        for (const name of sub.detectedRepoNames || []) {
          const btn = el('button', 'btn-secondary', `Assess "${name}" free`);
          btn.type = 'button';
          btn.addEventListener('click', () => runZipScan(file, name));
          zipPickerList.append(btn);
        }
        zipPickerModal.hidden = false;
        return;
      }
      showError('Cannot assess archive under Free limits', sub.message);
      return;
    }

    const target = sub.repositories[0];
    setProgress(`Running four-area assessment on ${target.name}`, 85);
    const assessed = await runBrowserAssessment({
      repoName: target.name,
      branch: 'local-zip',
      meta: { truncated: target.truncated },
      paths: target.paths,
      files: target.files,
      bytesRead: target.bytesRead,
      truncated: target.truncated,
      privateSource: true,
      exclusions: target.exclusions || {},
      budgetSkipped: target.omissions || [],
      chosenCount: Object.keys(target.files).length,
    });
    if (token !== scanToken) return;

    showRenderedOutcome(assessed, { owner: 'local', repo: target.name }, { default_branch: 'local' });
  } catch (err) {
    if (token !== scanToken) return;
    showError('ZIP archive could not be assessed', err?.message || 'The file may be encrypted, corrupted, or exceed browser safety limits.');
  } finally {
    if (token === scanToken) setBusy(false);
  }
}

async function runUrlScan(rawInput) {
  if (scanning) return;
  clearError();
  if (zipPickerModal) zipPickerModal.hidden = true;
  if (result) result.hidden = true;

  let candidate = String(rawInput || '').trim();
  if (!candidate) {
    showError('Enter a published website URL', 'Paste a public https:// URL to inspect observable headers, metadata, and links.');
    urlInput?.focus();
    return;
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  setBusy(true);
  document.dispatchEvent(new CustomEvent('slopcheck-scan-started', { detail: { repo_public: true, source_mode: 'url' } }));
  const token = ++scanToken;
  activeAbortController?.abort();
  const controller = new AbortController();
  activeAbortController = controller;

  try {
    setProgress('Reading the public page and its stylesheets', 35);
    const res = await fetch('/api/site-preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: candidate }),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => null);
    if (token !== scanToken) return;
    if (!res.ok || !body?.ok) {
      showError('Published URL could not be previewed', body?.error || `Request failed with HTTP ${res.status}.`);
      return;
    }
    if (urlInput) urlInput.value = body.finalUrl || candidate;
    setProgress('Ranking the design and copy findings', 70);
    const preview = runPublicSitePreview({
      html: body.html,
      css: body.css || [],
      url: body.finalUrl || candidate,
      limit: 3,
    });
    showSitePreviewOutcome(preview, body);
  } catch (err) {
    if (token !== scanToken) return;
    if (err?.name === 'AbortError') return;
    showError('Published URL could not be previewed', err?.message || 'The public page preview request failed.');
  } finally {
    if (token === scanToken) {
      activeAbortController = null;
      setBusy(false);
    }
  }
}

if (form) {
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (sourceMode === 'zip') {
      const f = zipFileInput?.files?.[0] || pendingZipFile;
      runZipScan(f).catch(() => setBusy(false));
    } else if (sourceMode === 'url') {
      runUrlScan(urlInput?.value).catch(() => setBusy(false));
    } else {
      runGithubScan(input?.value).catch(() => setBusy(false));
    }
  });
}

if (zipFileInput) {
  zipFileInput.addEventListener('change', () => {
    const f = zipFileInput.files?.[0];
    if (f) {
      pendingZipFile = f;
      const lbl = zipDropZone?.querySelector('.drop-label');
      if (lbl) lbl.textContent = `Selected: ${f.name} (${Math.round(f.size / 1024)} KB)`;
      runZipScan(f).catch(() => setBusy(false));
    }
  });
}

if (zipDropZone) {
  zipDropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zipDropZone.classList.add('dragover');
  });
  zipDropZone.addEventListener('dragleave', () => zipDropZone.classList.remove('dragover'));
  zipDropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    zipDropZone.classList.remove('dragover');
    const f = e.dataTransfer?.files?.[0];
    if (f) {
      pendingZipFile = f;
      const lbl = zipDropZone.querySelector('.drop-label');
      if (lbl) lbl.textContent = `Selected: ${f.name} (${Math.round(f.size / 1024)} KB)`;
      runZipScan(f).catch(() => setBusy(false));
    }
  });
}

for (const btn of filterBtns) {
  btn.addEventListener('click', () => {
    if (!lastRenderState) return;
    for (const b of filterBtns) b.classList.toggle('active', b === btn);
    renderFindingsList(dom.findingsWrap, dom.findingsTitle, lastRenderState.findings, {
      owner: lastRenderState.owner,
      repo: lastRenderState.repo,
      branch: lastRenderState.branch,
      privateSource: lastRenderState.privateSource,
      activeArea: btn.dataset.areaFilter || 'all',
      onOpenFeedback: lastRenderState.onOpenFeedback,
    });
  });
}

copyBtn?.addEventListener('click', async () => {
  if (!shareLink?.value) return;
  const ok = await copyString(shareLink.value);
  copyStatus.textContent = ok ? 'Share link copied.' : 'Copy from the field manually.';
});

copyAgentBtn?.addEventListener('click', async () => {
  const contract = lastRenderState?.portableContract;
  if (!contract) return;
  const ok = await copyString(formatAgentBrief(contract));
  copyStatus.textContent = ok ? 'Coding-agent brief copied (with untrusted-input boundary).' : 'Could not copy brief.';
});

downloadJsonBtn?.addEventListener('click', () => {
  const contract = lastRenderState?.portableContract;
  if (!contract) return;
  const safeName = String(lastRenderState.repo || 'slopcheck').replace(/[^a-z0-9._-]+/gi, '-');
  downloadTextFile(`${safeName}-assessment.json`, 'application/json', JSON.stringify(contract, null, 2));
  copyStatus.textContent = 'Downloaded JSON assessment (schema 1.0.0).';
});

copyPatchBtn?.addEventListener('click', async () => {
  const patch = formatUnifiedPatchBundle(lastRenderState?.remediations || []);
  if (!patch) return;
  const ok = await copyString(patch);
  copyStatus.textContent = ok ? 'Unified .patch copied.' : 'Could not copy patch.';
});

downloadPatchBtn?.addEventListener('click', () => {
  const patch = formatUnifiedPatchBundle(lastRenderState?.remediations || []);
  if (!patch) return;
  const safeName = String(lastRenderState.repo || 'slopcheck').replace(/[^a-z0-9._-]+/gi, '-');
  downloadTextFile(`${safeName}-fixes.patch`, 'text/x-diff', patch);
  copyStatus.textContent = 'Downloaded deterministic .patch file.';
});

reportFeedbackBtn?.addEventListener('click', () => openFeedbackPanel(null));
feedbackKind?.addEventListener('change', refreshFeedbackPreview);
feedbackNote?.addEventListener('input', refreshFeedbackPreview);
feedbackCancelBtn?.addEventListener('click', () => {
  if (feedbackPanel) feedbackPanel.hidden = true;
});

feedbackForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!feedbackStatus) return;
  feedbackStatus.textContent = 'Sending feedback...';
  try {
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildFeedbackPayload()),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.ok) {
      feedbackStatus.textContent = `Feedback recorded (id: ${body.feedbackId}). Thank you.`;
      if (feedbackNote) feedbackNote.value = '';
      refreshFeedbackPreview();
    } else {
      feedbackStatus.textContent = body?.error === 'rate_limited'
        ? 'Daily feedback limit reached. Try again tomorrow.'
        : 'Could not store feedback right now.';
    }
  } catch {
    feedbackStatus.textContent = 'Could not reach the feedback endpoint.';
  }
});

copySummaryBtn?.addEventListener('click', async () => {
  const ok = await copyString(lastSummaryText);
  copyStatus.textContent = ok ? 'Markdown summary copied.' : 'Could not copy summary.';
});

printBtn?.addEventListener('click', () => window.print());

copyRepoUrlBtn?.addEventListener('click', async () => {
  const url = lastRenderState?.repoUrl || input?.value || '';
  const ok = await copyString(url);
  if (ok) {
    copyRepoUrlBtn.textContent = 'Copied repo URL';
    setTimeout(() => { copyRepoUrlBtn.textContent = 'Copy repo URL'; }, 2400);
  }
});

input?.addEventListener('input', () => {
  if (errorBox && !errorBox.hidden) clearError();
});
urlInput?.addEventListener('input', () => {
  if (errorBox && !errorBox.hidden) clearError();
});

updateSourceMode(sourceMode);
refreshHistoryUi();

const repoParam = new URLSearchParams(window.location.search).get('repo');
if (repoParam) {
  if (input) input.value = repoParam;
  updateSourceMode('github');
  runGithubScan(repoParam);
}

const urlParam = new URLSearchParams(window.location.search).get('url');
if (urlParam) {
  if (urlInput) urlInput.value = urlParam;
  updateSourceMode('url');
  runUrlScan(urlParam);
}
