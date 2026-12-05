# Pricing - Slopcheck

Last updated: 2026-12-05
Currency: Australian Dollars (AUD)
Maintained by: Axion Ventures (ABN 31 279 957 127), Melbourne, Australia

## Free Browser Scan

- **Price:** A$0 (free, no account required)
- **Best for:** Quick first pass on a public GitHub repository before quoting maintenance or inheriting a codebase.
- **Scope and limits:** Reads the file tree and up to 40 sampled files (80 KB per file, 600 KB total) on the default branch through GitHub's public API. Limited to 60 unauthenticated GitHub API requests per hour per IP address (2 requests per scan).
- **What is included:**
  - 11 structural checks (missing or sparse tests, TypeScript suppressions and `as any`, `strict` off, committed `.env` files, key-shaped literals, committed build folders, missing or mixed lockfiles, `innerHTML`/`eval` patterns, files over 900 lines).
  - Weighted score (0 to 100) and ordinal risk grade.
  - Clickable GitHub file links, confidence level, and scope note on every finding.
  - Shareable scan URL, copyable plain-text summary, and printable report view.
- **URL:** https://slopcheck.axionventures.com.au/

## Automated Full-Tree Report and Engineering Ticket Backlog

- **Price:** A$79 one-off (includes Australian GST, no subscription)
- **Best for:** Agency principals, technical leads, and founders who need a forwardable client report plus an ordered backlog for an engineer or coding agent.
- **Scope and limits:** Downloads the public repository tarball and analyses up to 1,500 text files (256 KB per file, 8 MB total text, 40 MB compressed archive cap). Source code is discarded after build.
- **What is included:**
  - All 11 structural checks executed across the complete tree rather than a 40-file sample.
  - Module architecture and seam analysis: static import cycles, high fan-in hotspots, thin wrappers, oversized modules (>= 400 lines), and scattered external SDK/HTTP calls.
  - Engineering verification audit: GitHub Actions CI gates, pre-commit hooks, untested critical paths, and production versus test TypeScript escapes.
  - Design, copy, and growth surface checks: static UI tells, inconsistent navigation/footer chrome across pages, AI copy patterns, and SEO/AI readiness (canonicals, JSON-LD, `sitemap.xml`, `llms.txt`).
  - Dependency and licence inventory across `package.json`, `package-lock.json`, `pnpm-lock.yaml`, and `yarn.lock`, flagging strong copyleft production packages, wildcard ranges, and undeclared project licences.
  - Two delivered files by email (and 7-day signed download links):
    1. Client-ready PDF report with a 1-page forwardable executive summary and posture guidance.
    2. Standalone Wave 1 to 3 Markdown engineering ticket backlog (`SLOP-01`, `SLOP-02`, ...) with `Blocked by` dependencies, effort ranges, file evidence, acceptance criteria, and coding-agent prompts.
- **Refund policy:** Automatic full refund if the repository is private, missing, or cannot be read. 14-day refund if the report is not delivered as described.
- **Details page:** https://slopcheck.axionventures.com.au/report/
- **Checkout URL:** https://slopcheck.axionventures.com.au/report/#purchase
- **Sample output:** https://slopcheck.axionventures.com.au/sample-report/
- **Terms of sale:** https://slopcheck.axionventures.com.au/terms/

## Human Review (Optional Add-On)

- **Price:** A$490 one-off (invoiced in advance, no subscription)
- **Best for:** Private repositories or pre-acquisition reviews that need manual verification of runtime behaviour, auth boundaries, and architecture.
- **What is included:**
  - Manual codebase inspection by an engineer verifying automated findings.
  - Review of architecture and operational risks that static analysis cannot see.
  - Written one-page plain-English memo with one revision included, using read-only repository access with no call required.
- **Enquiry email:** hello@axionventures.com.au

## Free GitHub Action (CI)

- **Price:** A$0 (MIT licensed)
- **Setup guide:** https://slopcheck.axionventures.com.au/ci/
- **Repository:** https://github.com/Axion-AU/slopcheck-action
- **What it does:** Runs the 11 Slopcheck checks on every pull request and updates a single PR comment with score and findings.

## Boundary Notice

Slopcheck is deterministic static analysis of source and configuration text. It is not a security audit, penetration test, legal advice, or guarantee of production readiness.
