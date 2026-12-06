# Independent review: Ship Readiness v2

**Reviewer scope:** read `docs/architecture.md`, `docs/user-journey.md`,
`src/analysis.js`, `test/analysis.test.js`, `public/app.js`, `public/index.html`,
`public/styles.css`. Ran `node --test`. Behavioural claims below were checked by
executing the module directly, not by reading alone.

**Product bar applied:** the result is forwarded by an agency principal to a
non-technical client as evidence. Every finding must be true of the repository
shown, and the score/label must not contradict the severity of what was found.

---

## Verdict: **Ship with fixes**

The core is technically sound. Analysis is a pure, dependency-free module that
is genuinely shared by the tests and the page, the finding contract is honoured,
XSS handling in the renderer is correct, and the test suite passes. This is not
a "not ready" product.

It cannot ship as *defensible* until the false positives in defects 1–4 and the
severity/scoring contradiction in defect 5 are fixed. Two of these produce a
factually false headline finding ("No test files in the repository") on a
mainstream Python layout, and one renders a green "ok" gauge over a committed
live-format API key. Those are exactly the claims a buyer would be challenged on.

**Test result:** `node --test` → **22 tests, 22 pass, 0 fail** (suite 87 ms).
The suite is green; the defects below survive it because it does not exercise
the failing inputs (see Test quality).

---

## Defects

Ordered by how much damage the false claim does if forwarded to a client.

### 1. `no-tests` raises a false positive on the standard Python pytest layout — HIGH
`src/analysis.js:54` (`TEST_PATH`), used at `:295`, `:314`, `:266`.

`testFiles` is derived only from `allPaths.filter(TEST_PATH)`. `TEST_PATH`
recognises `tests/`, `__tests__/`, `spec/`, `.test.`/`.spec.` suffixes, and
`*_test.py`, `*_test.go`, `*_test.rb`, `*_test.rs`. It does **not** recognise
pytest's default `test_*.py` convention. Verified:

- `["app/main.py", "test_app.py"]` → `no-tests` fires, `coverage.testFiles = 0`,
  `coverage.sourceFiles = 2` (the test file is also miscounted as source).
- `["app/main.py", "app/test_views.py"]` → `no-tests` fires.
- `["app/main.py", "tests/test_app.py"]` → correctly does not fire.

So a well-tested Python repository that keeps tests beside the code, or uses the
default `test_*.py` naming anywhere except a `tests/` directory, is reported as
having no tests at high severity/confidence. This is the most damaging possible
false positive for a tool whose pitch is "name the files, be checkable."

**Fix direction:** add `(^|/)test_[^/]+\.py$` (and `test_.*` generally) to
`TEST_PATH`, and exclude pytest-style test files from `sourceCount` too.
Add the regression test (see Test quality).

### 2. `thin-tests` and `coverage.sourceFiles` count vendored/dependency files — HIGH
`src/analysis.js:263-264`, consumed at `:314`, `:322`, `:561`.

`sourceCount = allPaths.filter(isSource && !TEST_PATH).length` runs over the
**whole tree**, with no `node_modules`/`vendor`/`dist` exclusion (the exclusion
exists only in `pickFiles`, `:147-148`, which is a different function). Any repo
with committed dependencies inflates the denominator arbitrarily:
verified a tree of 1 real `.ts` file + 30 `node_modules/**/index.js` reports
`coverage.sourceFiles = 31`, and `thin-tests` fires on a repo that has two real
test files. The same inflation corrupts `coverage.sourceFiles` even when it does
not cross the `>15` threshold.

**Fix direction:** exclude `BUILD_DIRS` segments before counting source, or count
only files that `pickFiles` would sample.

### 3. `mixed-lockfiles` fires when one manager has two lockfile formats — MEDIUM
`src/analysis.js:486-487`.

`lockfileKinds = uniq(basenames)`. `bun.lockb` and `bun.lock` are both Bun's
lockfile (the newer text form), and `LOCKFILES` (`:40-51`) contains both. A repo
mid-migration, or simply carrying both Bun files, is reported as "the team is
not agreed on the toolchain." Verified: `["package.json","bun.lockb","bun.lock"]`
→ `mixed-lockfiles` fires.

