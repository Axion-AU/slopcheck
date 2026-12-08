# Open-Source Scanner Research and Selection Matrix

This research establishes SlopCheck's commercial scanner catalogue, independent licence verification, and tier profile selection prior to extending any bespoke checks.

## Primary Sources Reviewed

1. **Wiz Academy — *The Top 28 Open-Source Code Security Tools*** (`https://www.wiz.io/academy/application-security/open-source-code-security-tools`):
   - **Multi-language SAST**: Semgrep, SonarQube, PMD, Bearer, Graudit, Horusec, Scan, Betterscan, Trivy, ASH.
   - **JavaScript/Node**: `nodejsscan`, `npm-audit`, ESLint security plug-ins.
   - **Python**: Bandit, Pyre, Safety CLI.
   - **Java / Go / Ruby / PHP**: SpotBugs + Find Security Bugs, OWASP Dependency-Check, `golangci-lint`, `gosec`, `nancy`, Brakeman, Dawn, `bundler-audit`, PHP_CodeSniffer, Psalm, Enlightn.
2. **Augment Code — *12 Best Open Source Code Review Tools*** (`https://www.augmentcode.com/tools/best-open-source-code-review-tools`):
   - Covers self-hosted Git review forges (GitLab CE, OneDev, Gitea, Forgejo, Gogs, Gerrit, Review Board, Phorge, RhodeCode, SCM-Manager), AI PR reviewers (`PR-Agent`), and static quality gates (SonarQube Community Build).
   - Useful for distinguishing collaboration workflow hosts (out of scope for ephemeral static inspection) from repeatable automated static analysis engines.

## Independent Commercial Licence & Selection Assessment

