# Architecture (v2)

## Constraints

- Static hosting on a Cloudflare Worker with static assets, custom domain
  `slopcheck.axionventures.com.au`, HTTPS enforced.
- No backend, no account, no data retention. All scanning happens in the
  browser against GitHub's public API.
- The analysis logic must be plain JavaScript that runs unchanged in a browser
  and under `node --test`. No framework, no build step, no dependencies.

## Layout

```
public/            deployed output
  index.html
  styles.css
  app.js           UI only: input, fetch, render
src/analysis.js    pure analysis: parseRepo, pickFiles, analyse, gradeFor
test/analysis.test.js
```

`src/analysis.js` is an ES module with no DOM or network access. `public/app.js`
imports it as `../src/analysis.js`; the Worker assets config serves the repo
root so that relative path resolves. Everything else in `app.js` is DOM and
`fetch`.

## Data flow

1. `parseRepo(input) -> { owner, repo } | null`
2. `GET /repos/{owner}/{repo}` -> metadata and default branch
3. `GET /repos/{owner}/{repo}/git/trees/{branch}?recursive=1` -> tree
4. `pickFiles(treePaths) -> chosen[]` (deterministic, at most 40)
5. Fetch chosen files from `raw.githubusercontent.com` (cap 80 KB each,
   600 KB total)
6. `analyse({ meta, paths, files }) -> { findings, score, grade, coverage }`
7. Render findings, score, share link.

## Finding contract

Every finding is an object:

```js
{
  id: "no-tests",              // stable slug
  severity: "high" | "medium" | "low",
  points: 0..30,               // weight in the ordering score
  title: "No test files in the repository",
  checked: "Looked for test files in the file tree and a real test script in package.json.",
  why: "Without tests, every change is verified by clicking. Regressions reach customers and each fix risks another.",
  confidence: "high",          // high | medium | low
  limitation: "Presence only. A test file is not proof the tests assert anything.",
  evidence: ["path/to/file"]
}
```

A finding that cannot fill all five prose fields is not shipped. `confidence`
describes the reliability of the observation, not the severity of the risk.

## Scoring

`score = min(100, sum(points))`. Displayed as a risk signal, never as a
probability. Grade bands are ordinal. The finding list is the product; the
score exists so a result can be compared over time.

## Checks kept and removed

Kept, because each is a direct observation with a stated consequence:

| id | observation |
|---|---|
| no-tests | no test files and no real test script |
| thin-tests | fewer than 3 test files against >15 source files |
| type-escapes | `@ts-ignore` / `@ts-expect-error` / `as any` count |
| strict-off | `tsconfig.compilerOptions.strict` absent or false |
| committed-env | a real `.env*` file in the tree |
| secret-pattern | key-shaped string in a sampled non-doc file |
| committed-build | `node_modules/`, `dist/`, `build/`, `.next/` etc. in the tree |
| no-lockfile | package.json present, no lockfile |
| mixed-lockfiles | more than one package manager lockfile |
| unsafe-html | `dangerouslySetInnerHTML`, `.innerHTML =`, `eval(`, `new Function(` |
| huge-file | a sampled source file over 900 lines |

Removed from v1 as indefensible or noise: placeholder-string counting (matched
identifiers, not user-facing copy), TODO density (no relationship to risk
established), console.log count (harmless and noisy), README length (not a
code risk), "no continuous integration" (absence is weak evidence without
knowing the team's workflow). Also removed: the empty `middleware.ts` block
that produced no finding.

## Tests

`node --test` covers `parseRepo`, `pickFiles` determinism and caps, every
finding's trigger and non-trigger, score capping, grade bands, and the
coverage/boundary fields. Fixture repositories are plain objects; no network.