**Fix direction:** group lockfiles by *manager*, not by filename (`bun.lockb`
and `bun.lock` = one manager; `npm-shrinkwrap.json` and `package-lock.json` =
npm).

### 4. `committed-build` treats Go `vendor/` as committed build output — MEDIUM
`src/analysis.js:38` (`BUILD_DIRS`), `:443-448`.

`vendor` is in `BUILD_DIRS`, and any path segment match fires the check. For Go,
`vendor/` produced by `go mod vendor` is the *recommended, reproducible* way to
pin dependencies — not build output that "drifts from source." Verified:
`["go.mod","vendor/github.com/x/y.go"]` → `committed-build` fires with the
"generated files and installed packages belong in .gitignore" justification.
The limitation at `:460` only says a source folder named `build` is possible; it
does not disclose that `vendor/` is legitimate for non-JS ecosystems.

**Fix direction:** do not treat `vendor/` as build output when a `go.mod` (or
`composer.json`, where `vendor/` is also normal) is present, or drop `vendor`
from the list on the same logic used to drop the v1 checks.

### 5. A committed key-shaped secret scores 26 and renders a green "ok" gauge — HIGH (defensibility)
`src/analysis.js:426-439` (`points: 26`), `:209-230` (`gradeFor`), plus
`public/app.js` `renderGauge()` (maps `tone` → `data-band`).

`gradeFor` uses only the numeric score. A repository whose **only** finding is
`secret-pattern` (high severity) scores 26, lands in `score < 30` → label
"Ship with fixes", **tone `"ok"`**, which `renderGauge` maps to the green
`data-band="low"` fill. Verified with a tests-present, lockfile-present repo:
`score 26, grade "Ship with fixes", tone "ok", findings ["secret-pattern"]`.
`committed-env` alone (18) has the same effect. The page then presents a green
ring above a row of high-severity "credential in the repo, rotate it now"
findings. That contradiction is the single fastest way to lose the trust of the
engineer receiving the forwarded report.

**Fix direction:** gate the gauge tone and the grade label on the worst finding
severity as well as the score (e.g. any `high` finding floors the tone at
`medium`), or raise the weight of the two credential checks above the 30 band.

### 6. `type-escapes` counts `as any` in comments and string literals — MEDIUM
`src/analysis.js:331-333`.

`/\bas\s+any\b/g` is applied to raw source text with no comment/string stripping.
Verified: the file content `// treat it as any value\nconst s = "as any";` yields
`why: "0 suppression markers and 2 \`as any\` casts"`. Because the finding is
`confidence: "high"`, a reviewer who checks the cited file and finds only prose
is handed a concrete counter-example. `@ts-ignore` has the same issue.

**Fix direction:** strip `//`, `/* */` comments (and ideally string literals)
before matching, or downgrade confidence and state that comments/strings are not
excluded. For a "compiler was silenced" claim, do not count occurrences in a
`.js` file as TypeScript suppression at all.

### 7. `no-tests` reports `confidence: "high"` on a truncated tree — MEDIUM
`src/analysis.js:306`, `:557-563`.

`testFiles` comes from the tree listing, which GitHub truncates (`tree.truncated`)
on large repos. The page stores `coverage.truncated` and even prints "The file
tree was truncated by GitHub" (`public/app.js` `coverageText()`), but `analyse` never uses it
to soften any finding. Verified: `analyse({meta:{truncated:true}, paths:["package.json","src/a.ts"], ...})`
returns `no-tests` at `confidence: "high"`. "No test files in the repository" is
not established when the listing is partial.

**Fix direction:** when `meta.truncated`, drop `no-tests`/`thin-tests` confidence
to `low` and name truncation in `limitation`; or suppress the absence check.

### 8. `no-tests` limitation misstates its own scope — LOW (prose accuracy)
`src/analysis.js:307-308`.

Limitation says tests "may live outside the sampled tree." But `testFiles` is
built from `allPaths` (the full tree, `:255`, `:266`), not the 40-file sample.
The limitation describes a different check than the one implemented. On
untruncated trees the only real blind spot is naming convention (defect 1), not
sampling.

