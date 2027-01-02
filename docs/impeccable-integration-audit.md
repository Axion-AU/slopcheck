# Impeccable integration audit (AX-223)

Date: 2026-12-27. Author: Builder.

## Published surfaces audited

- Binary: `/home/ethan/.impeccable/bin/0.1.46/impeccable`, `impeccable --version` → `0.1.46+engine`.
- Skill package: `/home/ethan/.openclaw/workspace/.agents/skills/impeccable`, `SKILL.md` front matter `version: 4.13.11`.
- Published catalogue: `impeccable detect --json --list-rules`.
- Design review documents read: `reference/craft-floor.md`, `reference/critique.md`, `reference/critique-rubric.md`, `reference/audit.md`, `reference/new-work.md`, `reference/new-work-comp.md`, `reference/visualize.md`, `agents/impeccable_finish_reviewer.toml`.
- Commercial SlopCheck: `runEngineAssessment` (`src/engine/scanners/runner-orchestrator.js`) and `runPublicSitePreview` (`src/engine/public-site.js`).

## 1. Impeccable source checks (static detector)

Command and version evidence:

```bash
~/.impeccable/bin/0.1.46/impeccable --version
# 0.1.46+engine

~/.impeccable/bin/0.1.46/impeccable detect --json --list-rules
# 62 rules: 31 slop (22 warning + 9 advisory), 31 quality (22 warning + 7 advisory + 2 error)
```

SlopCheck before this change ran:

```js
["detect", "--json", "--no-config", "--no-design-system", "--no-advisory", filesDir]
```

Gaps found by the audit:

1. `--no-advisory` dropped all 16 advisory rules (9 slop + 7 quality) from every source run. On AX-216 the dropped output was `shape-assembled-illustration` on Lincoln Property Group and `repeating-stripes-gradient` on Billy's Central.
2. Classification was based on a small hard-coded `AI_SLOP_RULES`/`QUALITY_RULES` subset instead of Impeccable's own `category`, `severity` and `advisory` fields in the JSON output.
3. Impeccable's static parser does not resolve CSS `font-size: clamp(...)`. All five AX-216 hero rules use `clamp()`, so `oversized-h1` (a non-advisory slop warning) was skipped in source mode.
4. Evidence did not preserve Impeccable's `category`, `advisory`, `selector`, or mode.

SlopCheck after this change:

- invokes `impeccable detect --json --no-config --no-design-system <staged files>` (no `--no-advisory`);
- normalises `font-size: clamp(...)` at the 1280x800 desktop viewport before staging (`resolveClampFontSizes`), without changing line numbers;
- classifies by the catalogue's own `category` (`quality` → inferred risk; `slop` → recommended simplification, including design-convention rules `hero-eyebrow-chip`, `kicker-above-heading`, `italic-serif-display`, `numbered-section-labels`, `oversized-h1`);
- records `category`, `advisory`, `severity`, `mode: "source"` on each evidence item.

## 2. Impeccable browser checks

Command form in Impeccable:

```bash
impeccable detect --json --no-config --no-design-system --viewport 1280x800 <url>
# also: 390x844, --cdp <port|url> for running apps
```

Before: SlopCheck's adapter only ever staged files and ran source mode. It never invoked Impeccable with a URL, viewport or `--cdp`, so all rendered checks (for example `line-length`, `straggler`, `body-text-viewport-edge`, rendered `oversized-h1`) were absent from SlopCheck.

After: `runImpeccableBrowserScanner` runs `impeccable detect --json --no-config --no-design-system --viewport <WxH> <file:// or https:// URL>` per target per viewport. `scripts/design-scan.mjs` runs 1280x800 and 390x844 by default (disable with `--no-browser`). Findings carry `mode: "browser"`, `viewport`, `selector` and stay under the `impeccable` tool/rule ids.

