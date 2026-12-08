# SlopCheck Free Scanner Product & Advertising Specification

- **Status:** Approved product direction for implementation
- **Date:** 2026-12-06
- **Owner:** Axion Ventures (SlopCheck v4.0.0)
- **Constraints:** A$0 incremental expenditure; preserve zero-cookie, zero-tracker, DNT/GPC-honouring privacy commitments; maintain strict editorial standards (`docs/editorial-standards.md`); keep sandbox and live Stripe/Cloudflare resources separate; do not introduce Care / Care Pro / Remediate / Deep tiers.

---

## 1. Strategic Repositioning & Competitive Reference (`slopcheck.dev`)

### 1.1 Product Thesis
The free SlopCheck scanner is an independent, slightly feature-limited, advertising-supported tier of the v4.0.0 four-area SlopCheck assessment. It is **not** a separate 11-regex marketing toy or teaser widget strapped to an unrelated paid service.

A founder, agency principal, or solo builder who pastes a public GitHub repository URL must receive an immediately useful four-area assessment that:
1. Uses the exact same methodology, four-area model, and plain-English verdicts as the A$79 assessment.
2. Delivers every check that can be executed cleanly at A$0 incremental cost without blurring, artificial redaction, or social-sharing paywalls.
3. Earns recommendations and repeat visits on its own merits while supporting itself through non-intrusive, privacy-respecting developer advertising and organic conversions to the A$79 full-tree container assessment.

### 1.2 Lessons from `slopcheck.dev` (Competitive Reference)
Reviewed `https://slopcheck.dev` (UI "vibe check" scanner with €5 unlock or X social-share gate):

| Pattern observed at `slopcheck.dev` | Decision for Axion SlopCheck | Rationale |
|---|---|---|
| Instant no-account URL scan on `/` | **Adopt** | Removes signup friction and makes the assessment immediately demonstrable. |
| Strong scorecard visual hierarchy and fast "is there a real problem?" comprehension | **Adopt** | Non-technical founders need clear verdicts at a glance before reading file-level evidence. |
| Categorised, scannable findings with concrete fix prompts | **Adopt** | Turns passive warnings into instructions a user can hand directly to Cursor, Claude Code, Bolt, or Lovable. |
| Contextual upgrade callout tied directly to what was found | **Adopt** | Paid differentiation should clearly explain the deeper work actually performed (full tree, native scanners, PDF, Wave 1–3 backlog), not generic sales slogans. |
| One-click shareability of assessment results | **Adopt** | Makes the result URL and plain-text/Markdown summary a natural sharing unit with collaborators and clients. |
| Blurring/withholding already-computed findings ("juicy findings stay blurred") | **Reject** | Breaks trust and undermines the product if an already-computed finding is deliberately hidden behind a paywall. |
| Forced social-post paywall ("log in and post on X to unlock") | **Reject** | Creates resentment and conflicts with no-account, privacy-respecting positioning. |
| Sarcastic "AI slop / YIKES" meme tone | **Reject** | Undermines Axion Ventures' engineering authority (`docs/editorial-standards.md`). Keep calm, evidence-led plain English. |

---

## 2. Unit Economics & Capacity Analysis

Every tier boundary in SlopCheck must rest on genuine economic or technical cost rather than arbitrary withholding.

### 2.1 Free Browser Assessment (GitHub Public Repositories)
- **Execution venue:** User's browser (`public/app.js`, `public/github.js`, bundled `public/assessment-engine.js`).
- **Incremental server cost to Axion:** **A$0.0000 per scan** (Cloudflare static asset delivery; zero Docker container CPU/memory, zero R2 writes, zero Resend quota consumed).
- **Network budget (`api.github.com` vs `raw.githubusercontent.com`):**
  - Unauthenticated GitHub REST API is capped at **60 requests/hour per client IP**. Each scan uses only **2 REST calls** (`GET /repos/{owner}/{repo}` + `GET /repos/{owner}/{repo}/git/trees/{branch}?recursive=1`), allowing up to **30 browser scans/hour/IP** cleanly.
  - Raw file reads (`raw.githubusercontent.com`) do **not** consume GitHub REST API quota.
  - Current limit (40 files / 600 KB, batch size 4) leaves significant browser headroom unused. Raising the browser sample budget to **120 prioritised files / 1.5 MB** (max 80 KB/file, batch size 6) costs Axion **A$0** and increases total browser run time only modestly (~1.5–3.5s parallel raw fetches + ~150–300ms pure-JS engine execution).

