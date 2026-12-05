# SlopCheck M1 Docker Verification & Assessment Telemetry

Milestone 1 establishes the containerised v3.1.0 execution environment, multi-tier scanner selection architecture, ASD-STE100 + `i-have-adhd` report hierarchy, AST secret usage adjudication (`MemberOnboarding.tsx:48`), and verified cross-ecosystem behaviour on `Fusion-Party-Aus/Engage`, `local/slopcheck`, and `finneh4249/f1-results-tracker`.

## Hardened Container Environment

Verified Docker image `slopcheck-runner:m1` built from `runner/Dockerfile` on Debian/amd64 and executed under strict runtime isolation:

```sh
docker run --rm --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=256 --memory=2g --cpus=2 \
  --user 65532:65532 \
  --tmpfs /tmp:rw,noexec,nosuid,size=1g \
  slopcheck-runner:m1 ...
```

Key operational invariants verified:
- **Non-root UID/GID (`65532:65532`) + read-only rootfs**: Only `/tmp` (with `noexec,nosuid`) is writable; scanners (`trivy --cache-dir`, `ruff --no-cache`, `opengrep`, `gitleaks`, `osv-scanner`, `oxlint`, `dependency-cruiser`, `lizard`) write transient state strictly under scoped `/tmp` directories deleted in `finally` blocks (`leakedTempDirs: 0`).
- **Startup capability verification (`runner/capabilities.mjs --require standard-79`)**: Exited `0` with `supportedProfiles: ["standard-79", "deep-security"]`. Missing optional deep-tier binaries (`jscpd`, `axe-playwright`) are reported cleanly without falsifying readiness or crashing `standard-79`.
- **Profile gating & durable job lifecycle (`runner/verify-job-lifecycle.mjs`)**: Verified end-to-end against an isolated HTTP Worker (`ok: true`, `deliveredPdfBytes: 34899`, `leakedTempDirs: 0`, `refundVerified: true`), confirming:
  - Workers with missing required tools reject matching `standard-79` jobs via `supportedProfiles` filtering.
  - Full tarball extraction -> scanner orchestration -> PDF/Markdown completion succeeds inside the container.
  - Unreadable/404 repository jobs trigger customer notification and Stripe refund.

## Installed Scanner Inventory (`slopcheck-runner:m1`)

| Scanner / Engine | Verified Version | Rule Pack / Attribution | Status for `standard-79` |
|---|---|---|---|
| `typescript-ast` (Node.js) | `5.8.3` (`v22.23.5`) | Native TypeScript compiler AST | Required (`ready`) |
| `gitleaks` | `8.30.1` | Built-in rules (MIT) | Required (`ready`) |
| `opengrep` | `2.1.0` | `gitlab-sast-rules-mit@v2.10.2` (`331` YAML rule files; MIT Expat) | Required (`ready`) |
| `osv-scanner` | `2.7.1` | OSV.dev / GitHub Advisory Database (`CC-BY-4.0 / CC0`) | Required (`ready`) |
| `oxlint` | `1.96.0` | Built-in static rules (MIT) | Required (`ready`) |
| `dependency-cruiser` | `18.9.0` | Dynamic JS/TS config (`tsPreCompilationDeps: false`) | Required (`ready`) |
| `lizard` | `1.26.1` | Multi-language CCN/NLOC | Required (`ready`) |
| `trivy-config` | `0.77.0` | Trivy built-in misconfiguration policies (Apache-2.0) | Optional (`ready`) |
| `ruff` | `0.17.6` | Python `S`, `F`, `E722`, `B` rules (MIT) | Optional (`ready`) |

## Corpus & Live Docker Benchmark Summary

`node scripts/eval-corpus.mjs --live` exited `0` inside the hardened container:

| Repository / Fixture | Classification | Files Read | Verdict | Confirmed / Inferred | Tickets | Wall Time | Peak RSS (`maxRssKb`) |
|---|---|---:|---|---:|---:|---:|---:|
| `healthy-astro-ts` (fixture) | Astro + strict TS | All | `Improve later` | `0` / `0` | `0` | - | - |
| `defective-node-app` (fixture) | Node TS/JS | All | `Fix now` | `9` / `4` | `9` | - | - |
| `python-fastapi-service` (fixture) | `api-service` | All | `Fix now` | `13` / `0` | `3` | - | - |
| `python-cli-sqlite` (fixture) | `cli-application` | All | `Fix now` | `1` / `0` | `1` | - | - |
| `Fusion-Party-Aus/Engage` (live) | `civic-governance-app` | `617 / 672` | `Fix now` | `4` / `114` | `8` (`2` fix, `6` inv) | `22,838 ms` | `226,796 KB` (~`221 MiB`) |
| `local/slopcheck` (snapshot) | `api-service` (CF Workers) | `112 / 112` | `Fix now` | `1` / `26` | `2` (`1` fix, `1` inv) | `5,418 ms` | `145,008 KB` (~`142 MiB`) |
| `finneh4249/f1-results-tracker` (live) | `cli-application` (Python) | `21 / 52` | `Fix now` | `8` / `16` | `3` (`2` fix, `1` inv) | `2,126 ms` | `145,524 KB` (~`142 MiB`) |

## Per-Scanner Timings on Live Repositories

| Scanner | `Fusion-Party-Aus/Engage` | `local/slopcheck` | `finneh4249/f1-results-tracker` |
|---|---|---|---|
| `typescript-ast` | `794 ms` (`206`) | `256 ms` (`0`) | `not_applicable` |
| `gitleaks` | `5,497 ms` (`7`) | `3,316 ms` (`3`) | `484 ms` (`0`) |
| `opengrep` | `20,496 ms` (`12`) | `4,262 ms` (`0`) | `485 ms` (`11`) |
| `osv-scanner` | `2,697 ms` (`3`) | `1,391 ms` (`0`) | `1,935 ms` (`0`) |
| `oxlint` | `913 ms` (`200` / `463` files) | `286 ms` (`70` / `86` files) | `not_applicable` |
| `dependency-cruiser` | `3,820 ms` (`0`) | `2,830 ms` (`0`) | `not_applicable` |
| `lizard` | `21,320 ms` (`25` / `2,854` fn) | `3,500 ms` (`25` / `734` fn) | `208 ms` (`0` / `70` fn) |
| `trivy-config` | `5,811 ms` (`3`) | `4,336 ms` (`1`) | `not_applicable` |
| `ruff` | `92 ms` (`4`) | `not_applicable` | `12 ms` (`18`) |

## Unit Economics (Per A$79 Assessment)

- **Compute footprint**: Typical `standard-79` repository runs finish in `2.1s–22.8s` wall clock and `< 230 MiB` peak RSS inside a `2 vCPU / 2 GiB` container limit, fitting cleanly within low-cost ephemeral worker compute budgets (~AU$0.002–0.01 per job excluding external Stripe fees and Resend email volume).
- **Zero external LLM dependency by default**: All adjudication (`secret-adjudicator.js`, AST type/cycle resolution, triage classification) executes deterministically inside the container, keeping marginal API cost zero and preventing source leakage to third-party inference providers.