Browser children run with an isolated temporary `HOME` and `IMPECCABLE_HOME` (matching source mode), a 120s timeout and one retry on a failed run. Scratch directories for the browser child are created under the short system path `/tmp` (not the caller's `TMPDIR`), and the child receives short `TMPDIR`/`TMP`/`TEMP` paths. This fixes the reproduced Chrome launch failure when the caller's `TMPDIR` is long (for example a task workspace path): `/usr/bin/google-chrome`'s headless launch fails with `Error: Failed to launch the browser process!` once Chrome's Unix socket/profile path exceeds the Unix socket limit. Reproduced by setting `TMPDIR` to a 199-character path before this fix: both `impeccable detect <file>` and `design-scan` returned `failed`; with the short browser scratch paths `design-scan` returns `ok` on the compliant control and exit 1 with `impeccableStatus: "ok"` on 215 Queen's.

The browser child's `PATH` is also guaranteed to contain the standard system directories (`/usr/local/sbin`, `/usr/local/bin`, `/usr/sbin`, `/usr/bin`, `/sbin`, `/bin`): on this host `/usr/bin/google-chrome` is a bash wrapper that calls `readlink`, `dirname`, `mkdir`, `touch` and `cat`, so a clean daemon shell with a minimal `PATH` makes the static detector succeed while browser mode fails with `Failed to launch the browser process! ... command not found`. Reproduced with `env -i HOME=/home/ethan PATH=<node dir only> node scripts/design-scan.mjs ...`: before the PATH fix the browser scanner returned `failed`; after the fix it returns `ok`.

If a run still fails, the raw process stderr is preserved verbatim in `scannerRun.error` (up to 4,000 characters, newlines intact) and per-run details are in `scannerRun.failures` (path, viewport, exit code and raw error text).

## 2a. Fail-closed acceptance

`evaluateDesignAcceptance(findings, { scanners })` now also fails when any requested scanner reports `failed`, `unavailable`, `partial` or `skipped`; the verdict is `fail` even when `findings` is empty. The returned object carries `scannerFailureCount` and `scannerFailures`, and `design-scan.mjs` passes every requested scanner run into it.

Repro of the pre-fix fail-open bug (old commit `3ae687e`):

```text
$ CHROME_PATH=/nonexistent-chrome-for-ax223-test node scripts/design-scan.mjs \
    test/corpus/compliant-design/index.html --viewports 1280x800 --gate
exit=0
impeccableStatus failed
acceptance {"verdict":"pass","hardFailureCount":0,"reasons":{},"failedRules":[]}
```

After the fix, the same command:

```text
$ CHROME_PATH=/nonexistent-chrome-for-ax223-test node scripts/design-scan.mjs \
    test/corpus/compliant-design/index.html --viewports 1280x800 --gate
exit=1
impeccableStatus failed
acceptance.verdict fail
acceptance.scannerFailureCount 1
acceptance.scannerFailures[0] {"id":"impeccableBrowser","tool":"impeccable-browser","status":"failed","reason":"index.html@1280x800: Error: Browser was not found at the configured executablePath (/nonexistent-chrome-for-ax223-test) from CHROME_PATH"}
scanners.impeccableBrowser.error "index.html@1280x800: Error: Browser was not found at the configured executablePath (/nonexistent-chrome-for-ax223-test) from CHROME_PATH"
```

A regression test covers both the pure `evaluateDesignAcceptance` fail-closed cases (`failed`, `unavailable`, `partial`, `skipped`) and the CLI exit code / surfaced error.

Raw browser evidence on AX-216 (Impeccable 0.1.46, file:// URLs for the exact commit 62d4ef8 fixtures):

| Preview | 1280x800 warnings/advisories | 390x844 warnings/advisories |
| --- | --- | --- |
| 215-queens-restaurant-bar | `oversized-h1` (76px h1, 83 chars, 51vh), `line-length` (~154 chars on 2/2 lines), `straggler` (advisory) | `straggler` (advisory) |
| billys-central | `oversized-h1` (74px h1, 43 chars, 30vh), `line-length` (~143 chars), `straggler` ×2, `repeating-stripes-gradient` (advisory) | `straggler` ×6, `repeating-stripes-gradient` |
| cbdway-mover | `oversized-h1` (88px h1, 73 chars, 56vh), `line-length` (~165 chars), `straggler` ×2 | `straggler` ×3 |
| lincoln-property-group | `oversized-h1` (77px h1, 55 chars, 41vh), `line-length` (~152 chars), `straggler` ×2, `shape-assembled-illustration` (advisory) | `straggler` ×2, `shape-assembled-illustration` |
| melba-mortgage-broker | `oversized-h1` (88px h1, 50 chars, 46vh), `line-length` (~151 chars) | `straggler` |

The same 215 URL scan over the live `https://axion-sites-preview.pages.dev/previews/215-queens-restaurant-bar/` returned the same `oversized-h1` + `line-length` + `straggler` set, and the live HTML was byte-identical to commit 62d4ef8.

## 3. Impeccable design review checks

Published review surfaces in the skill package:

- Commands in `impeccable help`: `/critique`, `/audit`, `/polish`, `/layout`, `/typeset`, `/quieter`, `/clarify`, `/shape`, `/overdrive`, `/delight`, `/adapt`, `/harden`, `/onboard`, `/animate`, `/optimize`, `/document`, `/extract`, `/init`, `/live`, `/generate` (25 commands).
- `reference/craft-floor.md` (mandatory before any UI edit) contains bans, including:
  - "Kicker or eyebrow above a heading (ban: no brief earns it back; delete the label)."
  - "Section numbers (01 / 02 / 03) unless sequence carries needed information."
  - "Real illustration or none. No sketch-style SVG scenes, loose-sketch/doodle classes, or feTurbulence grain."
  - "Repeating-linear-gradient stripes ... need an actual canvas, map, blueprint, or measuring tool under them."
- `reference/critique.md` requires Assessment A (design review with `critique-rubric.md`: cognitive load, Nielsen heuristics, personas, design specificity) and Assessment B (detector + browser evidence, isolated from A).
- `agents/impeccable_finish_reviewer.toml` repeats the craft-floor ban list as a finish-review gate.

Before: SlopCheck's integration stopped at `impeccable detect`; no critique/audit checklist result or craft-floor gate existed in SlopCheck or the AX-216 delivery. The AX-216 commit had no `.impeccable/`, `PRODUCT.md`, `DESIGN.md`, critique, or pipeline records (see section 6).

After: Axion's design acceptance (`src/engine/design-acceptance.js`) layers the craft-floor hard bans over the detector output:

- Eyebrows/kickers above headings are hard failures: `ui-eyebrow-kicker` (SlopCheck existing rule, including structural short pre-heading labels), `hero-eyebrow-chip`, `kicker-above-heading`, `numbered-section-labels`.
- Tautological copy is a hard failure: `copy-redundant-heading`, `copy-repeated-messaging`.
- Every Impeccable slop finding (source or browser, advisory included) and every non-advisory Impeccable quality finding is a hard failure.
- Every non-observation SlopCheck finding is a hard failure (commercial parity).
- Advisory-only Impeccable quality findings (`straggler`, `unbalanced-heading`, etc.) are reported but do not fail acceptance.

## 4. Commercial SlopCheck assessment parity

Commercial full assessment = `runEngineAssessment` (`standard-79`): includes `runUiDesignScanner`, `runImpeccableScanner` and `runCopywritingStructuralAudit`, plus engineering scanners. Commercial public URL preview = `runPublicSitePreview`: runs `runUiDesignScanner` + `runCopywritingStructuralAudit` on fetched HTML/CSS.

AX-216 commercial assessment before this change (from the commit's recorded `docs/previews/slopcheck/full-assessment-backlog.md` and reproduced by `runEngineAssessment` on the fixtures) found tautological copy: 4 `copy-redundant-heading` locations and 1 `copy-repeated-messaging` group, plus ui-design 1 finding and Impeccable 0 findings. The internal design-scan did not run the copywriting scanner at all, so it had no parity on those findings.

After: `scripts/design-scan.mjs` runs `runUiDesignScanner`, `runCopywritingStructuralAudit`, `runImpeccableScanner` and `runImpeccableBrowserScanner`, matching the commercial design/copy scanner set (plus browser checks). A regression test (`test/ax216-design-false-negatives.test.js`) asserts the commercial design/copy rule-id set equals the internal source rule-id set on the five AX-216 fixtures.

## 5. Complete published rule catalogue (62 rules from Impeccable 0.1.46)

| Rule id | Category | Severity | Advisory | Scopes |
| --- | --- | --- | --- | --- |
| `side-tab` | slop | warning | no | all |
| `border-accent-on-rounded` | slop | warning | no | all |
| `overused-font` | slop | warning | no | type |
| `flat-type-hierarchy` | slop | warning | no | type |
| `gradient-text` | slop | warning | no | all |
| `ai-color-palette` | slop | warning | no | all |
| `cream-palette` | slop | warning | no | all |
| `nested-cards` | slop | warning | no | layout |
| `monotonous-spacing` | slop | warning | no | layout |
| `bounce-easing` | slop | advisory | yes | all |
| `pulsing-dot` | slop | warning | no | all |
| `blinking-cursor` | slop | advisory | yes | all |
| `shape-assembled-illustration` | slop | advisory | yes | all |
| `organic-clip-path` | quality | warning | no | all |
| `buried-raster` | quality | warning | no | all |
| `hard-offset-shadow` | quality | advisory | yes | all |
| `dark-glow` | slop | warning | no | all |
| `radial-halo` | slop | warning | no | all |
| `radial-spotlight-glow` | slop | warning | no | all |
| `marquee` | slop | warning | no | all |
| `icon-tile-stack` | slop | warning | no | layout |
| `italic-serif-display` | slop | warning | no | type |
| `hero-eyebrow-chip` | slop | warning | no | type |
| `kicker-above-heading` | slop | warning | no | type |
| `numbered-section-labels` | slop | advisory | yes | type |
| `em-dash-overuse` | slop | advisory | yes | all |
| `marketing-buzzword` | slop | warning | no | all |
| `aphoristic-cadence` | slop | warning | no | all |
| `oversized-h1` | slop | warning | no | type |
| `extreme-negative-tracking` | slop | warning | no | type |
| `broken-image` | quality | warning | no | all |
| `script-error` | quality | error | no | all |
| `content-hidden-at-rest` | quality | error | no | layout |
| `edge-flush-cards` | quality | warning | no | layout |
| `text-occlusion` | quality | warning | no | layout |
| `first-viewport-column-overflow` | quality | warning | no | layout |
| `gray-on-color` | quality | warning | no | all |
| `low-contrast` | quality | warning | no | all |
| `line-length` | quality | warning | no | type, layout |
| `cramped-padding` | quality | warning | no | layout |
| `body-text-viewport-edge` | quality | warning | no | layout |
| `tight-leading` | quality | warning | no | type |
| `skipped-heading` | quality | warning | no | type |
| `heading-rhythm` | quality | warning | no | layout, type |
| `justified-text` | quality | warning | no | type |
| `straggler` | quality | advisory | yes | type |
| `unbalanced-heading` | quality | advisory | yes | type |
| `tiny-text` | quality | warning | no | type |
| `undersized-ui-text` | quality | warning | no | type |
| `all-caps-body` | quality | warning | no | type |
| `wide-tracking` | quality | warning | no | type |
| `text-overflow` | quality | warning | no | layout |
| `repeated-container-text` | quality | warning | no | all |
| `clipped-overflow-container` | quality | advisory | yes | layout |
| `design-system-font` | quality | warning | no | type |
| `design-system-color` | quality | advisory | yes | all |
| `design-system-radius` | quality | advisory | yes | all |
| `design-system-font-size` | quality | advisory | yes | type |
| `gpt-thin-border-wide-shadow` | slop | advisory | yes | all |
| `repeating-stripes-gradient` | slop | advisory | yes | all |
| `codex-grid-background` | slop | advisory | yes | all |
| `theater-slop-phrase` | slop | advisory | yes | all |

## 6. Why Impeccable was not demonstrably applied to AX-216

Primary evidence:

```text
$ git -C /home/ethan/work/axion-sites ls-tree -r --name-only 62d4ef8 | grep -iE 'impeccable|PRODUCT.md|DESIGN.md|critique|design-engineering'
(no output)

$ ls /home/ethan/axion-ops/design-engineering/projects
benchmark-batch
new-builds-2026-12-14
(no AX-216 / 215-queens / billys / cbdway / lincoln / melba project)
```

- The 16-stage design pipeline (`/home/ethan/axion-ops/design-engineering/README.md`) requires `06-wireframes`, `07-moodboard`, `08-design-system`, `09-copy`, `10-prototype`, `11-critique`, `12-implementation`, `13-qa`, with `axion-bespoke-design` mandating the Impeccable skill, `impeccable context`, `reference/craft-floor.md` before any UI edit, and `reference/critique-rubric.md` for critique. No such AX-216 project or artefacts exist.
- `docs/previews/ASSESSMENT.md` in commit 62d4ef8 records SlopCheck results and only mentions Impeccable as the SlopCheck scanner's `Impeccable static detector` line; it records no Impeccable skill, context, craft-floor, critique or browser review.
- Builder's AX-216 comment (`01a2b1be-b8b0-75d9-8964-28db00b7d762`) lists design direction and SlopCheck numbers, not any Impeccable skill invocation.
- The pages were implemented as one static HTML file per business without DESIGN.md/PRODUCT.md. Running `impeccable detect` afterwards is a detector run, not use of Impeccable's design capabilities (as Ethan stated).

## 7. AX-216 acceptance result after the fix

Command: `node scripts/design-scan.mjs test/corpus/design-slop/ax216-2026-12-26/<slug>/index.html` (source + browser at 1280x800 and 390x844 + copy audit). Every site returns `acceptance.verdict: "fail"`.

| Preview | Acceptance | Failure reasons (rules) |
| --- | --- | --- |
| 215-queens-restaurant-bar | fail | eyebrow (`ui-eyebrow-kicker`), tautological copy (`copy-repeated-messaging`), Impeccable slop (`oversized-h1` source+browser), quality (`line-length`) |
| billys-central | fail | eyebrow (`ui-eyebrow-kicker`), tautological copy (`copy-repeated-messaging`), Impeccable slop (`oversized-h1` source+browser, `repeating-stripes-gradient`), quality (`line-length`) |
| cbdway-mover | fail | eyebrow (`ui-eyebrow-kicker`), tautological copy (`copy-redundant-heading` ×3, `copy-repeated-messaging`), Impeccable slop (`oversized-h1` source+browser), quality (`line-length`) |
| lincoln-property-group | fail | Impeccable slop (`oversized-h1` source+browser, `shape-assembled-illustration` advisory), quality (`line-length`) |
| melba-mortgage-broker | fail | eyebrow (`ui-eyebrow-kicker`), tautological copy (`copy-redundant-heading`), Impeccable slop (`oversized-h1` source+browser), quality (`line-length`) |

Compliant control: `test/corpus/compliant-design/index.html` returns `impeccableStatus: "ok"`, `acceptance.verdict: "pass"`, `hardFailureCount: 0` with `uiDesign` 0 findings, `copywritingAudit` 0 findings, `impeccable` source 0 findings and `impeccableBrowser` 0 findings.

## 8. Verification commands

```bash
cd /home/ethan/work/slopcheck-ax223
node scripts/design-scan.mjs test/corpus/design-slop/ax216-2026-12-26 --viewports 1280x800,390x844
node scripts/design-scan.mjs test/corpus/compliant-design/index.html --gate
node scripts/eval-design-corpus.mjs
npm test
```
