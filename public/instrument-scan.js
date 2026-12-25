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

  document.addEventListener('slopcheck-scan-started', function (event) {
    startedAt = now();
    completed = false;
    reportSeen = false;
    var acquisition = F.utm().utm_campaign;
    var detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
    var safeMode = detail.source_mode === 'zip' || detail.source_mode === 'url' ? detail.source_mode : 'github';
    F.track('scan_started', {
      repo_public: Boolean(detail.repo_public),
      source_mode: safeMode,
      referred: acquisition === 'slopcheck-share-assessment'
    });
  });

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
        var modeAttr = target.getAttribute('data-source-mode');
        var sourceMode = modeAttr === 'zip' || modeAttr === 'url' ? modeAttr : 'github';
        var props = {
          scan_ok: true,
          repo_public: target.getAttribute("data-repo-public") === "true",
          source_mode: sourceMode,
          referred: F.utm().utm_campaign === "slopcheck-share-assessment"
        };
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

  function newSubmissionId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    var bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    var hex = '';
    for (var j = 0; j < bytes.length; j += 1) {
      hex += (bytes[j] < 16 ? '0' : '') + bytes[j].toString(16);
    }
    return 'lead-' + hex;
  }

  function bindLeadForm() {
    var form = document.getElementById('leadForm');
    if (!form || typeof form.addEventListener !== 'function') return;

    var status = document.getElementById('leadStatus');
    var submit = form.querySelector('button[type="submit"]');
    var submissionId = null;

    form.addEventListener('submit', async function (event) {
      if (typeof window.fetch !== 'function') return;
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      status.textContent = 'Sending request…';

      try {
        if (!submissionId) submissionId = newSubmissionId();
        var data = Object.fromEntries(new FormData(form));
        data.submission_id = submissionId;
        var response = await fetch('/api/lead', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
        var result = await response.json();
        if (response.ok && result.stored === true) {
          status.textContent = 'Request received. We will reply with the invoice and delivery details.';
          form.hidden = true;
          return;
        }
        if (response.status >= 400 && response.status < 500) submissionId = null;
        status.textContent = result.error === 'invalid_repo'
          ? 'Enter a public GitHub repository URL or owner/repo.'
          : result.error === 'rate_limited'
            ? 'Too many requests. Use the email link below if you still need an invoice.'
            : 'We could not confirm receipt. You can use the email link below.';
      } catch {
        status.textContent = 'We could not confirm receipt. You can use the email link below.';
      } finally {
        submit.disabled = false;
      }
    });
  }

  observeResult();
  bindLeadForm();
})();
