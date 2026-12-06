# SlopCheck Product Portfolio, SlopCheck Lite Economics & Day-1 Monetisation Analysis

- **Date:** 2026-12-06
- **Scope:** Shared portfolio architecture, SlopCheck Lite pricing analysis (undecided pending founder approval), and Day-1 advertising provider selection under the A$0 incremental spend constraint.

---

## 1. Coherent Product Portfolio Architecture

All seven offerings share `src/products/entitlements.js`, `src/ingestion/` (URL + pure-JS ZIP), `src/project/` (feature index + inference-free relationship graph + system analysis), `src/engine/`, and `src/report/`:

| Product | Status | Commercial Unit | Price | Analytical Depth & Delivery |
|---|---|---|---|---|
| **SlopCheck Free** | **Active** | 1 repo (or monorepo) | A$0 (ad-supported) | Browser 4-area v4.1 engine (250 GitHub files / 3 MB or 500 local ZIP files / 6 MB), unblurred findings, coding-agent prompts |
| **SlopCheck Lite** | Architecture ready (unactivated) | Connected multi-repo system (up to 6 repos) | Undecided (see Section 2) | Ad-free browser-executed combined system analysis using Free's pure-JS engine + relationship graph (no container PDF/native scanners) |
| **SlopCheck** | **Active** | Single repo or connected multi-repo system (up to 10 repos) | A$79 inc GST (discount/promo codes supported, e.g. A$39.50) | Ad-free hardened Docker native scanners (Gitleaks, OSV-Scanner CVEs, Opengrep, TS AST, dep-cruiser, Lizard, Impeccable, Vale), cross-repo analysis, consolidated PDF, Wave 1–3 Markdown backlog, JSON evidence |
| **SlopCheck Care / Care Pro / Remediate / Deep** | Planned roadmap | Connected systems | Pending post-launch | Continuous monitoring, dependency watch, PR checks, guided remediation, deep architectural audits on the same shared feature index |

---

## 2. SlopCheck Lite Unit Economics & Pricing Recommendation (Pending Founder Sign-Off)

Because SlopCheck Lite executes its pure-JS + cross-repo relationship/system engine inside the user's browser (or lightweight pre-check without `nexus-debian` container compute or R2 PDF storage):

- **Estimated variable fulfilment cost:** Stripe AU fee (`1.75% + A$0.30` -> ~A$0.63 at A$19, ~A$0.81 at A$29), R2/KV entitlement token < A$0.01, total COGS **< A$0.90/order**.
- **Recommended price band (undecided, requires founder approval):** **A$19–A$29 AUD inc GST** one-off.
  - High enough to clear Stripe fees comfortably (>94% contribution margin, ~A$18–A$28 net/order) and prevent trivial cannibalisation of low-price impulse buyers who actually need full-tree native verification.
  - Low enough below A$79 (~2.7x–4.1x gap) so teams comparing multi-repo combined structure vs containerised Gitleaks/OSV-Scanner/PDF/Markdown backlog have a clear value ladder without confusing buyers.
- **Launch decision:** Architecture established cleanly (`src/products/entitlements.js`), pricing and Stripe Checkout unactivated until approved post-Violet launch.

---

## 3. Advertising & Monetisation Evaluation (Day-1 Activation)

### Provider Comparison

| Provider | Traffic Minimum | Privacy & Cookies | Payout / Viability at Launch | Integration Decision |
|---|---|---|---|---|
| **Direct zero-cookie sponsor cards (`direct`)** | **0 minimum** | **Zero cookies**, zero third-party JS, plain `rel="sponsored noopener"` card | Viable Day 1 via direct developer tool sponsor outreach; A$0 infra cost | **Activated as Day-1 primary provider slot (`public/ads.js`)** |
| **House upgrade & sponsor discovery cards (`house`)** | **0 minimum** | **Zero cookies**, local static copy only | Converts free users to A$79 / recruits direct sponsors automatically while direct slot inventory fills | **Active Day-1 fallback** |
| **EthicalAds** | ~50,000 monthly pageviews (exceptions possible) | **Zero cookies**, contextual-only, honours DNT/GPC (~70% share, ~US$2.25–$2.75 CPM) | Strong medium-term developer network; ineligible at Day-0 traffic until site volume builds | **Adapter built (`ethicalads`), ready without code changes upon publisher approval** |
| **Perch Ads** | Low/new independent dev sites accepted | Contextual developer placements | Viable Day-1 low-traffic third-party option once founder completes human publisher account onboarding | **Documented; requires human account/payout setup** |
| **Carbon Ads (BuySellAds)** | ~10,000 monthly pageviews | Sets `carbonads.net` / `syndicateads.net` cookies & technical identifiers | US$1.50–$2.30 CPM | **Excluded by default** unless explicit consent + privacy policy revision |
| **Google AdSense / Ezoic** | AdSense: 0 min (requires 15–20+ content pages & review); Ezoic: 250k MAU | Third-party tracking cookies, TCF/CMP consent banner required | Low dev CPM, high ad-block rate, undermines non-tracked privacy trust | **Excluded**; consent-gated adapter hook retained only if explicitly opted in later |

### Implementation Delivered (`public/ads.js`)
- Provider-agnostic slot mounted inside `<aside id="sponsor-slot" class="sponsor-slot" aria-label="Sponsor">`, visually separated below findings, excluded on `/terms/`, `/thanks/`, `/report/`, and `@media print`.
- Sets **zero cookies**, never alters verdicts/findings, never inspects repo contents, honours `DNT=1` / `GPC=true`, and dispatches cookieless telemetry (`ad_impression`, `ad_click`, `sessionStorage` session conversion tracking).
- **Specific blocker for external third-party Day-1 ad network revenue:** No third-party ad network pays immediate cash before publisher application & domain traffic approval (AdSense requires site content review + cookie consent CMP; EthicalAds ~50k PV/mo; Carbon ~10k PV/mo + cookies). Shipping Day-1 `direct` + `house` placements satisfies privacy commitments immediately at A$0 cost and enables direct sponsor activation without code or deployment delays.
