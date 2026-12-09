# SlopCheck Benchmark Calibration & Held-Out Validation

This document records the datasets, split protocols, Before/After detector metrics, Free vs Paid engine comparisons, and explicit scope boundaries used to calibrate and validate SlopCheck (`v4.3.0`).

## 1. Datasets, Provenance, and Licence Boundaries

GPL-licensed benchmark repositories are never vendored into this repository. `node scripts/eval-benchmark.mjs --mode=full` fetches exact pinned commits into the gitignored `.tmp/benchmarks/` directory, while `npm test` and `--mode=smoke` remain fast and offline-safe.

| Dataset | Pinned Revision | Licence | Role & Boundary |
|---|---|---|---|
| `qualityclouds/state-of-ai-code-2026` | `78b2fb3428cd45b4f6965a84a8bccc257eb06b88` | CC-BY-4.0 | **Empirical defect prior only.** Verified aggregate counts across 424 AI-built projects (21,632,176 LOC, 346,944 issues, 14% leaked secrets, 87% overall security findings rate, 99% Lovable security findings rate, 98% Supabase-backed security findings rate vs 77% non-Supabase). Cannot be treated as individually labelled source-code test cases. |
| `OWASP-Benchmark/BenchmarkPython` | `f1291485808b66e20ddb6b01b10dc71b3df8c8ba` | GPL-3.0 | **Independently labelled Python suite (1,230 cases).** Parsed from `expectedresults-0.1.csv` and `testcode/` and deterministically split 70% calibration (861 cases) / 30% held-out validation (369 cases) stratified by `(category, real_vulnerability)`. Held-out list SHA-256: `1d09804906e6b30971326c43eac791ef0ccc38bfcfbda3d6c2e8465b89a8ab87`. |
| `OWASP-Benchmark/BenchmarkJava` | `cf1a3e951c25e07dee587d5d6f5474f22f81928c` | GPL-2.0 | **Explicit scope boundary.** Java servlet taint tracing is outside SlopCheck's JS/TS and Python static engine. SlopCheck surfaces an explicit `partial-coverage` notice for Java repositories rather than guessing. |
| NIST SAMATE SARD | Public Domain (NIST) | Public Domain | **Explicit scope boundary.** Official NIST SARD suites cover C, C++, Java, PHP, and C#, with no official JavaScript/TypeScript or Python suites. Supplemented by SlopCheck's 44-case JS/TS security suite. |
| `benchmarks/js-ts-security/` | Repository native | MIT | **44-case JS/TS security suite.** Split into 26 calibration cases (14 vulnerable, 12 safe negative controls) and 18 held-out cases (10 vulnerable, 8 safe negative controls) across 9 CWEs (`CWE-22`, `CWE-78`, `CWE-79`, `CWE-89`, `CWE-94`, `CWE-328`, `CWE-601`, `CWE-798`, `CWE-918`). |
| `juice-shop/juice-shop` | `9fdb1f8f09d13bf12b18219ace3d8f7c3d77222f` | MIT | **Real-world vulnerable OSS target** (Node/TypeScript, 1,500 tree paths, 1,206 text files) for Free vs Paid recall and runtime measurement. |
| `expressjs/express` | `43fca52d28a422c8be48fd489cbd4f2d6152bab6` | MIT | **Mature JS OSS negative control** (216 files) verifying 0% security false positives on idiomatic middleware. |
| `pallets/flask` | `49943b5a94413a530761350f04e896f76e8d620e` | BSD-3-Clause | **Mature Python OSS negative control** (236 paths, 231 text files) verifying 0% security false positives across framework code and `.rst` documentation. |
| `test/corpus/` + `benchmarks/quality-held-out/` | Repository native | MIT | **16-fixture multi-area quality suite** (8 calibration, 8 held-out) measuring precision, recall, FPR, FNR, and runtime across Architecture/Maintainability, Interface Design, Copywriting, and Product Simplicity. |

## 2. Stratified Split Protocol (`OWASP-Benchmark/BenchmarkPython`)

