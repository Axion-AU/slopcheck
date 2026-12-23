/* Browser multi-repository system pre-checkout controller for /report/.
 *
 * Lets customers combine public GitHub URLs and/or local private ZIP archives,
 * checks project coherence via inference-free semantic + structural analysis,
 * prevents accidental submission of unrelated repositories, captures relationship
 * clarifications, and prepares private ZIP intakes for Stripe Checkout.
 */

import {
  analyseProjectRelationships,
  ingestProjectSources,
  parseRepo,
} from './assessment-engine.js';
import { getRepoMeta, getTree, sampleFiles } from './github.js';

const form = document.getElementById('precheck-form');
const urlsInput = document.getElementById('precheck-urls');
const zipInput = document.getElementById('precheck-zips');
const clarifyWrap = document.getElementById('precheck-clarify-wrap');
const clarifyInput = document.getElementById('precheck-clarification');
const checkBtn = document.getElementById('precheck-btn');
const outputBox = document.getElementById('precheck-output');
const prepareIntakeBtn = document.getElementById('prepare-intake-btn');
const intakeTokenBox = document.getElementById('intake-token-box');
const intakeTokenInput = document.getElementById('intake-token-value');
const intakeExpiryNote = document.getElementById('intake-expiry-note');
const copyIntakeTokenBtn = document.getElementById('copy-intake-token-btn');

let lastSubmission = null;
let lastZipFiles = [];
let inputRevision = 0;

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

async function fetchPublicSummaryRepo(parsed) {
  const meta = await getRepoMeta(parsed.owner, parsed.repo);
  const branch = meta?.default_branch || 'HEAD';
  const tree = await getTree(parsed.owner, parsed.repo, branch);
  const paths = (tree?.tree || []).filter((e) => e && e.type === 'blob').map((e) => e.path);
  // Fetch key structural manifests/entry files for fast pre-check relationship analysis
  const candidates = paths
    .filter((p) => /(?:package\.json|tsconfig\.json|Cargo\.toml|pyproject\.toml|go\.mod|info\.json|plugin\.json|manifest\.json|wrangler\.|README|routes?|api\/|schema|models?|src\/)/i.test(p))
    .slice(0, 60);
  const sampled = await sampleFiles(parsed.owner, parsed.repo, branch, candidates);
  return {
    branch,
    paths,
    files: sampled.files,
    bytesRead: sampled.bytesRead,
    truncated: Boolean(tree?.truncated) || paths.length > candidates.length,
  };
}

function clearPreparedCheckout() {
  lastSubmission = null;
  prepareIntakeBtn.hidden = true;
  intakeTokenBox.hidden = true;
  intakeTokenInput.value = '';
  if (intakeExpiryNote) {
    intakeExpiryNote.hidden = true;
    intakeExpiryNote.textContent = '';
  }
}

function renderError(title, message) {
  const banner = el('div', 'precheck-banner error');
  banner.append(el('strong', null, title), el('p', null, message));
  outputBox.replaceChildren(banner);
}

function renderPrecheckResult(submission, relResult) {
  outputBox.replaceChildren();

  const statusTone = !relResult.systemCoherent
    ? 'error'
    : relResult.ambiguousPairs.length > 0
      ? 'warn'
      : 'ok';

  const banner = el('div', `precheck-banner ${statusTone}`);
  const title = !relResult.systemCoherent
    ? 'Unrelated repositories detected — please fix before payment'
    : relResult.ambiguousPairs.length > 0
      ? 'Clarification helpful before assessment'
      : relResult.profiles.length > 1
        ? `Confirmed coherent system (${relResult.profiles.length} repositories)`
        : `Ready: single repository (${relResult.profiles[0]?.name || 'submitted'})`;
  banner.append(el('strong', null, title), el('p', null, relResult.summary));
  outputBox.append(banner);

  if (relResult.edges.length > 0) {
    const list = el('ul', 'rel-edges');
    for (const edge of relResult.edges) {
      const li = el('li', `rel-edge ${edge.status}`);
      li.append(
        el('span', 'rel-pair', `${edge.source} <-> ${edge.target}`),
        el('span', `rel-pill ${edge.status}`, edge.status.toUpperCase()),
        el('p', 'rel-evidence', edge.evidence?.[0] || 'No shared structural contracts or domain vocabulary detected.')
      );
      list.append(li);
    }
    outputBox.append(list);
  }

  const singlePublicRepo = !submission.privateSource && relResult.profiles.length === 1 && lastSubmission?.urls?.length === 1;
  if (singlePublicRepo) {
    const repoUrl = lastSubmission.urls[0];
    const box = el('div', 'precheck-banner ok');
    box.append(el('strong', null, 'One public repository.'));
    box.append(el('p', null, 'Continue to secure checkout when you are ready. Paste this URL into the repository field at checkout.'));
    const row = el('div', 'share-row');
    const urlField = el('input');
    urlField.type = 'text';
    urlField.readOnly = true;
    urlField.value = repoUrl;
    urlField.setAttribute('aria-label', 'Repository URL to paste at checkout');
    const copyBtn = el('button', 'btn-secondary', 'Copy repository URL');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(repoUrl);
        copyBtn.textContent = 'Copied';
      } catch {
        copyBtn.textContent = 'Copy failed';
      }
      setTimeout(() => { copyBtn.textContent = 'Copy repository URL'; }, 2200);
    });
    row.append(urlField, copyBtn);
    box.append(row);
    const link = el('a', 'btn', 'Continue to secure checkout');
    link.href = '#purchase';
    box.append(link);
    outputBox.append(box);
  }

  const hasClarification = Boolean(clarifyInput?.value?.trim());
  const needsClarification = relResult.ambiguousPairs.length > 0 && !hasClarification;
  if (clarifyWrap) {
    clarifyWrap.hidden = relResult.ambiguousPairs.length === 0 && !hasClarification;
  }

  const hasPrivateZips = submission.privateSource;
  if (prepareIntakeBtn) {
    const eligible = relResult.systemCoherent && !needsClarification;
    prepareIntakeBtn.hidden = !eligible || (!hasPrivateZips && relResult.profiles.length <= 1);
    prepareIntakeBtn.disabled = !eligible;
  }
}