### 9. `committed-env` fires on fixture `.env` files — LOW
`src/analysis.js:379-383`.

Only `.example/.sample/.template/.dist` suffixes are excluded; nothing excludes
test fixtures or vendored trees. Verified: `["test/fixtures/.env"]` → high-severity
`committed-env`. Common in integration-test suites; produces a scary finding for
a harmless fixture.

### 10. `huge-file` threshold is newline-dependent (off-by-one) — LOW
`src/analysis.js:530`.

`text.split("\n").length > 900`. A 900-line file **with** a trailing newline
splits to 901 and fires; the same 900 lines **without** a trailing newline does
not. Verified both ways. The title says "over 900 lines"; the check fires on
exactly 900 depending on the final byte. Use `text.split("\n").length - (endsWithNewline?1:0)`.

### 11. No fetch timeout / abort in the client — MEDIUM (robustness)
`public/app.js` `getJson()` and `fetchRawFile()`.

Neither request uses `AbortController` or a timeout. A stalled connection leaves
the button disabled on "Scanning…" and `aria-busy="true"` indefinitely with no
way to recover except reload. The concurrency guard (`if (scanning) return` in
`runScan`) then blocks any retry for the life of the page. The `scanToken`
machinery is effectively dead code because `scanning` already prevents re-entry.

### 12. Shared deep link is not pinned to the scanned commit — MEDIUM (product/defensibility)
`public/app.js` `shareUrlFor()` and the `?repo=` load block at the end of the file.

The share URL is `?repo=owner/name`; opening it re-runs the scan against the
current default branch. Findings are computed from live files, so a link
forwarded to a client can later show a different score for the same repo. The
UI calls it "Link to this scan," but it is a link to *a* scan, not *this* one.
For a report used to justify a quote, the result should be pinned to the commit
SHA the scan read (include `meta.default_branch` + head SHA in the link and pass
it to `getTree`).

### 13. Default-branch names containing `/` are mis-encoded in the tree call — LOW
`public/app.js` `getTree()`.

`encodeURIComponent(branch)` turns `feature/x` into `feature%2Fx`; the Git trees
endpoint expects the ref as a path segment and commonly 404s on encoded slashes.
Rare for default branches but real. Pass the SHA instead of the branch name.

### 14. Marketing copy claims a "lint" check that does not exist — LOW
`public/index.html:128-130`.

Heading "Type and lint escapes" and body "…plus a `tsconfig` with strict mode
off" — but no `eslint-disable` / `any`-lint rule is detected anywhere in
`analysis.js`. Either drop "lint" or implement it. (The architecture doc's table
is accurate; the page overclaims.)

### 15. `parseRepo` accepts owner/repo forms GitHub forbids — LOW
`src/analysis.js:79`.

`/^[A-Za-z0-9_.-]+$/` permits a leading `-` or `.` in `owner`/`repo`. Harmless
downstream (GitHub returns 404) but the validator's contract ("valid repo") is
looser than reality. Not worth fixing unless the parser is reused.

---

## What is genuinely good

- **XSS handling is correct.** `public/app.js` never assigns `innerHTML` /
  `insertAdjacentHTML` / `outerHTML`; every dynamic value goes through
  `textContent` (the `el()` helper, `findingRow`, `renderResult`, `summary`). Evidence paths are inserted
  as text nodes and the `href` is rebuilt from `encodeURIComponent` segments
  (`pathUrl()`), so a hostile path or repo name cannot become markup or
  a `javascript:` URL. The `rel="noopener noreferrer"` on all external links
  (`evidenceNode`, `index.html:74`) is present. This is the part most likely to be wrong
  in a tool like this, and it is right.
- **The analysis module is genuinely pure and shared.** `src/analysis.js` and
  `public/analysis.js` are byte-identical (verified by `diff`), the build script
  copies one to the other, and the tests import the same file the page imports.
  No framework, no dependency, no DOM/network leakage.