To prevent threshold or pattern overfitting, `BenchmarkPython` (`expectedresults-0.1.csv`, 1,230 cases across 14 categories) is partitioned deterministically in `benchmarks/held-out.json`:
1. Group all 1,230 rows by `(category, real_vulnerability)` into 28 strata.
2. Within each stratum, sort `testName` by `sha256("slopcheck-benchmark-python-v0.1-stratified-70-30-seed-2026:" + testName)` ascending.
3. Assign the first `Math.round(n * 0.30)` items to Held-Out Validation (`369` cases) and the remaining `861` cases to Calibration.

Rule development and false-positive tuning inspected only the Calibration splits, `expressjs/express`, and `pallets/flask`.

## 3. Engine Changes Driven by Baseline Gaps

Baseline measurement before engine upgrades exposed four real gaps:
1. **Zero Python CWE detection:** `0/317` calibration and `0/135` held-out recall on `BenchmarkPython`. Added `src/engine/scanners/python-security.js` (pure JS, wired into both `browser-assessment.js` and `runner-orchestrator.js`) covering `CWE-22`, `CWE-78`, `CWE-79`, `CWE-89`, `CWE-94`, `CWE-328`, `CWE-330`, `CWE-502`, `CWE-601`, `CWE-614`, and `CWE-798`.
2. **Missing JS/TS CWE detectors:** `src/engine/semantic/js-ts-ast.js` and `src/engine/scanners/deep-patterns.js` lacked `CWE-89` (interpolated SQL), `CWE-328` (`md5`/`sha1` weak hashing), `CWE-601` (unvalidated `res.redirect`), `CWE-918` (unvalidated `fetch` SSRF), request-derived `CWE-22` path traversal (`sendFile` / `fs`), `CWE-94` (`code-injection` separation for `eval` / `new Function`), and concatenated provider secret literals (`"sk_live_" + "..."`).
3. **Python documentation false positives:** `triage.js` and `classify.js` treated `.rst` docs (`docs/config.rst`, `docs/tutorial/deploy.rst` in `pallets/flask`) as production code for Gitleaks `generic-api-key`, producing 6 false-positive `inferred_risk` findings on Flask. Updated `DOCS_TEMPLATE_EXT` and `triage.js` doc-example detection to cover `.rst`, `.md`, `.txt`, and `.adoc` under `docs/`.
4. **Python `eval()` misclassified as JS XSS in browser mode:** `src/analysis.js` ran its `unsafe-html` check over `.py` files, flagging `eval(compile(...))` in `flask/cli.py` as `CWE-79`. Restricted `analysis.js` `unsafe-html` to JS/TS/HTML/Astro/Vue/Svelte files while `python-security.js` handles Python `eval`/`exec` cleanly.

## 4. Measured Before vs After Results

### 4.1 JS/TS Security Benchmark (44 Cases)

| Split | Phase | TPR / Recall | FPR | FNR | Precision | Youden Index |
|---|---|---|---|---|---|---|
| Calibration (26 cases: 14 vuln, 12 safe) | Before | 0.4286 (6/14) | 0.0000 (0/12) | 0.5714 | 1.0000 | +0.4286 |
| Calibration (26 cases: 14 vuln, 12 safe) | After (Free & Paid) | 1.0000 (14/14) | 0.0000 (0/12) | 0.0000 | 1.0000 | +1.0000 |
| Held-Out (18 cases: 10 vuln, 8 safe) | Before | 0.3000 (3/10) | 0.0000 (0/8) | 0.7000 | 1.0000 | +0.3000 |
| Held-Out (18 cases: 10 vuln, 8 safe) | After (Free & Paid) | 1.0000 (10/10) | 0.0000 (0/8) | 0.0000 | 1.0000 | +1.0000 |

### 4.2 OWASP BenchmarkPython (1,230 Cases, Stratified 70/30)

