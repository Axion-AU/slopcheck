/* Slopcheck scan and lead instrumentation.
 *
 * Bridges the existing scanner and invoice form to the named funnel events.
 * It reads values the page already renders; it does not change scan logic or
 * send repository names or email addresses to analytics.
 */
(function () {
  'use strict';

  var F = window.slopcheckFunnel;
  if (!F) return;

  var startedAt = 0;
  var completed = false;
  var reportSeen = false;

  function now() {
    return typeof performance !== 'undefined' && performance.now
      ? performance.now()
      : Date.now();
  }

  document.addEventListener(
    'submit',
    function (event) {
      var form = event.target && event.target.closest
        ? event.target.closest('[data-funnel-scan-form]')
        : null;
      if (!form) return;
      startedAt = now();
      completed = false;
      reportSeen = false;
      F.track('scan_started', { repo_public: true });
    },
    { capture: true }
  );

  function readResult(element) {
    var score = element.getAttribute('data-score');
    var grade = element.getAttribute('data-grade');
    var findings = element.getAttribute('data-findings');
    return {
      score: score !== null && score !== '' ? Number(score) : undefined,
      grade: grade || undefined,
      finding_count: findings !== null && findings !== '' ? Number(findings) : undefined
    };
  }

  var resultPolls = 0;

  function observeResult() {
    var target = document.querySelector('[data-funnel-result]');
    if (!target) {
      // Only the scanner page renders a result. Stop polling on other pages.
      if (resultPolls++ < 25) setTimeout(observeResult, 400);
      return;
    }

    function check() {
      var visible = target.offsetParent !== null || target.getClientRects().length > 0;
      if (!visible) return;
      var result = readResult(target);

      if (!completed) {
        completed = true;
        var props = { scan_ok: true, repo_public: true };
        var key;
        for (key in result) {
          if (result[key] !== undefined) props[key] = result[key];
        }
        if (startedAt) props.duration_ms = Math.round(now() - startedAt);
        F.track('scan_completed', props);
      }

      if (!reportSeen) {
        reportSeen = true;
        F.track('report_viewed', result);
      }
    }

    new MutationObserver(check).observe(target, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true
    });
    check();
  }

  function bindLeadForm() {
    var form = document.getElementById('leadForm');
    if (!form || typeof form.addEventListener !== 'function') return;

    var settled = false;
    var timer = null;

    function finishWithMailClient() {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // The document submit tracker has already emitted lead_email_submitted.
      form.submit();
    }

    function finishStored() {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      var message = document.createElement('p');
      message.className = 'ok';
      message.textContent =
        'Request received. We will reply with the invoice and delivery details.';
      form.replaceWith(message);
    }

    form.addEventListener('submit', function (event) {
      if (typeof window.fetch !== 'function') return; // native mailto path
      event.preventDefault();

      var data = {};
      var entries = new FormData(form);
      entries.forEach(function (value, key) {
        data[key] = value;
      });
      data.source = 'slopcheck';

      // If the Worker is slow or absent, fall back to the buyer's mail client.
      timer = setTimeout(finishWithMailClient, 6000);

      fetch('/api/lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      })
        .then(function (response) {
          return response.json().catch(function () {
            return null;
          });
        })
        .then(function (result) {
          // The Worker stores the lead and sends no acknowledgement email:
          // Stripe owns receipts. Success means the request was stored.
          if (result && result.ok === true && result.stored === true) {
            finishStored();
          } else {
            finishWithMailClient();
          }
        })
        .catch(function () {
          finishWithMailClient();
        });
    });
  }

  observeResult();
  bindLeadForm();
})();