### 2.2 Free Live-URL Assessment (`AXI-116` Lightweight Mode on `nexus-debian`)
- **Execution venue:** `nexus-debian` (12 CPU cores, 31 GiB RAM, shared with paid A$79 Docker assessment jobs; `/var` headroom is tight at ~95%+ utilisation).
- **Economic & capacity boundary:** Unlike browser GitHub scans, server-side live-URL fetches incur host compute, outbound bandwidth, and SSRF/abuse surface.
  - Live-URL free scans **must** remain lightweight HTML/CSS/header static fetches (no headless Chromium/Playwright browser rendering farm for free users).
  - Strict resource isolation on `nexus-debian`: separate bounded worker quota, hard per-IP rate limiting, strict SSRF private-IP/loopback block, tight response size and wall-clock timeouts, temporary in-memory/tmpfs processing with zero retention, and lower scheduling priority than paid A$79 jobs.

### 2.3 Paid A$79 Assessment Economics (Measured Baseline)
Measured on `nexus-debian` hardened Docker container (`docs/operations-runbook.md`):
- Container wall time: ~4.9s–9.0s (`Axion-AU/slopcheck` 67 files in 4,938 ms, max RSS 187 MB; `Aometry/Aometry` 66 files in 8,832 ms).
- Fixed + variable fulfilment cost: Stripe AU domestic fee ~A$1.68 (`1.75% + A$0.30`; international cards slightly higher -> net A$75.90–A$77.30/order), Cloudflare Worker CPU & R2 7-day storage < A$0.02, Resend email A$0.00 (existing plan).
- Net margin per A$79 order: **~A$75.90–A$77.30** before GST accounting.
- **Implication:** Even at 0.5%–1.0% free-to-paid conversion, paid assessments dominate early-stage revenue while ad/sponsor income covers incremental exposure and compounds with organic growth.

### 2.4 Advertising Network Comparison & Privacy Compatibility

| Option | Privacy & Cookies | Minimum Traffic | Indicative Revenue | Decision |
|---|---|---|---|---|
| **EthicalAds** (selected network at scale) | Zero cookies, zero localStorage IDs, zero cross-site profiles; strict contextual page matching; honours DNT/GPC; sole ad network rule | ~50,000 monthly pageviews (exceptions for high-signal dev tools) | ~US$2.25–$2.75 CPM (70% publisher share -> ~A$3.50–$4.25 eCPM) | **Primary external network once eligible** |
| **Direct zero-cookie developer sponsorship** (pre-50k bridge) | Plain HTML/CSS static card served from `'self'`, zero third-party JS, zero pixels, `rel="sponsored noopener noreferrer"` | None (0 minimum pageviews) | Flat monthly/quarterly sponsor fee or house/partner slot at A$0 cost | **Launch mode (`off` or `direct`) while building toward 50k/mo** |
| **Carbon Ads (BuySellAds)** | Uses `carbonads.net` / `syndicateads.net` cookies & non-PII technical identifiers for ad delivery | ~10,000 monthly pageviews | ~US$1.50–$2.30 CPM | **Rejected** — contradicts zero-cookie / no-tracker guarantee |
| **Google AdSense / Programmatic RTB** | Third-party tracking cookies, fingerprinting risk, intrusive layout/CLS, CMP cookie banner required | Low | Variable low-trust CPM | **Rejected** — violates privacy commitments & damages brand authority |

### 2.5 Combined Monthly Revenue Projections (A$0 Incremental Spend)

Assumptions: 1.5–2.0 pageviews per free session, blended EthicalAds eCPM ~A$3.80/1,000 eligible impressions (adjusted for ~25% adblock/DNT filtering -> ~A$2.85 effective per session pageview pool), direct sponsor flat fee placeholder A$150–A$300/mo in mid-tier once negotiated, A$79 net margin A$76/order.

| Monthly Free Sessions | Sponsor / EthicalAds Income (est.) | Paid Conversion @ 0.5% | Paid Conversion @ 1.0% | Combined Net Contribution / mo |
|---|---|---|---|---|
| **1,000** (~2,000 PV) | A$0 (house/`off`) or ~A$100 direct starter | 5 orders (A$380) | 10 orders (A$760) | **A$380 – A$860** |
| **10,000** (~20,000 PV) | ~A$150–A$300 direct sponsor bridge | 50 orders (A$3,800) | 100 orders (A$7,600) | **A$3,950 – A$7,900** |
| **50,000** (~100,000 PV) | ~A$250–A$300 EthicalAds (at ~A$2.85–A$3.00 net/1k PV) | 250 orders (A$19,000) | 500 orders (A$38,000) | **A$19,250 – A$38,300** |

