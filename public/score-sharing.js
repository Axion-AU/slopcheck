import { copyString } from './render-result.js';

const byId = (id) => document.getElementById(id);
const section = byId('score-sharing');
const promotion = byId('share-promotion');
const prepare = byId('prepare-share-promotion');
const verifyForm = byId('verify-share-form');
const status = byId('share-promotion-status');
const checkout = byId('share-promotion-checkout');
let current = null;
let challenge = null;

function shareLink(platform) {
  const link = new URL('/', window.location.origin);
  link.searchParams.set('utm_source', platform);
  link.searchParams.set('utm_medium', 'scorecard');
  link.searchParams.set('utm_campaign', 'slopcheck-share-assessment');
  return link;
}

function blueskyIntent(text) {
  return `https://bsky.app/intent/compose?text=${encodeURIComponent(text)}`;
}

function assessmentText(outcome) {
  const n = outcome.coverage.sampledFiles;
  return `My SlopCheck assessment: ${outcome.verdictLabel}. ${n} source and configuration files inspected.`;
}

async function promotionRequest(body) {
  const response = await fetch('/api/share-promotion', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Share verification is unavailable.');
  return result;
}

const SHARE_SESSION_KEY = 'slopcheck_share_session';

function showDraft(draft) {
  challenge = draft;
  byId('share-promotion-compose').href = blueskyIntent(draft.text);
  verifyForm.hidden = false;
  prepare.hidden = true;
  status.textContent = 'Publish the draft, then paste its public post link.';
}

function showCheckout(url) {
  verifyForm.hidden = true;
  prepare.hidden = true;
  checkout.href = url;
  checkout.hidden = false;
  status.textContent = 'Share verified. Your assessment is A$15.80.';
}

function normalizeRepo(value) {
  return String(value || '').trim().toLowerCase();
}

function saveProgress(assessment, progress) {
  try {
    window.sessionStorage.setItem(
      SHARE_SESSION_KEY,
      JSON.stringify({ repository: normalizeRepo(assessment.repository), tree: assessment.tree, ...progress })
    );
  } catch {
    // The current page still works when storage is blocked.
  }
}

function restoreProgress(assessment) {
  let saved;
  try {
    saved = JSON.parse(window.sessionStorage.getItem(SHARE_SESSION_KEY) || 'null');
  } catch {
    return;
  }
  const repo = normalizeRepo(assessment.repository);
  if (!saved || !saved.repository || saved.repository !== repo || saved.tree !== assessment.tree || saved.expiresAt <= Date.now()) return;
  if (saved.checkout) showCheckout(saved.checkout);
  else if (saved.token) showDraft(saved);
}

export function updateScoreSharing(outcome, tree) {
  if (!section) return;
  challenge = null;
  current = null;
  section.hidden = outcome.privateSource;
  promotion.hidden = true;
  verifyForm.hidden = true;
  prepare.hidden = false;
  checkout.hidden = true;
  checkout.removeAttribute('href');
  status.textContent = '';
  if (outcome.privateSource) return;

  const text = assessmentText(outcome);
  byId('score-x').href = `https://twitter.com/intent/tweet?${new URLSearchParams({ text, url: String(shareLink('x')) })}`;
  byId('score-linkedin').href = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareLink('linkedin'))}`;
  byId('score-bluesky').href = blueskyIntent(`${text}\n${shareLink('bluesky')}`);
  const assessment = { outcome, tree, repository: outcome.repoFull };
  current = assessment;
  if (!tree) return;

  fetch('/api/share-promotion').then((response) => response.json()).then(({ enabled }) => {
    if (current !== assessment || enabled !== true) return;
    promotion.hidden = false;
    restoreProgress(assessment);
  }).catch(() => {});
}

function downloadScorecard(outcome) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#12171d';
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = '#8298aa';
  ctx.strokeRect(40, 40, 1120, 550);
  ctx.fillStyle = '#93e4bd';
  ctx.font = '700 36px system-ui';
  ctx.fillText('SlopCheck', 85, 125);
  ctx.fillStyle = '#f4f7f9';
  ctx.font = '700 62px system-ui';
  ctx.fillText(outcome.verdictLabel, 85, 242, 1030);
  ctx.fillStyle = '#c2d0db';
  ctx.font = '32px system-ui';
  ctx.fillText(`${outcome.coverage.sampledFiles} source and configuration files inspected`, 85, 306, 1030);

  ctx.font = '24px system-ui';
  outcome.areas.slice(0, 4).forEach((area, index) => {
    const x = index % 2 === 0 ? 85 : 635;
    const y = 375 + Math.floor(index / 2) * 58;
    ctx.fillText(`${area.label} · ${area.status}`, x, y, 480);
  });
  ctx.fillStyle = '#93e4bd';
  ctx.font = '25px system-ui';
  ctx.fillText(window.location.host, 85, 550, 1030);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = 'slopcheck-scorecard.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }, 'image/png');
}

byId('download-scorecard')?.addEventListener('click', () => {
  if (!current) return;
  downloadScorecard(current.outcome);
  window.slopcheckFunnel?.track('scorecard_downloaded');
});

prepare?.addEventListener('click', async () => {
  const assessment = current;
  if (!assessment) return;
  prepare.disabled = true;
  status.textContent = 'Checking the assessed revision…';
  try {
    const started = await promotionRequest({
      action: 'start',
      repository: assessment.repository,
      tree: assessment.tree,
      verdict: assessment.outcome.verdictLabel,
      files: assessment.outcome.coverage.sampledFiles,
    });
    if (current !== assessment) return;
    showDraft(started);
    saveProgress(assessment, started);
    window.slopcheckFunnel?.track('share_promotion_started', { platform: 'bluesky' });
  } catch (error) {
    if (current === assessment) status.textContent = error.message;
  } finally {
    prepare.disabled = false;
  }
});

byId('copy-share-draft')?.addEventListener('click', async () => {
  if (challenge) status.textContent = await copyString(challenge.text) ? 'Draft copied.' : 'Open the draft on Bluesky.';
});

verifyForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const attempt = challenge;
  const assessment = current;
  if (!attempt || !assessment) return;
  const submit = verifyForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  status.textContent = 'Verifying your public post…';
  try {
    const result = await promotionRequest({
      action: 'verify',
      token: attempt.token,
      post: byId('share-post-url').value.trim(),
    });
    if (challenge !== attempt) return;
    showCheckout(result.checkout);
    saveProgress(assessment, result);
    checkout.focus();
    window.slopcheckFunnel?.track('share_promotion_qualified', { platform: 'bluesky' });
  } catch (error) {
    if (challenge === attempt) status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
