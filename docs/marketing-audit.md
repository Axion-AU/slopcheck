# Marketing, SEO, AI-SEO, and Pricing Audit

Applied across Slopcheck on 2026-12-05 using `.agents/product-marketing.md` and the marketing skills (`seo-audit`, `ai-seo`, `schema`, `pricing`, `offers`, `cro`, `free-tools`).

Historical record. The seven SEO intent pages and `/teardowns/` described below
were removed in `700aa55` under `docs/editorial-standards.md` and return HTTP 410
after reconciliation. Read this audit as the state at the date above, not as the
current site architecture.

## 1. Technical and On-Page SEO Audit (`seo-audit` + `schema`)

| Check | Before | After |
|---|---|---|
| Homepage canonical URL | Missing `<link rel="canonical">` and `og:url` | Added self-referencing canonical and `og:url` pointing to `https://slopcheck.axionventures.com.au/` |
| Title and meta description | 63-char title, 232-char description (truncated in SERPs) | 52-char title (`Slopcheck: free GitHub codebase risk scan and report`), 154-char description |
| Structured data (`schema`) | No JSON-LD on homepage | Added `@graph` with `Organization`, `WebSite`, `SoftwareApplication` (`0`, `79`, `490` AUD `Offer` items), and `FAQPage` matching visible content |
| Internal linking and orphan pages | 7 SEO intent pages (`/check/`, `/ai-code-review/`, `/technical-due-diligence/`, `/vibe-coding-risks/`, `/nextjs-code-review/`, `/lovable-app-review/`, `/bolt-app-review/`) had zero links from `/` | Added compact footer guide links on `/` so every intent page, `/sample-report/`, `/pricing.md`, `/teardowns/`, and `/terms/` is reachable in 1 click |
| Sitemap coverage | Missing `/sample-report/` and `/pricing.md` | Updated `public/sitemap.xml` with all public routes |

## 2. AI-SEO and Agent Readiness Audit (`ai-seo`)

| Surface | Change | Why it helps |
|---|---|---|
| `public/pricing.md` | Created plain-text Markdown pricing sheet | LLMs and buying agents comparing code-review tools get exact AUD prices, caps, refund policy, and checkout URL without scraping HTML |
| `public/llms.txt` | Updated paid status from "in preparation" to live, linked `/sample-report/` and `/pricing.md`, removed em-dashes | Prevents AI assistants from telling buyers the A$79 report is unavailable |
| Extractable FAQ (`#faq`) | Added 5 concise Q&A blocks (30 to 50 words each) backed by `FAQPage` JSON-LD | Answers common buyer questions cleanly for both search snippets and AI answer engines |
| `robots.txt` | Wildcard `User-agent: * Allow: /` | Allows both search discovery bots and user-triggered retrieval agents |

## 3. Pricing Page Teardown (`pricing/references/pricing-page-teardown.md`)

### Axis 1: Human Buyer Experience (6/6)
1. **Value-prop clarity:** Hero and `#report` explain immediately what Free vs A$79 vs A$490 deliver without hiding behind jargon.
2. **Plan differentiation:** Added a 6-row comparison table (`Free browser scan`, `Automated report and backlog`, `Human review`) plus explicit "Best for:" framing inside each card.
3. **Cognitive load:** Three clear choices (Free A$0, Automated A$79, Human A$490) with a tangible preview of `SLOP-05` and link to `/sample-report/`.
4. **Trust signals:** Explicit automatic refund + 14-day refund guarantee right under the primary CTA, live synthetic `/sample-report/`, and real `Axion-AU/zetto` teardown proof.
5. **Pricing psychology:** A$490 Human Review anchors the A$79 automated report as the high-leverage default while keeping Free genuinely useful.
6. **Transparency:** Prices include GST note, one-off payment stated plainly, and exact file/byte caps disclosed.

### Axis 2: AI-Agent Readiness (4/4)
1. **Machine-readable pricing:** All prices (`A$0`, `A$79`, `A$490`) appear in static HTML text and `public/pricing.md`.
2. **FAQ / objection coverage:** Extractable 5-item FAQ covers scope, security-audit boundary, private repos, refunds, and deliverable formats.
3. **Per-tier depth in text:** Every tier states concrete inclusions and caps in plain words, not checkmark icons alone.
4. **Structured data & extractability:** JSON-LD `SoftwareApplication` + `Offer` + `FAQPage` markup and `llms.txt` + `pricing.md` in place.

## 4. Offer and CRO Decisions (`offers` + `cro` + `free-tools`)

- **Value Equation (`offers`):**
  - *Dream outcome + Perceived likelihood:* Upgraded the A$79 deliverable from a basic 11-check PDF into a full engineering assessment (architecture seams, CI gates, multi-lockfile licences, and Wave 1 to 3 agent-ready ticket backlog) and exposed a live generated `/sample-report/`.
  - *Time delay + Effort:* Added 1-click `Try Axion-AU/zetto` in the hero so visitors test the scanner immediately, `Copy summary` for instant sharing, and `Copy repo URL` in the post-scan CTA before Stripe checkout.
- **Free tool integrity (`free-tools`):** All 11 browser checks, clickable GitHub evidence links, confidence/limitation fields, and share links stay 100% free and ungated.
- **Proportional claims:** Every page and email states plainly that Slopcheck is deterministic static analysis, not a security audit or guarantee of production readiness.