- **Honest framing throughout.** The score is repeatedly described as an
  ordering device, not a probability (`index.html:84-87`, `:166-167`); clean
  results say "not a clean bill of health" (`renderFindings` clean branch); every finding
  carries `checked`, `why`, `confidence`, `limitation`. The v1 noise checks are
  removed and the removal is documented (`architecture.md:84-89`).
- **Deterministic sampling.** `pickFiles` sorts and round-robins across
  top-level roots (`:144-175`), so the same tree yields the same sample; the cap
  and dedupe are real and tested.
- **Error taxonomy in the client is above average.** 404 / 409 / 451 / rate-limit
  / network failure produce distinct, plain-English messages (`errorFromResponse`,
  `getJson`), and the rate-limit text explains the 60/hour anonymous cap.
- **Accessibility basics are done:** skip link, `aria-live` progress and error
  regions, `aria-invalid`, focus moved to the result heading, sr-only score text
  that mirrors the visual gauge.

---

## Test quality

**Assessment: good on behaviour, but gamed by the fixtures.** The suite tests
through the public API (`parseRepo`, `pickFiles`, `analyse`, `gradeFor`), not
private helpers, and every finding has a positive and (mostly) a negative case.
The contract/aggregation tests (`:246-314`) are the right shape. It is not a
change-detector suite.

It is, however, a suite that would pass the buggy code above. Every fixture uses
paths and file bodies that avoid the failing shapes: no committed `node_modules`
in a `thin-tests` case, no pytest `test_*.py`, no `as any` in a comment, no
`bun.lockb`+`bun.lock`, no truncated tree, no fixture `.env`. The `"as any"`
test (`:106-117`) is a happy path that would keep passing with defect 6 intact.

### Two missing cases (each would have caught a defect above)

1. **Full-tree vs sample accounting.** A test that a tree containing
   `node_modules/**/index.js` (or `vendor/`) does not inflate
   `coverage.sourceFiles`, and does not make `thin-tests` fire on a repo with
   real tests. Catches defects 2 and 4.
2. **Python test conventions.** `analyse({paths:["app/main.py","test_app.py"]})`
   must not return `no-tests`, and `coverage.testFiles` must be 1. Catches
   defect 1 — the most damaging false positive.

(Also worth adding: `secret-pattern` skipping a `.md` file, `mixed-lockfiles`
with `bun.lockb`+`bun.lock`, and a `meta.truncated` case asserting reduced
`no-tests` confidence.)

---

## False negatives worth naming (not defects, but disclose them)

- `unsafe-html` matches `eval`, `new Function`, `.innerHTML =`,
  `dangerouslySetInnerHTML`, but not `outerHTML`, `insertAdjacentHTML`,
  `document.write`, or `setTimeout("…string…")`.
- `secret-pattern` misses bare AWS secret access keys (only the `AKIA…` id is
  matched), JWTs, and high-entropy tokens without a known prefix.
- `pickFiles` never samples `.env` contents, so a secret *inside* a `.env` that
  somehow evaded the presence check is unread (presence is caught, content is
  not).
- Files over 80 KB are dropped before sampling, so a >80 KB file cannot trigger
  `huge-file` — the check's blind spot is the largest files.

---

## Resolution (implementer, after review)

All fifteen defects were fixed before the v2 deployment:

- pytest `test_*.py` and `*_test.go` naming recognised; vendored source excluded from counts.
- lockfiles grouped by package manager; `vendor/` removed from build-output checks.
- `as any` counted only in TypeScript, after comment and string stripping.
- truncated trees lower the absence-of-tests confidence and change the title.
- any high-severity finding floors the gauge tone at medium.
- fixture `.env` files ignored; line counting fixed; parser stricter.
- client fetches abort after 20 seconds; branch refs encode per segment.
- CSP, HSTS and frame-ancestors added; `_headers` verified live.

Test suite: 32 tests, 32 pass.

Delegation note: the OpenCode CLI was installed, but no model provider credential was
available in this sandbox (`OPENROUTER_API_KEY` is a proxy token that the proxy
rejects for OpenCode). The design, analysis, UI and review work therefore ran as
independent Hermes subagents, with the reviewer separate from the implementers.
