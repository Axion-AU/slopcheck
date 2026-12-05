# SlopCheck v4.0.0 Verification & Release Evidence (`standard-79`)

This document records end-to-end deterministic verification of the A$79 `standard-79` commercial assessment (`v4.0.0`) inside the hardened Docker runner (`slopcheck-runner:m1`) on Debian/amd64, alongside cross-deliverable consistency checks, PDF visual inspection, and an internal customer-perspective desk reading check.

## Release Summary (`v4.0.0`)

The `standard-79` assessment evaluates four complementary areas from one deterministic repository snapshot without executing untrusted repository code:

1. **Engineering quality** — Compiler/AST analysis (`typescript-ast`), secret detection (`gitleaks`), static SAST (`opengrep` + MIT GitLab `sast-rules`), lockfile/ecosystem vulnerability auditing (`osv-scanner`), static correctness & complexity (`oxlint`, `dependency-cruiser`, `lizard`, `ruff`, `trivy-config`), plus deterministic simplification checks (`deletion-review`, `python-deletion-review`, `engineering-audit`: duplicate implementations, unused private functions, unused dependencies, unused internal exports, shallow wrappers, silent catch/pass blocks, multiple sources of truth).
2. **Interface design** — Integrates Impeccable static UI detection (`engine-v0.1.37`, Apache-2.0) alongside deep source UI, CSS/token, accessibility, and responsive checks (`ui-design`) calibrated by detected `interfacePurpose` and omitted cleanly (`not_applicable`) for CLI/API repositories.
3. **Copywriting** — Extracts user-facing prose from HTML/Astro/Vue/Svelte markup, TypeScript JSX/TSX ASTs, locale JSONs, and CLI help strings while excluding comments, test files, nav/footer chrome, and legal boilerplate. Evaluates prose through Vale (`v3.29.0`, MIT) with SlopCheck plain-language rules plus structural checks (`copywriting-audit`: placeholders, hype claims, manufactured contrasts, redundant headings, repeated copy, weak CTAs, dense sentences) without penalising punctuation alone.
4. **Product simplicity and user journeys** — Builds an evidence-only `productModel` (`candidatePurpose`, responsibility map, task list, directed `journeyGraph`, and `existingVsProposed` comparison when a redundant path exists) while preserving authentication, consent, billing disclosures, and destructive-action confirmations.

Three aligned deliverables are generated from the canonical report model:
- Progressive-disclosure **PDF assessment** (`Parts A–E`, deterministic native-PDF 1.4 vector diagrams, internal `/Dest` Contents navigation links, and pinned GitHub `/URI` evidence links).
- Single ordered **Markdown backlog** (`SLOP-01`..`SLOP-NN` across Wave 1 fixes, Wave 2 investigations, and Wave 3 simplifications, with ready-to-paste coding-agent starting prompt).
- Canonical **structured JSON assessment** (`*-assessment.json`).

## Hardened Container Environment

```sh
docker run --rm --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=256 --memory=2g --cpus=2 \
  --user 65532:65532 \
  --tmpfs /tmp:rw,noexec,nosuid,size=1g \
  slopcheck-runner:m1 ...
```

Verified container invariants:
- **Capability gate (`node runner/capabilities.mjs --require standard-79`)**: Exited `0` with `ok: true`, `supportedProfiles: ["standard-79", "deep-security"]`, zero missing required tools, and both `impeccable` (`0.1.37+engine`) and `vale-copywriting` (`vale version 3.29.0`) reporting `"ready"`. Missing optional deep-tier tools (`jscpd`, `axe-playwright`) do not affect `standard-79`.
- **Container engine/runner/scanner/report tests**: `122/122` passed (`0` failures, `0` skips, including Linux Python 3.11 `uv-scopes`, Impeccable, Vale, copywriting, product journeys, vector diagrams, and report rendering). *(The 3 full-repo tests `site.test.js`, `e2e.test.js`, and `webhook.test.js` require the static `public/` marketing assets or a writable `.tmp/` directory under `/app`, so they run outside `--read-only` worker containers; local host `npm test` ran `137 pass, 0 fail, 1 macOS Python-version skip`.)*
- **Durable job lifecycle (`node runner/verify-job-lifecycle.mjs`)**: Exited `0` with `ok: true`, `deliveredPdfBytes: 52369`, `leakedTempDirs: 0`, `refundVerified: true`.
- **Note on Docker host `/var` build**: `runner/Dockerfile` defines the full standalone multi-arch image (with final `chmod -R a+rX /app/src /app/runner /app/scripts /app/test` scoped to avoid an unnecessary ~390 MB `node_modules` OverlayFS copy-up). Because `/var` on the Debian verification host (`nexus-debian`) had 413 MB free prior to the build, `slopcheck-runner:m1` was constructed on-host via a verified thin delta over the pre-cached `slopcheck-audit:final` base image installing `impeccable engine-v0.1.37` (SHA-256 verified), `vale v3.29.0`, `/opt/slopcheck-vale`, and current `/app/{src,runner,scripts,test}` matching `runner/Dockerfile`.

