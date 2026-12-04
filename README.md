# Slopcheck

A free, browser-only structural risk scan for fast-built (usually AI-assisted)
web applications. Point it at a public GitHub repository; it reports the
patterns that make a codebase expensive to own, with the files that prove each
finding, and states what each check can and cannot establish.

Live: https://slopcheck.axionventures.com.au/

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
test/analysis.test.js
docs/              user journey, architecture, design review, commercial model,
                   acquisition plan, independent review
scripts/build.mjs  copies src/analysis.js into public/
```

## Develop

Requires Node 20 or later.

```
npm install
npm test          # node --test, 22 tests over the analysis logic
npm run build     # copy src/analysis.js into public/
npm run dev       # static server on http://localhost:8788
```

Deploy (Cloudflare Worker with static assets, custom domain
`slopcheck.axionventures.com.au`):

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