**Key takeaway:** Arbitrary artificial limits that reduce referral virality or trust directly harm the 0.5%–1.0% conversion engine worth A$76/order. Making the free assessment genuinely complete on sampled public code maximises sharing, organic search retention, advertiser quality, and A$79 upgrades.

---

## 3. Unified Methodology, Verdicts & Economically Justified Feature Boundary

### 3.1 Single Shared Vocabulary (Free and Paid)
Both tiers assess the **same four complementary areas** from `src/engine/schema.js` (`ASSESSMENT_AREAS`):
1. **Engineering quality** (`secrets_security`, `type_correctness`, `architecture_complexity`, `dependencies_licences`, `testing_ci`)
2. **Interface design** (`interface_design`, `web_surfaces`)
3. **Copywriting** (`copywriting`)
4. **Product simplicity and journeys** (`product_journeys`)

Both tiers use the **exact same verdict statuses** from `src/engine/triage.js`:
- **Fix now** (`confirmed_defect`) — verified issue affecting security, correctness, reliability, or user-facing quality.
- **Investigate** (`inferred_risk`) — signal requiring quick human or coding-agent confirmation against runtime context.
- **Simplify** (`recommended_simplification`) — unnecessary complexity, duplicated logic, decorative chrome, or extra journey steps to remove while preserving safeguards.
- **Working well** / **Keep as is** — positive verified engineering, copy, or safeguard choices the owner should leave untouched.
- **Partial coverage** — explicit disclosure whenever checks could not run in browser mode (e.g., native CVE DB, full-tree call graph, Vale prose linter, container AST/SAST).
- **Not applicable** — area/dimension intentionally excluded by repo type (`profile.applicableChecks`, e.g., CLI library with no UI).

**Score polarity alignment:** Replace the confusing inverted `0–100` "Risk index (lower is better)" emphasis in the browser UI with the v4.0.0 **4-Area Verdict Scorecard** + transparent sample/tool coverage summary (`Working well`, `Fix now`, `Investigate`, `Simplify`, `Partial coverage`, `Not applicable`). Retain a secondary deterministic numeric figure only where backwards-compatible schemas or tests expect it, never mislabelled as a quality score.

### 3.2 Economically Justified Feature Matrix (`Free` vs `A$79 Paid`)

Every limit below reflects a genuine runtime, tooling, or delivery boundary — never an artificially withheld cheap check:

| Capability | Free Assessment (A$0, Ad-Supported) | Paid Assessment (A$79 inc GST, Ad-Free) | Technical / Economic Justification for Difference |
|---|---|---|---|
| **Assessment areas** | All 4 areas (Engineering, Design, Copywriting, Product) | All 4 areas (Engineering, Design, Copywriting, Product) | Pure-JS heuristic engines already exist and cost A$0 in browser. |
| **Verdicts & methodology** | Identical (`Fix now`, `Investigate`, `Simplify`, `Working well`, `Partial coverage`, `Not applicable`) | Identical + explicit cross-scanner corroboration | Consistent product truth across both tiers. |
| **Findings visibility** | **100% unblurred** for every finding detected in scope | 100% full-tree findings | Never withhold already-computed browser findings. |
| **Per-finding detail** | Plain-English explanation, practical consequence, clickable GitHub file/line link, confidence, scope limitation, remediation guidance, **copyable coding-agent fix prompt** | Same + exact AST line ranges, blocking dependency edges, Wave 1–3 ordering, effort min–max estimates | Prompts and remediation guidance are deterministic transforms of findings (A$0 cost). |
| **Leave alone / Working well** | Shown from sampled files (`tsconfig` strictness, tests, CI workflow presence, safe patterns) | Full-tree corroborated strengths + intentional trade-offs preserved across modules | Prevents over-eager rewrites by coding agents on free scans too. |
| **Code coverage scope** | Up to **120 prioritised files / 1.5 MB** via public GitHub API (or lightweight public HTML/CSS URL mode via `AXI-116`) | **Full pinned-commit tree up to 1,500 files / 8 MB** via authenticated archive fetch on `nexus-debian` | Authenticated full-repo tarball download & extraction requires server worker and token management. |
| **Native container scanners** | Browser-safe pure-JS + heuristic analyzers only (`Partial coverage` shown honestly for native tools) | **Full hardened Docker suite:** Gitleaks, OSV-Scanner (live CVE DB), Opengrep (331 MIT SAST rules), Oxlint, TypeScript Compiler API, dependency-cruiser, Lizard, Ruff, Trivy, Impeccable CLI, Vale | Native binaries (`gitleaks`, `osv-scanner`, `opengrep`, `impeccable`, `vale`, etc.) and live CVE DBs require isolated container compute on `nexus-debian`. |
| **Deliverables & export** | Interactive browser report, shareable `?repo=owner/repo` URL, Copy Markdown summary, clean Print/Save-to-PDF view, opt-in local history | **Client-ready multi-page PDF** (with SVG architecture & journey diagrams), **Wave 1–3 Markdown backlog**, **structured JSON evidence**, 7-day signed R2 links | PDF rendering, SVG diagram generation, and durable private R2 storage consume worker/storage lifecycle & delivery SLA. |
| **Privacy & ad experience** | Runs locally in browser (public repos only); zero tracking cookies; **1 non-intrusive zero-cookie sponsor placement** | Private temporary runner processing, source deleted immediately, deliverables retained 7 days, **100% ad-free**, automatic Stripe refund if repo unreadable | Sponsored slot pays for free tier acquisition/hosting; paid buyers get clean client-forwardable deliverables and auto-refund protection. |