## Installed Scanner & Tool Inventory (`slopcheck-runner:m1`)

| Scanner / Engine | Verified Version | Rule Pack / Attribution | `standard-79` Status |
|---|---|---|---|
| `typescript-ast` (Node.js) | `5.8.3` (`v22.23.5`) | Native TypeScript compiler AST | Required (`ready`) |
| `gitleaks` | `8.30.1` | Built-in rules (MIT) | Required (`ready`) |
| `opengrep` | `2.1.0` | `gitlab-sast-rules-mit@v2.10.2` (`331` YAML rule files, MIT Expat) | Required (`ready`) |
| `osv-scanner` | `2.7.1` | OSV.dev / GitHub Advisory Database (`CC-BY-4.0 / CC0`) | Required (`ready`) |
| `oxlint` | `1.96.0` | Built-in static rules (MIT) | Required (`ready`) |
| `dependency-cruiser` | `18.9.0` | Dynamic JS/TS config (`tsPreCompilationDeps: false`) | Required (`ready`) |
| `lizard` | `1.26.1` | Multi-language CCN / NLOC (`Python 3.11.2`, MIT) | Required (`ready`) |
| `impeccable` | `0.1.37+engine` | Impeccable static UI detector (Apache-2.0, SHA-256 verified) | Required (`ready`) |
| `vale-copywriting` | `3.29.0` | Vale prose linter (MIT) + SlopCheck plain-language rules | Required (`ready`) |
| `trivy-config` | `0.77.0` | Trivy built-in misconfiguration policies (Apache-2.0) | Optional (`ready`) |
| `ruff` | `0.17.6` | Python `S`, `F`, `E722`, `B` rules (MIT) | Optional (`ready`) |
| `python-deletion-review` | `3.11.2` | Python AST private dead functions, duplicates, silent excepts | In-process (`ok`) |
| `engineering-audit` | `4.0.0` | Unused dependencies, unused internal exports, shallow wrappers | In-process (`ok`) |
| `ui-design` | `4.0.0` | Static UI pattern, CSS token, responsive, accessibility checks | In-process (`ok`) |
| `copywriting-audit` | `4.0.0` | Heading repetition, duplicate copy, weak CTAs, sentence length | In-process (`ok`) |
| `product-journeys` | `4.0.0` | Candidate purpose, responsibility graph, journey friction & safeguards | In-process (`ok`) |

## 12-Fixture Positive & Negative Control Corpus (`node scripts/eval-corpus.mjs`)

All 12 fixtures executed inside hardened `slopcheck-runner:m1` and passed all positive detection and negative false-positive assertions (`exit_code: 0`):

