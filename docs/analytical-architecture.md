# SlopCheck Analytical Architecture

## Design principles

1. **Reuse proven open-source static analysis infrastructure** rather than reimplementing compilers or CVE databases from scratch.
2. **Honest confidence and classification**: findings backed by AST/type-checked or deterministic parser evidence classify as `confirmed_defect`; heuristic or intra-module checks that cannot exclude external validation classify as `inferred_risk` (Investigation) rather than overstating certainty.
3. **Zero execution of untrusted customer source code**: all scanning operates strictly offline inside `--network=none` or isolated containers (`read_only: true`, non-root UID 65532) or the user's browser memory.

## Existing FOSS analysis infrastructure (Container & Node runtime)

- **TypeScript Compiler API (`typescript@5.x`)**:
  - `src/engine/scanners/ts-ast.js`: module import graph, `import type` pruning, runtime cycle detection, `tsconfig.json` `extends` preset resolution, `@ts-ignore` / `as any` type-escape detection.
  - `src/engine/semantic/js-ts-ast.js`: semantic AST checks for command injection (`exec`/`execSync`/`shell: true`), env secret fallbacks, statement-ordered local cache writes before awaited remote calls, intra-module manifest path containment reaching `fs` sinks, CLI exit-status verification against local callees, loop `.set()` duplicate checks, shared fixed temp directories, and non-transactional directory replacement.
- **Gitleaks v8.30.1** (MIT): repository secret detection, paired with `src/engine/scanners/secret-adjudicator.js` and role triage.
- **OSV-Scanner v2.7.1** (Apache-2.0): lockfile/manifest CVE & GHSA vulnerability matching mapped to distinct affected dependencies.
- **Opengrep v2.1.0** (LGPL-2.1) + **GitLab SAST Rules v2.10.2** (MIT): multi-language pattern & taint rules.
- **Oxlint v1.96.0** & **dependency-cruiser v18.9.0**: JS/TS correctness lints and module boundary verification.
- **Lizard v1.26.1** (MIT) & **Ruff v0.17.6** (MIT): cyclomatic complexity & Python lint/security rules.
- **Trivy v0.77.0** (Apache-2.0): Dockerfile / CI / IaC misconfiguration rules.
- **Impeccable engine-v0.1.37** & **Vale v3.29.0**: UI quality and copywriting prose checks.

## Browser assessment boundary (`SlopCheck Free`)

For privacy and zero server retention, SlopCheck Free executes in browser memory without shipping customer source to remote binaries (`public/assessment-engine.js`). It runs shared pure-JS scanners (`src/engine/browser-assessment.js`, `src/analysis.js`, `src/engine/scanners/deep-patterns.js`, `src/report/architecture.js`, `src/report/surfaces.js`, `copywriting-core.js`, `product-journeys.js`). Where deep runtime AST proof is unavailable in browser mode, checks report honestly as investigations (`inferred_risk`).

## Multi-language roadmap (Incremental)

- **JS/TS / Python / Docker / CI**: Strong static coverage today via Compiler API + Ruff + Oxlint + Opengrep + Trivy.
- **C / C++ / Rust / Go / C# / Java**: Explicitly reported in `classification.languageCoverage.partial` with a clear `unsupportedNotice` when present (so benchmarks like `git/git`, `sqlite/sqlite`, `tokio-rs/tokio`, and `jellyfin/jellyfin` never masquerade as full compiler taint coverage). Incremental expansion will add Tree-sitter WASM/native parsers and language-specific frontends (`clang-tidy` / `cargo-audit` / `gosec`) in isolated container layers without blocking current deliverables.
