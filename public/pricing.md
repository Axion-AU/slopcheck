# Pricing - Slopcheck

Last updated: 2026-12-06
Currency: Australian Dollars (AUD)
Maintained by: Axion Ventures (ABN 31 279 957 127), Melbourne, Australia

## Free Browser Scan

- **Price:** A$0 (free, no account required)
- **Best for:** Quick first check on a public GitHub repository before scoping work or inheriting a build.
- **Scope and limits:** Reads the file tree and up to 40 sampled files (80 KB per file, 600 KB total) on the default branch through GitHub's public API. Limited to 60 unauthenticated GitHub API requests per hour per IP address (2 requests per scan).
- **What is included:**
  - 11 structural checks (missing or sparse tests, TypeScript suppressions and `as any`, `strict` off, committed `.env` files, key-shaped literals, committed build folders, missing or mixed lockfiles, `innerHTML`/`eval` patterns, files over 900 lines).
  - Structural risk index (0 to 100, lower is better; 0 = lowest checked risk) and ordinal risk band.
  - Clickable GitHub file links, confidence level, and scope note on every finding.
  - Shareable scan URL, copyable plain-text summary, and printable report view.
- **URL:** https://slopcheck.axionventures.com.au/

## Automated Full-Tree Assessment and Ticket Backlog

- **Price:** A$79 one-off (includes Australian GST, no subscription)
- **Best for:** Founders, agencies, and technical leads who want an independent plain-English assessment plus an actionable backlog for engineers or coding agents.
- **Scope and limits:** Downloads the public repository at a pinned commit and analyses up to 1,500 text files (256 KB per file, 8 MB total text, 40 MB compressed archive cap) inside an isolated read-only container. Temporary source code is deleted immediately after analysis.
- **What is included:**
  - Four complementary assessment areas: engineering quality, interface design, copywriting, and product simplicity and user journeys.
  - Established static analysis across TypeScript AST, Gitleaks, Opengrep, OSV-Scanner, Oxlint, dependency-cruiser, Lizard, Impeccable, Vale, Trivy Config, and Ruff where applicable.
  - Purposeful-inclusion review distinguishing confirmed issues and justified simplifications from intentional trade-offs that should remain unchanged.
  - Immediate order confirmation email, followed within 30 to 90 minutes by three deliverables (plus 7-day signed download links):
    1. Plain-English PDF report with an executive verdict, diagrams, and technical evidence.
    2. Wave 1 to 3 Markdown engineering backlog (`SLOP-01`, `SLOP-02`, ...) with `Blocked by` dependencies, exact file links, verification checks, and coding-agent prompts.
    3. Structured JSON evidence file recording the pinned commit, scanner execution statuses, and findings.
- **Refund policy:** Immediate explanation and automatic full refund if the repository is missing, private, or cannot be assessed. 14-day refund if not delivered as described.
- **Details page:** https://slopcheck.axionventures.com.au/report/
- **Checkout URL:** https://slopcheck.axionventures.com.au/report/#purchase
- **Sample output:** https://slopcheck.axionventures.com.au/sample-report/
- **Terms of sale:** https://slopcheck.axionventures.com.au/terms/

## Free GitHub Action (CI)

- **Price:** A$0 (MIT licensed)
- **Setup guide:** https://slopcheck.axionventures.com.au/ci/
- **Repository:** https://github.com/Axion-AU/slopcheck-action
- **What it does:** Runs the 11 Slopcheck checks on every pull request and updates a single PR comment with risk index and findings.

## Boundary Notice

Slopcheck is deterministic static analysis of source text, interface assets, and configuration. It does not execute your application or replace manual runtime security testing or penetration testing.
