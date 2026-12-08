# Pricing - SlopCheck

Last updated: 2026-12-06
Currency: Australian Dollars (AUD)
Maintained by: Axion Ventures (ABN 31 279 957 127), Melbourne, Australia

## SlopCheck Free

- **Price:** A$0 (ad-supported with zero-cookie contextual placements, no account required)
- **Best for:** Founders, agencies, and engineers inspecting a single public GitHub repository, monorepo, or local private ZIP archive.
- **Scope and limits:** Reads up to 250 prioritised files (3 MB) from a public GitHub repository or up to 500 text files (6 MB) from a local ZIP processed strictly in the browser. Limited to one repository per scan (legitimate monorepos are supported as one).
- **What is included:**
  - Unified four-area assessment (engineering quality, interface design, copywriting, product simplicity and journeys) using the same verdict system as the paid tier (`Fix now`, `Investigate`, `Simplify`, `Working well`, `Partial coverage`, `Not applicable`).
  - Unblurred findings with plain-English explanations, practical consequences, CWE/ASVS references where applicable, clickable evidence links, What Works Well, and copyable coding-agent prompts.
  - Shareable URLs and Markdown summary export for public repositories (public share links disabled automatically for private ZIP uploads).
- **URL:** https://slopcheck.axionventures.com.au/

## SlopCheck (A$79 Comprehensive Assessment)

- **Price:** A$79 one-off (includes Australian GST, no subscription; Stripe promotion codes supported where offered)
- **Best for:** Teams and buyers who want containerised full-tree native scanners and/or combined analysis across multi-repository software systems.
- **Scope and limits:** Supports a single repository (up to 1,500 files / 8 MB) or a connected multi-repository system (up to 10 repositories / 2,500 files / 14 MB across GitHub URLs and/or private ZIP intake archives). Source code and private intakes are wiped immediately after assessment.
- **What is included:**
  - Inference-free project relationship detection and cross-repository analysis (dependency drift, extension/host contract mismatches, API route/method mismatches, shared model drift, auth/CORS inconsistencies, and uneven CI test gates).
  - Isolated Docker scanners (Gitleaks, Opengrep, OSV-Scanner CVEs, TypeScript Compiler AST, Oxlint, dependency-cruiser, Lizard, Impeccable CLI, Vale, Trivy Config, and Ruff).
  - Immediate Stripe payment receipt, followed within 30 to 90 minutes by one SlopCheck delivery email containing three deliverables (and 7-day signed download links):
    1. Consolidated plain-English PDF report with executive verdict, subsystem diagrams, and technical evidence.
    2. Wave 1 to 3 Markdown engineering backlog (`SLOP-01`, `SLOP-02`, ...) with `Blocked by` dependencies, exact repo:file:line links, verification steps, and coding-agent prompts.
    3. Structured JSON evidence bundle.
- **Refund policy:** Immediate explanation and automatic full refund of the paid amount if submitted sources cannot be accessed or assessed. 14-day refund if not delivered as described.
- **Details & pre-check:** https://slopcheck.axionventures.com.au/report/#precheck
- **Checkout URL:** https://slopcheck.axionventures.com.au/report/#purchase
- **Sample output:** https://slopcheck.axionventures.com.au/sample-report/
- **Terms of sale:** https://slopcheck.axionventures.com.au/terms/

## Free GitHub Action (CI)

- **Price:** A$0 (MIT licensed)
- **Setup guide:** https://slopcheck.axionventures.com.au/ci/
- **Repository:** https://github.com/Axion-AU/slopcheck-action
- **What it does:** Runs structural checks on every pull request and updates a single PR comment.

## Boundary Notice

SlopCheck provides deterministic static analysis of source code, configuration, and manifests. It does not execute your application or replace penetration testing or legal advice.
