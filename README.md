# Slopcheck

A browser-only structural risk scan for fast-built (usually AI-assisted)
web applications. Point it at a public GitHub repository or drop a local ZIP;
it reports the patterns that make a codebase expensive to own, with the files
that prove each finding, and states what each check can and cannot establish.

Live: https://slopcheck.axionventures.com.au/

## What it checks

SlopCheck Free uses one four-area model in the browser: engineering quality,
interface design, copywriting, and product simplicity. It reads up to 250
prioritised GitHub files (3 MB) or 500 local ZIP text files (6 MB). Private ZIP
source never leaves the device. SlopCheck (A$79) runs the same model over a
whole tree — one repository (1,500 files) or a connected multi-repository
system (up to 10 repositories / 2,500 files from GitHub URLs and private ZIPs)
— inside hardened containers, with a TypeScript Compiler AST layer, native
scanners, calibrated benchmarks, and inference-free relationship detection.

The free and paid paths share one ingestion and evidence model. Multi-repository
system analysis is a paid capability: the free browser scanner assesses one
repository (monorepos are supported as one), and a multi-repository ZIP prompts
the user to select one repository before it will scan.

## What it is not

A heuristic static scan, not a security audit, penetration test or a code review
by a person. It does not boot the application, test authentication or
authorisation, probe for vulnerabilities, check licensing or read git history.
Every finding carries its own confidence and limitation, and a clean result is
not an assurance of safety or fitness for purpose.

## The paid report (A$79)

The paid product is a written PDF: the full-tree assessment, inventory,
findings ordered into a remediation plan with effort ranges, a Wave 1–3
Markdown ticket backlog, JSON evidence and architecture diagrams.

Stripe sends the payment receipt immediately. SlopCheck sends two transactional
messages only: the report delivery email and a failure/refund explanation.
Delivery is scheduled 30–90 minutes after payment and dispatched by a cron
trigger; a failed delivery is refunded automatically when a restricted Stripe
key is configured and is marked `refund_pending` for manual refund otherwise.
The code is in `src/worker.js`, `src/fulfilment.js`, `src/email/resend.js` and
`src/report/`. Bindings, local runs and the two-Worker deployment are in
[`docs/fulfilment.md`](docs/fulfilment.md).

The A$79 checkout is paused in the live page while Stripe account verification
completes. No live payment should be used to test fulfilment.

## Funnel analytics and the invoice rail

`public/analytics.js` and `public/instrument-scan.js` emit named, PII-free
events to Umami; the contract is in [`docs/funnel-events.md`](docs/funnel-events.md).
Both honour Do Not Track and are no-ops without the tracker. The "request an
invoice" form stores the request in the `LEADS` KV binding via `POST /api/lead`
and falls back to the visitor's mail client when the endpoint is unavailable.
No acknowledgement email is sent from that path.

## Architecture

No backend is required for the free scan: the page reads the repository tree
and prioritised files through GitHub's public API or parses a ZIP in browser
memory. Analysis is a pure ES module shared by the page and the test suite.

```
public/            deployed output (Cloudflare Worker static assets)
  index.html       generated from src/site/pages/home.js
  app.js           UI: source input, fetch, render, share
  analysis.js      build copy of src/analysis.js
  assessment-engine.js  bundled v4.1 browser assessment
  analytics.js, instrument-scan.js  funnel instrumentation
  findings/        evidence-backed editorial pages
src/analysis.js    pure legacy checks, no DOM or network
src/ingestion/     ZIP parsing and multi-source ingestion
src/engine/        four-area assessment, scanners, semantic AST layer
src/project/       relationships and multi-repository consolidation
src/worker.js      Worker entry: webhook, API, runner/ops routes, downloads, cron
src/fulfilment.js  checkout -> queued -> scheduled delivery -> email
src/email/resend.js  the two transactional messages
src/report/        report model, inventory, plan, layout, signed links
src/site/          single-source HTML templates for generated pages
test/              unit, integration, scanner, ingestion and webhook tests
docs/              architecture, editorial standards, fulfilment, runbooks
scripts/build.mjs  bundles the engine, regenerates pages and sitemap.xml
```

## Develop

Requires Node 20 or later.

```
npm install
npm run build     # bundle engine, regenerate static pages and sitemap.xml
npm test          # unit and integration suite
npm run dev       # static server on http://localhost:8788
npm run preview   # render the paid report for the fixture repo to .tmp/report.pdf
```

`npm test` imports the generated `public/analysis.js`, so run `npm run build`
first in a fresh checkout.

Deploy from a verified commit on `main` only. The public Worker uses
`wrangler.jsonc`; the isolated Stripe webhook Worker uses
`wrangler.hooks.jsonc` and is the only host that holds the webhook signing
secret. See [`docs/fulfilment.md`](docs/fulfilment.md) before deploying.

## Limits worth knowing

Anonymous GitHub API use allows 60 requests an hour per IP address; one scan
uses several. The free browser sample is capped by tier, and the paid caps are
listed above. A clean result means the checks that ran found nothing, not that
the code is good.

## Commercial support

SlopCheck free scans and the free GitHub Action remain available as above. Axion Ventures also offers [Tender Check](https://axionventures.com.au/tender-check) (A$490 ex GST) and an [Axion Assure](https://axionventures.com.au/assure) launch-readiness pass (A$990 ex GST) combining document and codebase checks.

Maintained by Axion Ventures, Melbourne. ABN 31 279 957 127.