| Fixture | Type | Result Summary |
|---|---|---|
| `healthy-astro-ts` | Engineering negative control | `verdict: Investigate`, `0` confirmed defects, `0` inferred risks, `1` ticket (`strict: true`) |
| `defective-node-app` | Engineering positive control | `verdict: Fix now`, `6` confirmed, `3` inferred (`cycle`, `ccn`, `strict`, `xss`, `vulnDep`, `noTests`), `11` tickets |
| `python-fastapi-service` | Python API positive control | `verdict: Fix now`, `12` confirmed, `1` inferred, `ruff` + `python-deletion-review` active, JS/UI scanners `not_applicable` |
| `python-cli-sqlite` | Python CLI mixed `uv` lock | `verdict: Investigate`, `0` confirmed, `1` inferred (dev-only lock advisories cleanly scoped), UI `not_applicable` |
| `ai-slop-app` | Engineering simplification positive control | `verdict: Investigate`, `7` simplifications caught, `9` tickets |
| `legit-complex-app` | Engineering simplification negative control | `verdict: Investigate`, `0` confirmed defects, `0` simplifications, `1` ticket |
| `ai-slop-ui` | Interface design positive control | `verdict: Investigate`, `17` UI findings (`impeccable` + `ui-design`) |
| `well-designed-ui` | Interface design negative control | `verdict: Improve later`, `0` UI findings |
| `verbose-copy-ui` | Copywriting positive control | `verdict: Fix now`, `10` copy findings (`vale` + `copywriting-audit`) |
| `clear-copy-ui` | Copywriting negative control | `verdict: Improve later`, `0` copy findings (comments stripped, nav labels & em-dash preserved) |
| `bloated-journey-app` | Product journey positive control | `verdict: Investigate`, `6` journey friction findings + `existingVsProposed` generated |
| `necessary-journey-app` | Product journey negative control | `verdict: Simplify`, `0` journey friction findings (`>= 4` auth/consent/checkout/delete safeguards preserved) |

## Four-Benchmark Comparison (`v3.1` vs `v4.0.0`)

Pinned snapshots run inside hardened `slopcheck-runner:m1`:
- `Fusion-Party-Aus/Engage` at commit `66294066a4655eda9feb596034d99638bf8119f6` (`sha256: 7ce144e2...b76d246`)
- `finneh4249/f1-results-tracker` at commit `3bb3d34a230a9f28293da7a097367dbdc79057fc` (`sha256: 2ba68b84...59338`)
- `Axion-AU/slopcheck` at pinned archive commit `810af1185981614974e8b011e6f77e751755f43c` (`sha256: b114c096...999fc1b`)
- `pallets/click` at commit `08b803cf32ceb2ae6a772c62d5da42757a897d44` (`sha256: 5053b5df...0d511b`)

| Metric | `Engage` (v3.1 -> v4.0.0) | `f1-results-tracker` (v3.1 -> v4.0.0) | `Axion-AU/slopcheck` (v3.1 -> v4.0.0) | `pallets/click` (v4.0.0 baseline) |
|---|---|---|---|---|
| **Files analysed / total** | `617/672` -> `617/672` | `21/52` -> `24/52` | `112/112` -> `236/236` (inc. fixtures role-filtered) | `177/179` (`2` binaries) |
| **Verdict** | `Fix now` -> `Targeted fixes` | `Fix now` -> `Investigate` | `Fix now` -> `Investigate` | `Investigate` |
| **Confirmed defects** | `4` -> `3` | `8` -> `0` (fixed shell cmd downgrade) | `1` -> `0` | `0` |
| **Inferred risks** | `114` -> `90` | `16` -> `24` | `26` -> `8` | `57` (zero false UI/copy) |
| **Rec. simplifications** | `-` -> `26` | `-` -> `9` | `-` -> `27` | `7` |
| **Total `SLOP-XX` tickets** | `8` -> `22` (`1` fix, `15` simp, `6` inv) | `3` -> `4` (`0` fix, `2` simp, `2` inv) | `2` -> `21` (`0` fix, `20` simp, `1` inv) | `9` (`0` fix, `7` simp, `2` inv) |
| **Wall time** | `22,838 ms` -> `25,592 ms` | `2,126 ms` -> `1,649 ms` | `5,418 ms` -> `9,150 ms` | `3,188 ms` |
| **Peak RSS (`maxRssKb`)** | `221 MiB` -> `331 MiB` (`338,488 KB`) | `142 MiB` -> `142 MiB` (`144,956 KB`) | `142 MiB` -> `190 MiB` (`194,672 KB`) | `153 MiB` (`157,176 KB`) |
| **PDF size / pages** | `187,086 B` (`18` pages) | `66,709 B` (`9` pages) | `166,800 B` (`16` pages) | `93,464 B` (`11` pages) |
| **Mandatory LLM cost** | `$0.00` | `$0.00` | `$0.00` | `$0.00` |

