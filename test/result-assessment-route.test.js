import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHomePage } from '../src/site/pages/home.js';
import { STRIPE_URL } from '../src/site/layout.js';

test('result panel labels real checkout separately from source intake', async () => {
  const html = renderHomePage();
  const actions = html.match(/<div class="result-cta-actions">([\s\S]+?)<\/div>/)?.[1];
  assert.ok(actions);
  const checkout = actions.match(/<a\b[^>]*id="result-stripe-link"[^>]*>/)?.[0];
  const intake = actions.match(/<a\b[^>]*id="result-source-intake-link"[^>]*>/)?.[0];
  assert.ok(checkout?.includes(`href="${STRIPE_URL}"`));
  assert.match(checkout, /data-checkout-rail="stripe"/);
  assert.match(intake, /href="\/report\/#precheck"/);
  assert.match(intake, /rel="noreferrer"/);
  assert.doesNotMatch(intake, /data-checkout-rail/);
  assert.match(actions, /href="#invoice"/);
  assert.match(actions, /href="\/sample-report\/"/);
  const orderHtml = await readFile(new URL('../public/report/index.html', import.meta.url), 'utf8');
  assert.match(orderHtml, /id="precheck"/);
});

test('successive ZIP, URL and GitHub outcomes show only the matching primary route', async () => {
  const { updateResultAssessmentLinks } = await import('../public/result-assessment-route.js');
  const checkout = { hidden: false };
  const classes = new Set(['btn', 'ghost']);
  const intake = {
    classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) },
    textContent: '',
  };
  for (const [mode, hideCheckout, ghost, label] of [
    ['zip', true, false, 'Prepare a ZIP assessment'],
    ['url', true, false, 'Add source for a report'],
    ['github', false, true, 'Multi-repo / ZIP check'],
    ['zip', true, false, 'Prepare a ZIP assessment'],
  ]) {
    updateResultAssessmentLinks(checkout, intake, mode);
    assert.equal(checkout.hidden, hideCheckout, mode);
    assert.equal(classes.has('ghost'), ghost, mode);
    assert.equal(intake.textContent, label, mode);
  }
  assert.doesNotThrow(() => updateResultAssessmentLinks(null, null, 'url'));
});