---

## 4. Unified Engine Reuse Architecture (Zero Divergent Engines)

We must **not** maintain two parallel assessment engines. Instead, unify the browser scanner directly onto `src/engine/*` and `src/report/*` through two small surgical refactors:

1. **Extract Node-free copywriting core (`src/engine/scanners/copywriting-core.js`):**
   - `src/engine/scanners/copywriting.js` currently imports `node:fs`, `node:os`, `node:path`, `./exec.js`, and `typescript` (`createSourceFile` for JSX parsing) strictly to invoke the `vale` binary and traverse TS ASTs.
   - Move `extractMarkupSegments`, locale JSON extraction, plain-language structural copy checks (`runCopywritingStructuralAudit`), and copy helper functions into `src/engine/scanners/copywriting-core.js` with **zero `node:*` imports** and lightweight regex/HTML extraction fallback when `ts` is absent. Keep `runValeCopywritingScanner` in `copywriting.js` importing from `copywriting-core.js` so `nexus-debian` full-tree Vale checks remain 100% unchanged.

2. **Make `typescript` optional in `src/engine/scanners/secret-adjudicator.js`:**
   - Currently imports `ts from "typescript"` (~9 MB package) only inside `findDeclarationOnLine` for AST inspection of `localStorage`/`sessionStorage`/analytics usage.
   - Export an injectable/default-line-context resolver in `secret-adjudicator.js` (`adjudicateSecretFinding({ item, fileText, parseTsDeclaration })`) so Node runners pass the TypeScript AST helper while browser bundles use zero-dependency `fileText` line-window matching (`~0 KB` overhead) with `src/engine/triage.js` intact and shared verbatim.

3. **Create Browser Unified Entrypoint (`src/engine/browser-assessment.js`):**
   - Pure-JS pipeline reusing existing modules unchanged:
     - `classifyRepository` (`src/engine/classify.js`) — populates inherited `tsconfig`, framework detection, and `fileRoles` (`production`, `test`, `fixture`, `verification-script`, `docs`).
     - Normalised adapter around `src/analysis.js` structural checks (secrets, sinks, type suppressions, test ratio, lockfiles, cohesion) -> mapped via `makeEvidenceItem` so synthetic test fixtures (`mock-*`) and inherited strict configs (`extends: ".../strict"`) get filtered out by the exact same `triageAssessment` logic used in paid reports.
     - Pure-JS `runUiDesignScanner` (`src/engine/scanners/ui-design.js`) -> `Interface design`.
     - Pure-JS `runCopywritingStructuralAudit` (`src/engine/scanners/copywriting-core.js`) -> `Copywriting`.
     - Pure-JS `runProductJourneysAnalysis` (`src/engine/scanners/product-journeys.js`) -> `Product simplicity and journeys`.
     - `analyseArchitecture`, `analyseQuality`, `analyseSurfaces`, `buildInventory` (`src/report/*` — verify zero `node:*` imports).
     - `triageAssessment` (`src/engine/triage.js`) with honest explicit `scannerRuns` entries marking container-only tools (`gitleaks`, `osv-scanner`, `opengrep`, `impeccable`, `vale`, etc.) as `unavailable` ("Container-only tool; runs in A$79 full-tree assessment") so affected dimensions surface `Partial coverage` truthfully.
     - `buildBacklog` (`src/report/backlog.js`) + `buildExecutiveOverview` (`src/report/executive.js`) -> produces actionable Wave-grouped findings with copyable coding-agent `agentPrompt` strings and "Working well" / "What to leave alone" summaries.
   - Preserve `src/analysis.js` exports unchanged for `slopcheck-action` CI compatibility.

