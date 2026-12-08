# SlopCheck v3 Analysis Engine & Runner Architecture ADR

- **Status:** Accepted (implemented locally)
- **Date:** 2026-12-05
- **Baseline:** Live A$79 run against `Fusion-Party-Aus/Engage` (`.tmp/fusion-party-aus-engage-backlog.md`, 617/672 files read, 15 tickets)

## 1. Baseline Failure Autopsy (`Fusion-Party-Aus/Engage`)

Inspecting the v2 report against the actual source files of `Fusion-Party-Aus/Engage` identified six systemic categories of error in raw regex/heuristic detection:

1. **False positive on inherited TypeScript strictness (`SLOP-04`)**:
   - `tsconfig.json` uses `"extends": "astro/tsconfigs/strict"`.
   - Checking only local `compilerOptions.strict === true` reported TypeScript strict mode as off (`strict-off`) when strictness was inherited cleanly.
2. **Destructive credential remediation recommended for synthetic test fixtures (`SLOP-01`)**:
   - Pattern matching flagged `scripts/admin-engagement-http.mjs` (explicitly marked `// Synthetic preview only` with `ENGAGE_EMAIL_SECRET='mock-signing-secret'`), `scripts/security-perimeter-browser.mjs`, and `.test.ts` files.
   - Generating Wave 1 instructions telling an engineer to rewrite git history (`git filter-repo`) over clearly synthetic browser/test mocks destroys team trust.
3. **False circular dependency alert from TypeScript `import type` (`SLOP-05`)**:
   - `src/lib/rbac.ts` imports `import type { SessionUser, UserRole } from "./types.ts"`, which imports types cleanly erased at compile time.
   - Naive regex specifier extraction treated `import type` identically to runtime `import`, fabricating circular runtime dependency defects.
4. **Legitimate framework API route handlers flagged as thin wrappers (`SLOP-10`)**:
   - Astro endpoints (`src/pages/api/email/webhook.ts`, `unsubscribe.ts`, `[policyId].ts`) delegate signature checking and response building to `src/lib/*`. Flagging framework route adapters for deletion via a generic "deletion test" misunderstands standard HTTP boundary handlers.
5. **Commercial marketing requirements applied to a civic governance app (`SLOP-15`)**:
   - `docs/member-lifecycle/verification-approved.html` (an HTML email notification template inside `docs/`) and the absence of `pricing.md` / `llms.txt` triggered remediation recommendations to add `SoftwareApplication/Product Offers` JSON-LD and commercial pricing metadata to a political party governance platform.
6. **File length threshold generating refactoring work without complexity evidence**:
   - Pure static data modules (such as `src/data/legal-documents.ts`) triggered line-count findings despite trivial cyclomatic complexity (`CCN = 1`).

## 2. Selected Open-Source Analysis Stack & Verified Commercial Licensing

Reinventing parsers in regex creates brittle false positives. The v3 assessment engine integrates established open-source static analysis tools whose upstream licenses permit commercial report generation and SaaS fulfilment:

| Tool | Role in v3 | License | Execution Safety & Config Rules |
|---|---|---|---|
| **Gitleaks** (`gitleaks`) | Entropy + rule-based secret detection (`--no-git --redact`) | **MIT** | Never outputs unmasked secrets; skips config plugins; runs on read-only workspace |
| **OSV-Scanner** (`osv-scanner`) | Multi-ecosystem lockfile CVE/GHSA matching | **Apache-2.0** engine; OSV/GHSA data **CC-BY-4.0 / CC0** | Reads isolated lockfile copies only; CC-BY-4.0 attribution printed whenever advisories appear |
| **Oxlint** (`oxlint`) | Fast AST static checks across JS/TS/React/Next/JSX-A11y | **MIT** | Invoked strictly with `--no-config` (never executes repository ESLint JS configs) |
| **TypeScript Compiler API** (`typescript`) | `ts.readConfigFile` inherited `tsconfig` resolution + `ts.createSourceFile` AST audit | **Apache-2.0** | Pure AST parse with zero `tsc` build plugins or arbitrary code execution |
| **dependency-cruiser** | Real JS/TS dependency graph (`tsPreCompilationDeps: false`) | **MIT** | Invoked strictly with `--no-config --config <readonly-runner-config>`; ignores `import type` cycles |
| **Lizard** (`lizard`) | Multi-language function cyclomatic complexity (`CCN`) and NLOC | **MIT** | Pure source tokenisation across JS/TS/Python/Go/Rust/etc.; ignores data files naturally |
| **Opengrep** (`opengrep`) | Cross-language SAST pattern matching (optional container runner tier) | **LGPL-2.1** (unmodified binary) | Paired **strictly** with MIT rule packs (e.g. GitLab `sast-rules` MIT subset); Semgrep Registry/Pro rules excluded |