| Split | Phase | Scope | TPR / Recall | FPR | FNR | Precision | Youden Index |
|---|---|---|---|---|---|---|---|
| Calibration (861) | Before | All 14 categories | 0.0000 (0/317) | 0.0000 (0/544) | 1.0000 | 0.0000 | 0.0000 |
| Calibration (861) | After | All 14 categories | 0.7823 (248/317) | 0.1967 (107/544) | 0.2177 | 0.6986 | +0.5856 |
| Calibration (665) | After | 10 supported CWEs | 0.9880 (248/251) | 0.2585 (107/414) | 0.0120 | 0.6986 | +0.7296 |
| Held-Out (369) | Before | All 14 categories | 0.0000 (0/135) | 0.0000 (0/234) | 1.0000 | 0.0000 | 0.0000 |
| Held-Out (369) | After | All 14 categories | 0.7852 (106/135) | 0.1581 (37/234) | 0.2148 | 0.7413 | +0.6271 |
| Held-Out (285) | After | 10 supported CWEs | 0.9815 (106/108) | 0.2090 (37/177) | 0.0185 | 0.7413 | +0.7724 |

Out-of-scope `BenchmarkPython` categories (`ldapi` CWE-90, `trustbound` CWE-501, `xpathi` CWE-643, `xxe` CWE-611) account for all remaining false negatives outside `pathtraver` (`CWE-22`). Non-zero false-positive rates on `cmdi`, `codeinj`, `deserialization`, `pathtraver`, `redirect`, and `xss` reflect BenchmarkPython's intentional dead-branch and container-overwritten dataflow decoys, which require full inter-procedural taint tracking beyond SlopCheck's intra-function static checks.

### 4.3 Free Browser vs Paid Engine on Real-World OSS Repositories

| Repository | Role | Engine | Files Inspected | Coverage | Security Findings (Confirmed / Inferred) | CWEs Detected | Runtime |
|---|---|---|---|---|---|---|---|
| `expressjs/express` | Mature OSS control | Free Browser | 146 / 216 | 67.6% | 0 / 0 | None | 103 ms |
| `expressjs/express` | Mature OSS control | Paid Full-Tree | 216 / 216 | 100.0% | 0 / 0 | None | 384 ms |
| `pallets/flask` | Mature OSS control | Free Browser | 87 / 236 | 36.9% | 0 / 0 | None | 37 ms |
| `pallets/flask` | Mature OSS control | Paid Full-Tree | 231 / 236 | 97.9% | 0 / 0 | None | 488 ms |
| `juice-shop/juice-shop` | Vulnerable OSS | Free Browser | 250 / 1,500 | 16.7% | 7 / 1 | CWE-79, 89, 94, 328 | 20,340 ms |
| `juice-shop/juice-shop` | Vulnerable OSS | Paid Full-Tree | 1,206 / 1,500 | 80.4% | 23 / 32 | CWE-22, 79, 89, 94, 328, 798, 918 | 5,838 ms |

### 4.4 Multi-Area Non-Security Quality Pillars (16 Fixtures)

| Suite | Pillar | TP / FP / FN / TN | Precision | Recall | FPR | FNR | Runtime |
|---|---|---|---|---|---|---|---|
| Calibration (8) | All 4 quality pillars | 4 / 0 / 0 / 4 | 1.0000 | 1.0000 | 0.0000 | 0.0000 | 2,216 ms |
| Held-Out (8) | All 4 quality pillars | 4 / 0 / 0 / 4 | 1.0000 | 1.0000 | 0.0000 | 0.0000 | 1,647 ms |

Each held-out pillar (`architecture-maintainability`, `interface-design`, `copywriting`, `product-simplicity`) achieved `TP=1, FP=0, FN=0, TN=1` (`5` to `8` actionable findings on each positive fixture and `0` findings on each negative control).

## 5. Reproducibility

```bash
# Fast offline suite (44 JS/TS cases + 16 quality fixtures + local classification & relationships)
node scripts/eval-benchmark.mjs --mode=smoke

# Full suite (fetches pinned datasets into .tmp/benchmarks/ and writes public/benchmarks/results.json)
node scripts/eval-benchmark.mjs --mode=full
```