4. **Upgrade Browser Sampling & Build Pipeline:**
   - Update `public/github.js`: raise sample budget from `40 files / 600 KB` to **120 files / 1.5 MB** (`BATCH_SIZE = 6`), using prioritised file selection (`pickFiles` + UI/copy/route/manifest files) so all 4 assessment areas get representative coverage at A$0 server cost.
   - Update `scripts/build.mjs`: use already-installed `esbuild` (`0.28.2`, devDependency / workspace binary) to bundle `src/engine/browser-assessment.js` into `public/assessment-engine.js` (`--bundle --format=esm --minify`, zero external CDN scripts, zero new paid packages).

---

## 5. Results Experience, Shareability, Privacy Controls & Advertising Placement

### 5.1 Results Page Hierarchy & Shareability
- **Header Verdict Strip:** Repository name + link (`owner/repo`), sample coverage pill (`Sampled X of Y files · N KB`), and 4 Area Verdict cards (`Engineering quality`, `Interface design`, `Copywriting`, `Product simplicity and journeys`) displaying identical v4.0.0 statuses (`Fix now`, `Investigate`, `Simplify`, `Working well`, `Partial coverage`, `Not applicable`).
- **What is Working Well / Leave Alone:** Surfaced visibly alongside findings so owners and agents know what *not* to break.
- **Filterable Four-Area Findings List (100% Unblurred):** Filter tabs (`All`, `Engineering`, `Design`, `Copy`, `Product`), each card showing severity/classification badge, plain-English **Why it matters**, **What was checked & scope limit**, clickable **GitHub file/line evidence**, **What to change**, and a one-click **Copy agent prompt** button for Cursor/Claude Code/Lovable/Bolt.
- **Honest A$79 Upgrade Panel (Contextualised):** Shows exact unread file count (`Y - X files not read in browser sample`) and container tools not yet run (`Gitleaks`, `OSV-Scanner CVE check`, `Opengrep`, `TypeScript AST`, `dependency-cruiser`, `Impeccable CLI`, `Vale`, multi-page PDF + full Wave 1–3 Markdown backlog).
- **Sharing & Local Privacy Controls:**
  - Instant shareable URL (`/?repo=owner/repo`) + Copy Link button + Copy Markdown Summary button + Print / Save PDF (`@media print` hides nav, scan form extras, and ad slots).
  - **Zero server persistence** for free GitHub scans; optional **browser-only "Save recent scans locally"** toggle (off by default or explicit opt-in with one-click "Clear local history" using `localStorage`, strictly never cookies or external storage).
  - Explicit notice near input: *Public GitHub repositories only. Code is fetched directly from GitHub into your browser and never sent to SlopCheck servers.*

