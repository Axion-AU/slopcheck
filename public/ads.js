/* Provider-agnostic, privacy-respecting advertising layer for SlopCheck Free.
 *
 * Supported providers:
 *   - "direct": Static zero-cookie sponsor cards served directly from SlopCheck
 *   - "house": Non-intrusive SlopCheck A$79 / sponsor-slot placement cards
 *   - "perch": Privacy-first low-traffic developer network hook (skips when DNT/GPC set)
 *   - "ethicalads": Contextual cookieless EthicalAds unit (skips when DNT/GPC set)
 *   - "consent-gated": Requires explicit opt-in consent and no DNT/GPC before
 *     invoking any third-party script hook
 *
 * Strictly zero influence on assessment verdicts, scores, or findings.
 * Never active on /terms/, /thanks/, /report/, or print layouts.
 */

const EXCLUDED_ROUTES = /^\/(?:terms|thanks|report)(?:\/|$)/i;
const SESSION_KEY = "slopcheck_ad_session_v1";

const HOUSE_CREATIVES = [
  {
    id: "house-a79-full",
    badge: "SlopCheck Paid",
    headline: "Need full-tree native verification for this repository?",
    body: "Upgrade this scan to run Gitleaks, OSV-Scanner CVEs, Opengrep SAST, TypeScript AST, Impeccable UI, Vale prose checks, and receive a PDF report + Wave 1-3 Markdown backlog.",
    ctaLabel: "See the A$79 assessment",
    href: "/report/",
    rel: "noopener",
  },
  {
    id: "house-direct-sponsor",
    badge: "Direct Sponsor Slot",
    headline: "Reach founders and engineers auditing AI-built apps",
    body: "Zero-cookie, contextual developer tool sponsorships help keep SlopCheck Free unlimited on public repositories and local ZIP uploads.",
    ctaLabel: "Sponsor SlopCheck Free",
    href: "mailto:hello@axionventures.com.au?subject=SlopCheck%20Free%20Sponsorship",
    rel: "sponsored noopener",
  },
];

export function isPrivacySignalActive(win = window, nav = navigator) {
  return Boolean(
    nav?.doNotTrack === "1" ||
    win?.doNotTrack === "1" ||
    nav?.globalPrivacyControl === true
  );
}

function recordTelemetry(type, detail) {
  try {
    const raw = window.sessionStorage?.getItem(SESSION_KEY);
    const state = raw ? JSON.parse(raw) : { impressions: 0, clicks: 0, lastCreative: null };
    if (type === "ad_impression") {
      state.impressions += 1;
      state.lastCreative = detail.creativeId;
    } else if (type === "ad_click") {
      state.clicks += 1;
      state.lastClickedCreative = detail.creativeId;
    }
    window.sessionStorage?.setItem(SESSION_KEY, JSON.stringify(state));
  } catch {
    /* Ignore private browsing storage denials */
  }
  try {
    if (window.umami && typeof window.umami.track === "function") {
      window.umami.track(type, { provider: detail.provider, creative: detail.creativeId });
    }
    window.dispatchEvent(new CustomEvent("slopcheck:telemetry", { detail: { type, ...detail } }));
  } catch {
    /* Ignore telemetry dispatch issues */
  }
}

function renderCard(container, { provider, card }) {
  container.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = "sponsor-card";

  const meta = document.createElement("div");
  meta.className = "sponsor-meta";
  const badge = document.createElement("span");
  badge.className = "sponsor-badge";
  badge.textContent = card.badge || "Sponsor";
  const note = document.createElement("span");
  note.className = "sponsor-privacy";
  note.textContent = "Zero cookies · Independent of scan results";
  meta.append(badge, note);

  const body = document.createElement("div");
  body.className = "sponsor-copy";
  const title = document.createElement("strong");
  title.textContent = card.headline;
  const desc = document.createElement("p");
  desc.textContent = card.body;
  body.append(title, desc);

  const link = document.createElement("a");
  link.className = "btn-secondary sponsor-cta";
  link.href = card.href;
  if (card.rel) link.rel = card.rel;
  if (/^https?:\/\//i.test(card.href)) link.target = "_blank";
  link.textContent = card.ctaLabel;
  link.addEventListener("click", () => {
    recordTelemetry("ad_click", { provider, creativeId: card.id });
  });

  wrap.append(meta, body, link);
  container.append(wrap);
  container.hidden = false;
  recordTelemetry("ad_impression", { provider, creativeId: card.id });
}

export function mountSponsorSlot(container, options = {}) {
  if (!container) return { rendered: false, reason: "missing_container" };
  const path = typeof window !== "undefined" ? window.location.pathname : "/";
  if (EXCLUDED_ROUTES.test(path)) {
    container.hidden = true;
    return { rendered: false, reason: "excluded_route" };
  }

  const mode = (options.mode || container.dataset.adProvider || "direct").toLowerCase();
  if (mode === "off") {
    container.hidden = true;
    return { rendered: false, reason: "disabled" };
  }

  const directSponsors = Array.isArray(options.directSponsors) ? options.directSponsors : [];
  if (mode === "direct" && directSponsors.length > 0) {
    const pick = directSponsors[Math.floor(Math.random() * directSponsors.length)];
    renderCard(container, { provider: "direct", card: pick });
    return { rendered: true, provider: "direct", creativeId: pick.id };
  }

  if (mode === "ethicalads") {
    if (isPrivacySignalActive()) {
      const card = HOUSE_CREATIVES[0];
      renderCard(container, { provider: "house-dnt-fallback", card });
      return { rendered: true, provider: "house-dnt-fallback", creativeId: card.id };
    }
    const pub = options.ethicalAdsPublisher || container.dataset.eaPublisher;
    if (pub) {
      container.replaceChildren();
      const ea = document.createElement("div");
      ea.setAttribute("data-ea-publisher", pub);
      ea.setAttribute("data-ea-type", "text");
      container.append(ea);
      container.hidden = false;
      recordTelemetry("ad_impression", { provider: "ethicalads", creativeId: pub });
      return { rendered: true, provider: "ethicalads", creativeId: pub };
    }
  }

  if (mode === "consent-gated") {
    const hasConsent = options.hasConsent === true && !isPrivacySignalActive();
    if (!hasConsent || typeof options.loadThirdParty !== "function") {
      const card = HOUSE_CREATIVES[0];
      renderCard(container, { provider: "house-no-consent-fallback", card });
      return { rendered: true, provider: "house-no-consent-fallback", creativeId: card.id };
    }
    options.loadThirdParty(container);
    container.hidden = false;
    recordTelemetry("ad_impression", { provider: "consent-gated", creativeId: "external" });
    return { rendered: true, provider: "consent-gated", creativeId: "external" };
  }

  // Default Day-1 zero-cookie house fallback
  const idx = (Date.now() % HOUSE_CREATIVES.length);
  const card = HOUSE_CREATIVES[idx];
  renderCard(container, { provider: "house", card });
  return { rendered: true, provider: "house", creativeId: card.id };
}
