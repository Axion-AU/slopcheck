/* Slopcheck funnel instrumentation.
 *
 * Dependency-free and privacy-safe. Emits named funnel events into Umami when
 * the tracker is present, and queues them briefly if the tracker loads late.
 * With no tracker it is a no-op. It never sends repository names, email
 * addresses or other personal data: the property dictionary is fixed in
 * docs/funnel-events.md.
 */
(function () {
  'use strict';

  var DEBUG =
    window.SLOPCHECK_DEBUG === true ||
    /(?:[?&]debug=1)(?:&|$)/.test(window.location.search);

  var EVENTS = {
    VISIT: 'slopcheck_visit',
    SCAN_STARTED: 'scan_started',
    SCAN_COMPLETED: 'scan_completed',
    REPORT_VIEWED: 'report_viewed',
    PRICE_VIEWED: 'price_viewed',
    UPGRADE_INTENT: 'upgrade_intent',
    CHECKOUT_STARTED: 'checkout_started',
    LEAD_FORM_VIEWED: 'lead_form_viewed',
    LEAD_EMAIL_SUBMITTED: 'lead_email_submitted',
    INVOICE_REQUEST_SUBMITTED: 'invoice_request_submitted',
    OUTBOUND_CLICK: 'outbound_click'
  };

  var pending = [];
  var visitorSource = queryParams();

  function isOptedOut() {
    if (
      window.SLOPCHECK_ANALYTICS_OPT_OUT === true ||
      navigator.globalPrivacyControl === true ||
      navigator.doNotTrack === '1' ||
      window.doNotTrack === '1' ||
      navigator.msDoNotTrack === '1'
    ) {
      return true;
    }
    try {
      return window.localStorage && window.localStorage.getItem('slopcheck_analytics_opt_out') === '1';
    } catch (error) {
      return false;
    }
  }

  function isTestEvent() {
    if (window.SLOPCHECK_TEST === true || navigator.webdriver === true) return true;
    try {
      var host = window.location.hostname;
      if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return true;
      if (/(?:[?&](?:test|e2e|synthetic)=1)(?:&|$)/.test(window.location.search)) return true;
    } catch (error) {}
    return false;
  }

  function doNotTrack() {
    return isOptedOut() || isTestEvent();
  }

  function queryParams() {
    var out = {};
    var keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
    try {
      var params = new URLSearchParams(window.location.search);
      if (/^[0-9a-f-]{36}$/.test(params.get('ref') || '')) {
        out.utm_source = 'bluesky';
        out.utm_medium = 'scorecard';
        out.utm_campaign = 'slopcheck-share-assessment';
      }
      keys.forEach(function (key) {
        var value = params.get(key);
        if (value) out[key] = String(value).slice(0, 120);
      });
    } catch (error) {}
    return out;
  }

  function referringHost() {
    try {
      if (!document.referrer) return 'direct';
      var host = new URL(document.referrer).hostname.toLowerCase();
      return host === window.location.hostname.toLowerCase() ? 'internal' : host || 'unknown';
    } catch (error) {
      return 'unknown';
    }
  }

  function attributionChannel(refHost, utm) {
    if (utm && (utm.utm_source || utm.utm_medium)) {
      if (utm.utm_medium === 'organic' || /^(?:google|bing|duckduckgo|perplexity|chatgpt|claude)$/i.test(utm.utm_source || '')) {
        return 'organic';
      }
      return 'campaign';
    }
    if (refHost === 'direct' || refHost === 'internal' || refHost === 'unknown') return refHost;
    if (/(?:^|\.)(?:google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.brave\.com|search\.yahoo\.com|ecosia\.org|qwant\.com|kagi\.com|perplexity\.ai|chatgpt\.com|claude\.ai|baidu\.com)$/i.test(refHost)) {
      return 'organic';
    }
    return 'referral';
  }

  function entryPath() {
    try {
      return window.location.pathname.slice(0, 200) || '/';
    } catch (error) {
      return '/';
    }
  }

  function hasTracker() {
    return window.umami && typeof window.umami.track === 'function';
  }

  function send(name, payload) {
    try {
      window.umami.track(name, payload);
    } catch (error) {
      if (DEBUG) console.warn('[funnel:error]', name, error);
    }
  }

  function flush() {
    if (!hasTracker()) return false;
    while (pending.length > 0) {
      var item = pending.shift();
      send(item[0], item[1]);
    }
    return true;
  }

  function track(name, data) {
    if (!name) return;
    var payload = data && typeof data === 'object' ? data : {};
    if (doNotTrack()) {
      if (DEBUG) console.debug('[funnel:skipped-dnt]', name, payload);
      return;
    }
    if (hasTracker()) {
      // Drain anything queued while the tracker loaded, in its original order.
      if (pending.length > 0) flush();
      send(name, payload);
      if (DEBUG) console.debug('[funnel]', name, payload);
      return;
    }
    pending.push([name, payload]);
    if (DEBUG) console.debug('[funnel:queued]', name, payload);
    // The Umami script may still be loading. Retry for about ten seconds.
    var attempts = 0;
    var timer = setInterval(function () {
      attempts += 1;
      if (flush() || attempts > 40) clearInterval(timer);
    }, 250);
  }

  function propsFrom(element) {
    var raw = element && element.getAttribute ? element.getAttribute('data-funnel-props') : null;
    if (!raw) return {};
    try {
      return JSON.parse(raw) || {};
    } catch (error) {
      return {};
    }
  }

  function checkoutProps(element, base) {
    var props = {};
    var key;
    for (key in base) {
      if (Object.prototype.hasOwnProperty.call(base, key)) props[key] = base[key];
    }
    props.rail = element.getAttribute('data-checkout-rail') || 'stripe';
    return props;
  }

  function bindClicks(root) {
    (root || document).addEventListener(
      'click',
      function (event) {
        var target = event.target;
        if (!target || !target.closest) return;

        var element = target.closest('[data-funnel]');
        if (element) {
          track(element.getAttribute('data-funnel'), propsFrom(element));
        }

        var checkout = target.closest('[data-checkout-rail]');
        if (checkout) {
          track(EVENTS.CHECKOUT_STARTED, checkoutProps(checkout, propsFrom(checkout)));
        }
      },
      { capture: true }
    );
  }

  function bindSubmits(root) {
    (root || document).addEventListener(
      'submit',
      function (event) {
        var form = event.target;
        if (!form || !form.closest) return;
        var element = form.closest('[data-funnel-submit]');
        if (element) track(element.getAttribute('data-funnel-submit'), propsFrom(element));
      },
      { capture: true }
    );
  }

  function observePrices() {
    var nodes = document.querySelectorAll('[data-funnel-price]');
    if (nodes.length === 0) return;
    var seen = false;

    function fire(element) {
      if (seen) return;
      seen = true;
      var props = propsFrom(element);
      if (!props.price) props.price = 79;
      if (!props.currency) props.currency = 'AUD';
      if (!props.tier) props.tier = 'fix-report';
      track(EVENTS.PRICE_VIEWED, props);
    }

    if (typeof window.IntersectionObserver !== 'function') {
      fire(nodes[0]);
      return;
    }

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            fire(entry.target);
            observer.disconnect();
          }
        });
      },
      { threshold: 0.5 }
    );

    Array.prototype.forEach.call(nodes, function (node) {
      observer.observe(node);
    });
  }

  function visit() {
    var refHost = referringHost();
    var utm = queryParams();
    var props = {
      entry_path: entryPath(),
      referrer_host: refHost,
      channel: attributionChannel(refHost, utm)
    };
    var key;
    for (key in utm) {
      if (Object.prototype.hasOwnProperty.call(utm, key)) props[key] = utm[key];
    }
    track(EVENTS.VISIT, props);
  }

  function ready(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else {
      fn();
    }
  }

  if (!doNotTrack() && !hasTracker()) {
    var tracker = document.createElement('script');
    tracker.async = true;
    tracker.src = 'https://analytics.axionventures.com.au/script.js';
    tracker.dataset.websiteId = '7694f18a-7ce0-4b5e-afba-05d35c75e499';
    tracker.dataset.excludeSearch = 'true';
    tracker.dataset.excludeHash = 'true';
    tracker.dataset.doNotTrack = 'true';
    tracker.addEventListener('load', flush, { once: true });
    document.head.append(tracker);
  }

  ready(function () {
    visit();
    bindClicks(document);
    bindSubmits(document);
    observePrices();
  });

  window.slopcheckFunnel = {
    EVENTS: EVENTS,
    track: track,
    flush: flush,
    utm: function () { return { ...visitorSource }; },
    doNotTrack: doNotTrack,
    entryPath: entryPath,
    referringHost: referringHost
  };
})();