### Explicitly Excluded / Deferred Tools

- **CodeQL**: Excluded due to licensing terms restricting commercial third-party scanning services.
- **Semgrep Registry / Semgrep Pro rules**: Excluded due to Commons Clause / commercial SaaS restrictions.
- **Customer-configured ESLint / Knip CLI runs**: Excluded from untrusted no-install analysis because loading repository `.eslintrc.*` / `eslint.config.*` / `knip.config.*` executes untrusted JavaScript on the analysis host.
- **axe-core (`MPL-2.0`) & Lighthouse (`Apache-2.0`)**: Deferred to future opt-in live-URL or isolated runtime preview tiers; static tarball analysis reports rendered accessibility and Core Web Vitals honestly as `not_applicable`.
- **Trivy (`Apache-2.0`) & jscpd (`MIT`)**: Deferred to keep container image weight lean on `nexus-debian`; OSV-Scanner covers lockfile CVEs directly.

## 3. Control Plane vs Analysis Plane Architecture (`nexus-debian`)

### Host Constraints Observed on `nexus-debian` (5 December 2026)

- Hardware & OS: Debian GNU/Linux 13 (`trixie`), `x86_64`, 12 CPU cores, 31 GiB RAM (~19 GiB available), Docker 29.5.2 running, `cloudflared` container running.
- Storage constraint: `/var` is at **97% capacity (2.1 GB free)** whereas `/tmp` (`tmpfs`) has **16 GB free**. Containers must mount ephemeral scratch onto `/tmp` (`tmpfs`) and keep `/var/lib/docker` pressure minimal.

### Durable Outbound Pull Design

```
Stripe Payment Link
  -> Cloudflare Worker (`POST /webhook/stripe`)
     - Verifies HMAC-SHA256 signature & idempotently claims `eventId`
     - Creates durable job record in R2/KV (`jobs/{jobId}.json`, state: `queued`)
     - Returns 200 OK immediately

`nexus-debian` Containerised Runner (outbound HTTPS only; zero open inbound ports)
  -> Polls `POST /internal/jobs/claim` (constant-time `RUNNER_AUTH_TOKEN` bearer auth)
  -> Downloads repository tarball with token + size caps, performs traversal-safe extraction to `/tmp`
  -> Runs per-job `--network=none --read-only` sandboxed static tools + OSV lockfile pass
  -> Redacts secret snippets and applies deterministic triage (`confirmed_defect` / `inferred_risk` / `observation`)
  -> Posts normalised assessment JSON to `POST /internal/jobs/{jobId}/complete` (or `/fail`)

Cloudflare Worker (Fulfilment & Secrets Stay Isolated Here)
  -> Validates normalised payload
  -> Generates PDF (`src/report/render.js`) + Markdown backlog (`src/report/backlog.js`)
  -> Stores artefacts in R2 (`reports/{orderId}.pdf`, `backlogs/{orderId}.md`)
  -> Sends buyer email + 7-day signed links via Resend
  -> On permanent failure or exhausted retries: triggers automatic Stripe refund & failure notice
```

### Security & Trust Boundaries

1. **Zero secrets on analysis host**: Stripe keys, Resend API keys, R2 credentials, and download signing keys remain exclusively in Cloudflare Worker secrets.
2. **Prompt-injection defence & LLM opt-in**: Optional external LLM synthesis is disabled by default (`allowExternalLlm: false`). When explicitly enabled in an authorised environment, repository snippets are wrapped in `<untrusted_repository_data>` delimiters, schema-validated to reject invented paths or ungrounded findings, and never override confirmed scanner statuses.
3. **Fail-loud scanner transparency**: A failed, timed-out, or unavailable scanner always emits `status: "failed" | "unavailable"` and forces affected assessment dimensions into `Partial coverage`. It is never reported as zero findings.
