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
const copyIntakeTokenBtn = document.getElementById('copy-intake-token-btn');
const stripeCheckoutLink = document.getElementById('precheck-checkout-link');

let lastSubmission = null;
let lastZipFiles = [];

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

function renderPrecheckResult(submission, relResult) {
  outputBox.replaceChildren();
  outputBox.hidden = false;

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

  if (stripeCheckoutLink && stripeCheckoutLink.dataset.baseHref) {
    const baseHref = stripeCheckoutLink.dataset.baseHref;
    if (baseHref.startsWith('https://buy.stripe.com/') && submission.repositories.length === 1 && !hasPrivateZips) {
      // Nothing extra needed; customer can enter repo URL at Stripe checkout
      stripeCheckoutLink.href = baseHref;
    }
  }
}

if (form) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    outputBox.hidden = false;
    outputBox.replaceChildren(el('p', 'muted', 'Inspecting repository structures and contracts in browser...'));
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
      outputBox.replaceChildren();
      const errDiv = el('div', 'precheck-banner error');
      errDiv.append(el('strong', null, 'Pre-check could not proceed'), el('p', null, err?.message || 'Check your inputs and try again.'));
      outputBox.append(errDiv);
    } finally {
      checkBtn.disabled = false;
    }
  });
}

if (prepareIntakeBtn) {
  prepareIntakeBtn.addEventListener('click', async () => {
    if (!lastSubmission) return;
    prepareIntakeBtn.disabled = true;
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
      if (!res.ok || !body.ok) {
        throw new Error(body.error || 'Could not prepare checkout intake package.');
      }
      if (intakeTokenBox && intakeTokenInput) {
        intakeTokenInput.value = body.checkoutToken;
        intakeTokenBox.hidden = false;
      }
      if (stripeCheckoutLink && stripeCheckoutLink.dataset.baseHref?.startsWith('https://buy.stripe.com/')) {
        const u = new URL(stripeCheckoutLink.dataset.baseHref);
        u.searchParams.set('client_reference_id', body.checkoutToken);
        stripeCheckoutLink.href = u.toString();
      }
    } catch (err) {
      alert(err?.message || 'Could not prepare checkout token.');
    } finally {
      prepareIntakeBtn.disabled = false;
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