### 5.2 Advertising Governance (Independence, Privacy, Accessibility, Usability)
1. **Placement & Separation:** Maximum **one** `<aside class="sponsor-slot" aria-label="Sponsor">` block per scan results page (positioned cleanly between the "Working well / Findings" transition or adjacent to share controls — **never** inside findings cards, **never** sticky/floating, **never** modal/interstitial, **never** mimicking an assessment finding or verdict).
2. **Pages Excluded:** Hidden completely on `/terms/`, `/thanks/`, `/report/` checkout confirmation surfaces, and `@media print`.
3. **Editorial & Scoring Independence:** Ad rendering is strictly isolated in the presentation layer with zero read/write access to assessment outputs, verdicts, severity counts, or repo URLs. Sponsor slots never trigger from scanned repository contents or keywords.
4. **Zero-Cookie & Privacy Hardening:**
   - Modes controlled by build/worker config (`SPONSOR_MODE = "off" | "direct" | "ethicalads"`).
   - Default launch configuration: `direct` (static self-hosted developer partner/house card, zero third-party network calls) or `off`.
   - When `ethicalads` is enabled later (after >= ~50k monthly pageview eligibility approval): load EthicalAds **only** in contextual, cookie-free mode (`data-ea-publisher`), and **do not load any third-party script** if `navigator.doNotTrack === "1"` or `navigator.globalPrivacyControl === true`.
   - Maintain explicit `Content-Security-Policy` in `public/_headers` (only adding EthicalAds media/host if/when activated, never generic ad exchanges or third-party cookie domains).
   - Update `/terms/` (`src/site/pages/terms.js`) privacy section alongside `AXI-102` so privacy disclosures accurately describe free-tier browser execution, Umami privacy-safe analytics, and cookie-free contextual sponsorship before activation.
5. **Accessibility & Layout Stability:** Clear `Sponsor` badge text (non-deceptive label), WCAG AA contrast, keyboard-focusable link with `rel="sponsored noopener noreferrer"`, reserved `min-height` container so zero Cumulative Layout Shift (`CLS`) occurs.

---

## 6. Paperclip & Team Delegation Map (Zero Duplication)

Existing Paperclip issues reviewed on 2026-12-06:

| Existing Issue | Current State | How This Spec Aligns Without Duplication |
|---|---|---|
| **`AXI-101`** (Engineering — *In Progress*) | Embed Umami tracker + funnel events, exclude automated traffic, verify live site | **Extend / Align:** Track unified free-scanner events (`scan_started`, `scan_completed`, `finding_prompt_copied`, `share_copied`, `upgrade_clicked`, `sponsor_clicked`) with zero PII and zero raw repo names/URLs in event payloads. |
| **`AXI-102`** (Engineering — *Blocked*) | Cloudflare RUM / privacy notice mismatch | **Coordinate:** Resolve alongside `/terms/` privacy disclosure updates so analytics + contextual zero-cookie sponsor disclosure match shipped headers/scripts 100%. |
| **`AXI-116`** (Engineering — *To do*) | Install pinned `impeccable` + assess a public live URL end-to-end with existing scanner stack | **Update acceptance criteria:** Live-URL scans must emit the exact same v4.0.0 4-area schema (`Fix now`, `Investigate`, `Simplify`, `Partial coverage`, `Not applicable`) with strict SSRF block, per-IP rate limits, and isolated quota so paid A$79 Docker jobs are never impacted. |
| **`AXI-117`** (Stallard — *Blocked by AXI-116*) | Product-led acquisition: make free URL scan the front door & measure it (A$0 spend, no public naming/shaming) | **Unblock & Evolve:** Pivot acquisition & monetisation prep (direct zero-cookie developer sponsorship bridge -> EthicalAds readiness, referral copy/share loop, search/AI citation funnel) onto the unified GitHub browser scanner (Issues A & B) immediately rather than staying blocked on `AXI-116`; layer live-URL mode into the same front door once `AXI-116` ships. |
| **`AXI-124`** (Stallard — *In review*) | Violet: narrow low-cost triage report for two Lovable projects | **Do not modify.** Separate commercial review task. |

### New Non-Overlapping Engineering Issues to Create
1. **New Issue A — Unify Free Browser Assessment Engine on v4.0.0 (`src/engine/*`):**
   - Split pure-JS copywriting core (`copywriting-core.js`), make `typescript` AST optional in `secret-adjudicator.js`, create `src/engine/browser-assessment.js`, bundle via `esbuild` in `scripts/build.mjs`, raise `public/github.js` limit to `120 files / 1.5 MB`, preserve `src/analysis.js` for `slopcheck-action`, add browser + parity unit tests.
2. **New Issue B — Unified Free Scanner Results UI, Shareability, Privacy Controls & Sponsor Slot (depends on Issue A):**
   - Implement the 4-area verdict scorecard, 100% unblurred findings with plain-English remediation & copyable agent prompts, Working Well / Leave Alone section, shareable link + Markdown summary + clean print view, opt-in local history with clear control, contextual A$79 comparison, and single zero-cookie `<aside class="sponsor-slot">` (`off` / `direct` / `ethicalads`, DNT/GPC respected, print-hidden, CSP + `/terms/` updated alongside `AXI-102`).
