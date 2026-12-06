(function () {
  'use strict';

  var CONFIG = {
    websiteId: '7694f18a-7ce0-4b5e-afba-05d35c75e499',
    hostUrl: 'https://analytics.axionventures.com.au',
    allowedHosts: ['slopcheck.axionventures.com.au'],
    verifyHosts: ['localhost', '127.0.0.1'],
    optOutKey: 'slopcheck.analytics.exclude'
  };

  var EVENTS = {
    VISIT: 'slopcheck_visit',
    SCAN_FORM_VIEWED: 'scan_form_viewed',
    SCAN_STARTED: 'scan_started',
    SCAN_COMPLETED: 'scan_completed',
    SCAN_FAILED: 'scan_failed',
    RESULT_SHARED: 'result_shared',
    SHARE_COPIED: 'share_copied',
    FINDING_PROMPT_COPIED: 'finding_prompt_copied',
    UPGRADE_CLICKED: 'upgrade_clicked',
    SPONSOR_CLICKED: 'sponsor_clicked',
    HISTORY_ENABLED: 'history_enabled',
    HISTORY_DISABLED: 'history_disabled',
    HISTORY_CLEARED: 'history_cleared',
    PRICE_VIEWED: 'price_viewed',
    REPORT_VIEW_CLICKED: 'report_view_clicked',
    CHECKOUT_STARTED: 'checkout_started',
    INVOICE_REQUEST_SUBMITTED: 'invoice_request_submitted',
    UPGRADE_INTENT: 'upgrade_intent',
    CI_PAGE_VIEW: 'ci_page_view',
    TEARDOWN_VIEW: 'teardown_view',
    OUTBOUND_CLICK: 'outbound_click',
    PAGE_VIEW: 'page_view'
  };

  var UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  var pending = [];
  var trackerRequested = false;
  var verification = false;

  function readUtm() {
    var out = {};
    try {
      var params = new URLSearchParams(window.location.search);
      UTM_KEYS.forEach(function (key) {
        var value = params.get(key);
        if (value) out[key] = String(value).slice(0, 120);
      });
    } catch (error) {}
    return out;
  }

  function automationUserAgent() {
    var ua = (navigator.userAgent || '') + ' ' + (navigator.appVersion || '');
    return /HeadlessChrome|Electron|PhantomJS|SlimerJS|Puppeteer|Playwright|Chrome-Lighthouse|bingbot|Googlebot|crawler|spider|curl\/|wget\/|python-requests|axios\/|uptime|pingdom|statuscake|site24x7|datadog/i.test(ua);
  }

  function exclusionReason() {
    var host = window.location.hostname;
    try {
      var params = new URLSearchParams(window.location.search);
      if (params.get('analytics') === 'off') {
        try { localStorage.setItem(CONFIG.optOutKey, '1'); } catch (error) {}
        return 'opted-out-query';
      }
      if (params.get('analytics') === 'on') {
        try { localStorage.removeItem(CONFIG.optOutKey); } catch (error) {}
      }
      if (params.get('analytics') === 'verify' && CONFIG.verifyHosts.indexOf(host) !== -1) {
        verification = true;
      }
      if (localStorage.getItem(CONFIG.optOutKey) === '1') return 'opted-out';
    } catch (error) {}

    if (navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.msDoNotTrack === '1') return 'do-not-track';
    if (navigator.globalPrivacyControl === true || window.globalPrivacyControl === true) return 'global-privacy-control';
    if (verification) return null;
    if (navigator.webdriver === true) return 'automation-webdriver';
    if (automationUserAgent()) return 'automation-user-agent';
    if (CONFIG.allowedHosts.indexOf(host) === -1) return 'host-not-allowed';
    return null;
  }

  function send(name, data) {
    if (!name) return;
    try {
      if (window.umami && typeof window.umami.track === 'function') {
        window.umami.track(name, data && typeof data === 'object' ? data : undefined);
      }
    } catch (error) {}
  }

  function flush() {
    if (!window.umami || typeof window.umami.track !== 'function') return false;
    while (pending.length > 0) {
      var item = pending.shift();
      send(item[0], item[1]);
    }
    return true;
  }

  function track(name, data) {
    if (!api.enabled || !name) return;
    var props = Object.assign({}, utm, data && typeof data === 'object' ? data : {});
    if (verification) props.verification = 1;
    if (window.umami && typeof window.umami.track === 'function') {
      flush();
      send(name, props);
      return;
    }
    pending.push([name, props]);
  }

  function parseProps(element) {
    var raw = element && element.getAttribute ? element.getAttribute('data-analytics-props') : null;
    if (!raw) return {};
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
      return {};
    }
  }

  function bucket(value, edges) {
    var number = Number(value);
    if (!isFinite(number)) return 'unknown';
    for (var i = 0; i < edges.length; i += 1) {
      if (number < edges[i]) return i === 0 ? 'under-' + edges[i] : edges[i - 1] + '-' + (edges[i] - 1);
    }
    return edges[edges.length - 1] + '-plus';
  }

  function observeVisible(selector, callback) {
    var nodes = document.querySelectorAll(selector);
    Array.prototype.forEach.call(nodes, function (node) {
      var fired = false;
      function check() {
        if (fired) return;
        if (node.offsetParent === null && node.getClientRects().length === 0) return;
        fired = true;
        callback(node);
      }
      if (typeof MutationObserver === 'function') {
        new MutationObserver(check).observe(node, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true
        });
        if (node.parentNode) {
          new MutationObserver(check).observe(node.parentNode, { attributes: true, childList: true });
        }
      }
      if (typeof IntersectionObserver === 'function') {
        var observer = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) {
              check();
              observer.disconnect();
            }
          });
        }, { threshold: 0.5 });
        observer.observe(node);
      }
      check();
    });
  }

  function bindClicks() {
    document.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || !target.closest) return;

      var tagged = target.closest('[data-analytics-event]');
      if (tagged) {
        var name = tagged.getAttribute('data-analytics-event');
        if (name) track(name, parseProps(tagged));
      }

      var link = target.closest('a[href]');
      if (!link) return;
      if (tagged) return;

      if (link.origin === window.location.origin && link.pathname.indexOf('/report') === 0) {
        track(EVENTS.REPORT_VIEW_CLICKED, { placement: 'link' });
        return;
      }

      if (link.href.indexOf('mailto:') === 0) {
        var address = link.href.slice('mailto:'.length).split('?')[0];
        var emailHost = address.indexOf('@') === -1 ? 'unknown' : address.split('@')[1];
        track(EVENTS.OUTBOUND_CLICK, {
          link_type: 'email',
          destination: emailHost,
          context: window.location.pathname
        });
        return;
      }
      if (link.href.indexOf('http') === 0) {
        try {
          var host = new URL(link.href).hostname;
          if (CONFIG.allowedHosts.indexOf(host) === -1) {
            track(EVENTS.OUTBOUND_CLICK, {
              link_type: 'external',
              destination: host,
              context: window.location.pathname
            });
          }
        } catch (error) {}
      }
    }, true);
  }

  function bindForms() {
    document.addEventListener('submit', function (event) {
      var form = event.target && event.target.closest
        ? event.target.closest('[data-analytics-scan-form]')
        : null;
      if (form) track(EVENTS.SCAN_STARTED, { repo_public: true });
    }, true);
  }

  function bindScanOutcome() {
    observeVisible('[data-analytics-result]', function () {
      var gauge = document.getElementById('gauge');
      var scoreValue = document.getElementById('score-value');
      var findings = document.querySelectorAll('#tally li').length;
      track(EVENTS.SCAN_COMPLETED, {
        outcome: 'ok',
        score_band: gauge && gauge.getAttribute('data-band') ? gauge.getAttribute('data-band') : 'unknown',
        score_bucket: bucket(scoreValue && scoreValue.textContent, [15, 30, 50, 70]),
        finding_count_bucket: bucket(findings, [1, 3, 6, 10])
      });
    });

    observeVisible('[data-analytics-error]', function (node) {
      track(EVENTS.SCAN_FAILED, {
        outcome: 'error',
        error_kind: node.getAttribute('data-analytics-error') || 'unspecified'
      });
    });

    observeVisible('[data-analytics-scan-form]', function () {
      track(EVENTS.SCAN_FORM_VIEWED, {});
    });

    observeVisible('[data-analytics-price-view]', function (node) {
      track(EVENTS.PRICE_VIEWED, parseProps(node));
    });
  }

  function pageEvents() {
    var path = window.location.pathname;
    if (path === '/' || path === '/index.html') {
      track(EVENTS.VISIT, { page: '/' });
    } else if (path === '/ci' || path.indexOf('/ci/') === 0) {
      track(EVENTS.CI_PAGE_VIEW, { page: path });
    } else if (path.indexOf('/teardowns/') === 0) {
      track(EVENTS.TEARDOWN_VIEW, { page: path });
    } else {
      track(EVENTS.PAGE_VIEW, { page: path });
    }
  }

  function ready(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else {
      fn();
    }
  }

  var utm = readUtm();
  var reason = exclusionReason();
  var api = {
    enabled: reason === null,
    excludedReason: reason,
    verification: verification,
    utm: utm,
    track: track,
    EVENTS: EVENTS
  };
  window.slopcheckAnalytics = api;

  if (!api.enabled || trackerRequested) return;
  trackerRequested = true;

  var script = document.createElement('script');
  script.async = true;
  script.defer = true;
  script.src = CONFIG.hostUrl.replace(/\/$/, '') + '/script.js';
  script.setAttribute('data-website-id', CONFIG.websiteId);
  script.setAttribute('data-host-url', CONFIG.hostUrl.replace(/\/$/, ''));
  script.setAttribute('data-domains', verification ? window.location.hostname : CONFIG.allowedHosts.join(','));
  script.setAttribute('data-do-not-track', 'true');
  script.onload = function () {
    flush();
    if (Object.keys(utm).length > 0 && window.umami && typeof window.umami.identify === 'function') {
      try { window.umami.identify(utm); } catch (error) {}
    }
  };
  (document.head || document.documentElement).appendChild(script);

  ready(function () {
    pageEvents();
    bindClicks();
    bindForms();
    bindScanOutcome();
  });
})();