if (form) {
  form.addEventListener('input', () => {
    inputRevision++;
    clearPreparedCheckout();
    outputBox.replaceChildren();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const revision = ++inputRevision;
    clearPreparedCheckout();
    outputBox.replaceChildren(el('p', 'muted', 'Checking sources in your browser…'));
    checkBtn.disabled = true;

    try {
      const rawLines = String(urlsInput?.value || '')
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const u of rawLines) {
        if (!parseRepo(u)) {
          throw new Error(`Could not parse GitHub repository URL: ${u}`);
        }
      }

      const zipInputs = [];
      lastZipFiles = Array.from(zipInput?.files || []);
      for (const f of lastZipFiles) {
        zipInputs.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      }

      if (rawLines.length === 0 && zipInputs.length === 0) {
        throw new Error('Add at least one public GitHub repository URL or local ZIP archive.');
      }

      const submission = await ingestProjectSources({
        urls: rawLines,
        zipInputs,
        tierId: 'slopcheck',
        fetchUrlRepoFn: fetchPublicSummaryRepo,
      });

      if (revision !== inputRevision) return;

      if (!submission.ok) {
        throw new Error(submission.message || 'Source validation failed.');
      }

      lastSubmission = { ...submission, urls: rawLines };
      const clarText = clarifyInput?.value?.trim();
      const clarifications = {};
      if (clarText && submission.repositories.length >= 2) {
        for (let i = 0; i < submission.repositories.length; i++) {
          for (let j = i + 1; j < submission.repositories.length; j++) {
            const pairKey = [submission.repositories[i].name, submission.repositories[j].name].sort().join('<->');
            clarifications[pairKey] = clarText;
          }
        }
      }
      const relResult = analyseProjectRelationships(submission.repositories, { clarifications });
      renderPrecheckResult(submission, relResult);
    } catch (err) {
      if (revision === inputRevision) {
        renderError('Could not check sources', err?.message || 'Check your inputs and try again.');
      }
    } finally {
      checkBtn.disabled = false;
    }
  });
}

if (prepareIntakeBtn) {
  prepareIntakeBtn.addEventListener('click', async () => {
    if (!lastSubmission) return;
    const revision = inputRevision;
    prepareIntakeBtn.disabled = true;
    checkBtn.disabled = true;
    outputBox.replaceChildren(el('p', 'muted', 'Preparing checkout…'));
    try {
      const fd = new FormData();
      fd.set('metadata', JSON.stringify({
        tierId: 'slopcheck',
        urls: lastSubmission.urls || [],
        clarification: clarifyInput?.value?.trim() || '',
      }));
      if (lastZipFiles[0]) {
        fd.set('archive', lastZipFiles[0]);
      }
      const res = await fetch('/api/intake', { method: 'POST', body: fd });
      const body = await res.json();
      if (revision !== inputRevision) return;
      if (!res.ok || !body.ok) {
        throw new Error(body.error || 'Could not prepare checkout intake package.');
      }
      intakeTokenInput.value = body.checkoutToken;
      if (intakeExpiryNote) {
        const expiry = body.expiresAt ? new Date(body.expiresAt) : null;
        intakeExpiryNote.textContent = expiry && !Number.isNaN(expiry.getTime())
          ? `This reference expires at ${expiry.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`
          : 'This reference expires 2 hours after it was prepared.';
        intakeExpiryNote.hidden = false;
      }
      intakeTokenBox.hidden = false;
      outputBox.replaceChildren();
      intakeTokenBox.querySelector('p').focus();
    } catch (err) {
      if (revision === inputRevision) {
        renderError('Could not prepare checkout', err?.message || 'Try preparing checkout again.');
      }
    } finally {
      prepareIntakeBtn.disabled = false;
      checkBtn.disabled = false;
    }
  });
}

if (copyIntakeTokenBtn && intakeTokenInput) {
  copyIntakeTokenBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(intakeTokenInput.value);
      copyIntakeTokenBtn.textContent = 'Copied';
      setTimeout(() => { copyIntakeTokenBtn.textContent = 'Copy checkout reference'; }, 2400);
    } catch {
      intakeTokenInput.select();
    }
  });
}
