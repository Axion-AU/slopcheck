# Ship Readiness

A free, browser-only structural risk scan for fast-built (usually AI-assisted)
web applications. Point it at a public GitHub repository; it reports the
patterns that make a codebase expensive to own, with the files that prove each
finding, and states what each check can and cannot establish.

Live: https://shipreadiness.axionventures.com.au/

## Two repositories

Most fast-built apps are split in two: a front end and a back end, or an app and its API. The
scan takes an optional second repository and reads both as one codebase, the second namespace
under its own name, so two `package.json` files or two `.env` files cannot collapse into one
entry. The 40-file sample is split between them rather than taken from the first.

## What it checks

Eleven checks, each tied to a direct observation:

- no test files, or a token number of tests against a large source tree
- `@ts-ignore`, `@ts-expect-error` and `as any` counts, and strict mode off
- a committed `.env` file, or a key-shaped string in a sampled source file
- `node_modules/`, `dist/`, `build/`, `.next/` and similar directories in the tree
- a `package.json` with no lockfile, or more than one lockfile
- `dangerouslySetInnerHTML`, direct `innerHTML` assignment, `eval`, `new Function`
- a sampled source file over 900 lines

Placeholder-string counts, TODO density, `console.log` counts and README length
were removed in v2: they could not be tied to a stated cost, so they diluted the
defensible findings.

## What it is not

A heuristic scan, not a security audit or a code review. It reads at most 40
files and cannot see what it did not sample. Every finding carries its own
confidence and limitation, and the page says so.

## The paid report (A$79)

The free scan is the shop window. The paid product is a written PDF: the same
analysis over the whole tree instead of a 40-file sample, a dependency and
licence inventory, findings ordered into a remediation plan with effort ranges,
and a one-page summary a buyer can forward.

It is bought through a Stripe Payment Link and delivered without a person in
the loop: webhook, full-tree analysis, PDF rendered inside the Worker, Resend
email with the PDF attached. The code is in `src/worker.js`,
`src/fulfilment.js` and `src/report/`. Bindings, local runs, the deploy command
and the three items still needing founder approval are in
[`docs/fulfilment.md`](docs/fulfilment.md).

It is not switched on: the Stripe account, consumer terms and verified sending
domain do not exist yet.

## Architecture

No backend, no account, nothing uploaded. The page reads the file tree and up to
40 source and configuration files through GitHub's public API and
`raw.githubusercontent.com`. Analysis is a pure ES module, shared by the page and
the test suite.

```
public/            deployed output (Cloudflare Worker static assets)
  index.html
  styles.css
  app.js           UI: input, fetch, render
  analysis.js      build copy of src/analysis.js
src/analysis.js    pure analysis, no DOM or network
src/worker.js      Worker entry: webhook, download route, static fallback
src/fulfilment.js  one checkout session -> one emailed PDF
src/pdf/pdf.js     dependency-free PDF writer (base-14 fonts)
src/report/        report model, inventory, plan, layout, signed links
src/repo/tar.js    tarball download and extraction
src/webhook/       Stripe signature verification
test/              analysis, signature, webhook, report and PDF tests
docs/              user journey, architecture, design review, commercial model,
                   acquisition plan, independent review
scripts/build.mjs  copies src/analysis.js into public/
```

## Develop

Requires Node 20 or later.

```
npm install
npm test          # 79 tests: analysis, signatures, webhook, report, PDF
npm run build     # copy src/analysis.js into public/
npm run dev       # static server on http://localhost:8788
npm run preview   # render the paid report for the fixture repo to .tmp/report.pdf
```

Deploy (Cloudflare Worker with static assets, custom domain
`shipreadiness.axionventures.com.au`). Once `src/worker.js` is the entry point this
also deploys the paid-report routes, so read `docs/fulfilment.md` first:

```
npx wrangler deploy
```

or, with the `cf` CLI authenticated by OAuth:

```
cf deploy public
```

## Limits worth knowing

Anonymous GitHub API use allows 60 requests an hour per IP address; one scan
uses two. The sample is capped at 40 files, 80 KB per file and 600 KB in total.
A clean score means the checks found nothing, not that the code is good.

Maintained by Axion Ventures, Melbourne. ABN 31 279 957 127.