*4-area applicability & status (`v4.0.0`):*
- **`Fusion-Party-Aus/Engage`**: Engineering (`Fix now`: 3/8/76), Interface design (`Investigate`: 0/3/2, Impeccable 8 + ui-design 5), Copywriting (`Simplify`: 0/6/0), Product journeys (`Investigate`: 0/9/12).
- **`finneh4249/f1-results-tracker`**: Engineering (`Investigate`: 0/9/24), Interface design (`Not applicable`), Copywriting (`Working well`), Product journeys (`Working well`).
- **`Axion-AU/slopcheck`**: Engineering (`Investigate`: 0/15/8), Interface design (`Working well`), Copywriting (`Simplify`: 0/4/0), Product journeys (`Simplify`: 0/8/0).
- **`pallets/click`**: Engineering (`Investigate`: 0/7/57), Interface design (`Not applicable`), Copywriting (`Not applicable`), Product journeys (`Not applicable`).

## Visual Inspection, Cross-Deliverable Checks & Desk Reading Exercise

1. **Cross-deliverable consistency check (`.tmp/founder-review/verification.json`)**:
   - Verified `repository`, exact `ref`, and full 64-char `snapshot.sha256` appear consistently across hex-encoded PDF streams, Markdown backlogs, JSON assessments, and metrics files on all 4 benchmarks.
   - Verified matching ticket counts (`22`, `4`, `21`, `9`), coverage counts, omission breakdowns, `ev_[0-9a-f]{16}` evidence IDs, `7–8` internal PDF `/Dest` Contents annotations per PDF, `14–61` pinned GitHub `/URI` links per PDF, `0` em/en-dashes across all 4 Markdown backlogs, `0` duplicate ticket titles, `0` doubled `whatToChange` strings, and `0` methodology/scanner leaks in Part A.
2. **PDF PNG visual inspection (`pdftoppm -r 144`)**:
   - Initial visual inspection identified and led to fixes for: raw `<div align="center">` HTML in `click-01.png` Part A, leaked Astro ternary expression in `engage-04.png` copy card, `/403` flagged as orphan/dead-end, duplicate `asDate` tickets, 12 competing-link marketing CTA false positives on `slopcheck`, raw `typescript(...)`/`unicorn(...)` rule-IDs in Part B "Optional polish", missing page break before Part C (`slopcheck-05.png`), unwrapped `SLOP-16` title clipping on `slopcheck-11.png`, and unaligned sequential screen-flow arrows.
   - Re-rendered and visually inspected all fixed pages (`click-01`, `engage-04/05/07`, `slopcheck-04/05/08/09/10/11`), confirming crisp hierarchy, clean diagram rendering, zero text clipping, and balanced spacing.
3. **Customer-perspective desk reading exercise *(explicitly an internal desk review, not testing with real non-technical customers)***:
   - Read Part A, Part B area summaries, Part C, and the Markdown starting prompt of `Engage` and `slopcheck` from the viewpoint of a non-technical builder without consulting Part D or Appendices.
   - All 9 customer questions (whether anything is seriously wrong, unnecessary complexity, design feel, copy clarity, ease of use, what to improve first, what to leave unchanged, and exact agent prompt) have clear, jargon-free answers anchored by the 4-area status card grid and responsibility overview diagram.
   - Remaining observation to note candidly: Part B sub-items still surface a few domain file paths or CSS unit hints (`11.5px / 0.72rem`, `<h1>`, function names like `clamp`) because builders often recognise screen names/components when guiding an agent; true non-technical comprehension should still be validated with real vibe-coding users prior to public GA.

## Known Limitations & Boundaries

- **Static-only analysis**: SlopCheck inspects source files, configurations, stylesheets, lockfiles, and static routes without executing customer code; runtime reachability, live browser DOM contrast/layout, authentication runtime bypasses, and actual user traffic paths cannot be proved statically.
- **Rendered browser checks (`axe-playwright`) & duplication (`jscpd`)**: Both remain optional `deep-security` capabilities (`not installed` in `standard-79`) to keep per-job footprint under `~350 MiB` RAM and `< 26s` wall time cleanly at zero external LLM cost.
- **Commercial scope**: Per release brief, no Stripe production integration, Cloudflare production deployment changes, external email fulfilment, or post-assessment Care/Deep offerings were modified or activated.
