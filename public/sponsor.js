import {
  isPrivacySignalActive, isSponsorRoute, resolveSponsorMode, shouldLoadSponsorScript,
} from './results-lib.js';

const ETHICALADS_LOADER = 'https://cdn.ethicalads.io/ads.js';
const SPONSOR_EVENT = 'sponsor_clicked';

export function readSponsorMode(doc, win) {
  const slot = doc && doc.querySelector('aside.sponsor-slot');
  const fromConfig = win && win.SLOPCHECK_CONFIG && win.SLOPCHECK_CONFIG.SPONSOR_MODE;
  const fromSlot = slot && slot.dataset.sponsorMode;
  return resolveSponsorMode(fromConfig || fromSlot || 'direct');
}

export function initSponsor({ document: doc = document, window: win = window } = {}) {
  const slot = doc && doc.querySelector('aside.sponsor-slot[aria-label="Sponsor"]');
  if (!slot) return { mode: 'off', shown: false, loader: false, reason: 'no-slot' };

  const mode = readSponsorMode(doc, win);
  const privacySignal = isPrivacySignalActive(win && win.navigator);
  const excluded = isSponsorRoute(win && win.location && win.location.pathname);
  const shown = mode !== 'off' && !excluded;

  slot.hidden = !shown;
  slot.dataset.mode = mode;
  slot.setAttribute('aria-label', 'Sponsor');

  if (!shown) {
    return { mode, shown: false, loader: false, excluded, privacySignal };
  }

  for (const link of slot.querySelectorAll('a')) {
    link.rel = 'sponsored noopener noreferrer';
  }

  const loader = shouldLoadSponsorScript({ mode, dnt: privacySignal, gpc: privacySignal });
  if (loader) {
    const ad = doc.createElement('div');
    ad.className = 'ethicalads-placement';
    ad.dataset.eaPublisher = 'slopcheck';
    ad.dataset.eaType = 'text';
    ad.setAttribute('aria-label', 'Contextual advertisement');
    slot.append(ad);
    const script = doc.createElement('script');
    script.async = true;
    script.defer = true;
    script.src = ETHICALADS_LOADER;
    script.dataset.doNotTrack = 'true';
    (doc.head || doc.documentElement).append(script);
  }

  slot.addEventListener('click', () => {
    const api = win && win.slopcheckAnalytics;
    if (api && typeof api.track === 'function') {
      api.track(SPONSOR_EVENT, { placement: 'results', mode, third_party: loader });
    }
  });

  return { mode, shown: true, loader, excluded, privacySignal };
}