| Candidate | Category | Engine / Tool Licence | Rule / Data Licence | Commercial Service Verdict | Analytical Value & Decision |
|---|---|---|---|---|---|
| **Opengrep** (`v2.1.0`) | Multi-language SAST | `LGPL-2.1` (unmodified CLI subprocess) | Must supply compatible rule pack (using GitLab `sast-rules` `v2.10.2` MIT Expat dirs) | **Selected (`standard-79` required)** | Replaces proprietary Semgrep Registry rules (`Semgrep Rules License v1.0`, Commons-Clause-like restriction) while keeping multi-language taint/structural security coverage across JS/TS, Python, Go, Java, C#, C, Scala. |
| **Gitleaks** (`v8.30.1`) | Secret detection | `MIT` | Built-in regex/entropy rules (`MIT`) | **Selected (`standard-79` required)** | Fast high-recall secret detection; paired with AST usage-aware adjudication (`secret-adjudicator.js`) to eliminate `sessionStorage`/`localStorage` key false positives. |
| **OSV-Scanner** (`v2.7.1`) | Dependency SCA | `Apache-2.0` | OSV.dev / GitHub Advisory (`CC-BY-4.0` / `CC0`) | **Selected (`standard-79` required when lockfiles present)** | Cross-ecosystem lockfile coverage (`npm`, `pnpm`, `yarn`, `requirements.txt`, `poetry.lock`, `uv.lock`, `go.mod`/`go.sum`, `Cargo.lock`) with explicit `CC-BY-4.0` attribution. |
| **Trivy** (`v0.77.0` `--offline-scan config`) | IaC & container misconfiguration | `Apache-2.0` | Built-in Rego/Misconfig policies (`Apache-2.0`) | **Selected (`standard-79` optional/triggered on IaC)** | Offline zero-network Dockerfile, Docker Compose, Terraform, Kubernetes, and GitHub Actions posture scan without heavy vulnerability DB downloads at request time. |
| **Ruff** (`0.17.6` `--isolated`) | Python correctness & Bandit security (`F,E,S,B`) | `MIT` | Built-in (`MIT`) | **Selected (`standard-79` triggered on Python)** | Sub-second Rust AST linter implementing Flake8 `F/E`, Bugbear `B`, and Bandit `S` security rules (`S102`, `S301`, `S307`, `S602`, `S605`, `S608` SQLi/shell/eval) without executing untrusted Python imports or loading repo configs. |
| **TypeScript Compiler AST** (`5.8.3`) | TypeScript/JS AST + runtime graph | `Apache-2.0` | SlopCheck rules (`MIT`) | **Selected (`standard-79` triggered on JS/TS)** | Resolves `import type` vs runtime edges accurately, checks `tsconfig` `extends` presets, locates production `as any`/`@ts-*` escapes and DOM `.innerHTML` sinks. |
| **Oxlint** (`1.96.0`) | JS/TS/React/Astro AST lint | `MIT` | Built-in (`MIT`) | **Selected (`standard-79` triggered on JS/TS)** | Sub-second AST linter running strictly with runner-owned `-c` static JSON (never executing repo `eslint.config.*`). |
| **dependency-cruiser** (`18.9.0`) | JS/TS dependency architecture | `MIT` | Runner-owned JSON config | **Selected (`standard-79` triggered on JS/TS)** | Confirms runtime circular dependencies cleanly via static `--no-config --config <runner>` graph validation. |
| **Lizard** (`1.26.1`) | Multi-language CCN / NLOC | `MIT` | Built-in | **Selected (`standard-79` required on code)** | Pinpoints per-function cyclomatic complexity hotspots for refactoring investigations across JS/TS/Python/Go/etc. |
| **jscpd** | Cross-file duplication | `MIT` | N/A | **Catalogued (`deep-security`)** | Useful for duplicate module detection on larger codebases; reserved for higher-tier deeper reviews to keep `standard-79` fast and signal-dense. |
| **Knip** | Dead files/exports/deps (JS/TS) | `ISC` | Uses custom config plugins | **Catalogued (`deep-security` only)** | High value for large JS/TS monorepos, but invokes TypeScript/framework plugins; isolate carefully under `deep-security`. |
| **axe-core** / **Lighthouse** | Live accessibility & web performance | `MPL-2.0` / `Apache-2.0` | N/A | **Catalogued (`deep-security` / URL audit)** | Requires headless Chromium + live target URL or safe app boot; incompatible with static non-executing archive sandbox. |
| **SonarQube Community** | Multi-language quality/SAST | `LGPL-3.0` | Built-in | **Rejected for ephemeral runner** | Stateful JVM + Elasticsearch + PostgreSQL server footprint is mismatched for sub-15s containerised per-repo jobs. |
| **Semgrep Pro / Semgrep Registry Rules** | SAST rules | `Semgrep Rules License v1.0` | Proprietary / restricted commercial SaaS use | **Rejected** | Upstream rules restrict hosted commercial scanning without a Semgrep commercial licence. |
| **CodeQL CLI** | Semantic SAST | GitHub CodeQL Terms | Free only for open-source / GitHub Actions | **Rejected** | Licence prohibits third-party commercial SaaS assessment over arbitrary customer repos. |
| **GitLab CE / Gitea / Gerrit** | Code review forges | `MIT` / `Apache-2.0` | N/A | **Rejected (wrong category)** | Listed in AugmentCode review article; human PR review platforms rather than automated repository scanners. |
| **Safety CLI (vuln DB)** | Python dependency check | CLI `MIT`; Safety DB restricts commercial SaaS API | Restricted commercial DB | **Rejected** | Replaced cleanly by `osv-scanner` (`Apache-2.0` + `CC-BY-4.0` OSV data), which already scans `requirements.txt`, `poetry.lock`, and `uv.lock`. |
| **Pyre / Bandit standalone** | Python typing/security | `MIT` / `Apache-2.0` | Built-in | **Superseded by Ruff** | Ruff implements Bandit `S` security rules inside isolated static Rust execution 50-100x faster without Python virtualenvs. |
| **nodejsscan / njsscan** | Node.js SAST | `GPL-3.0` | Wrapper around Semgrep/libsast | **Superseded by Opengrep + Oxlint** | Opengrep (`v2.1.0`) + GitLab MIT JS rules + Oxlint deliver cleaner AST accuracy under MIT/`LGPL-2.1` subprocess terms without redundant rules. |
