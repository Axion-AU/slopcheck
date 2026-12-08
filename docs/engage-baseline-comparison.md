# `Fusion-Party-Aus/Engage` Baseline (v2) vs Reassessed (v3.1 Docker M1) Comparison

This comparison documents the exact difference between the original v2 heuristic engine ([`.tmp/fusion-party-aus-engage-backlog.md`](../.tmp/fusion-party-aus-engage-backlog.md)) and the containerised multi-tool v3.1.0 assessment executed inside hardened `slopcheck-runner:m1` ([`.tmp/docker-engage-backlog.md`](../.tmp/docker-engage-backlog.md), [`.tmp/docker-engage-metrics.json`](../.tmp/docker-engage-metrics.json), [`.tmp/docker-engage.pdf`](../.tmp/docker-engage.pdf)) against `Fusion-Party-Aus/Engage` (`617 of 672` files read, `22,838 ms` wall time).

## Summary Metrics

| Metric | Baseline (v2) | Reassessed (v3.1 Docker M1) | Change |
|---|---:|---:|---|
| Repository classification | None (generic heuristic only) | `civic-governance-app` (Astro, TypeScript, JS, CSS, Python; `pnpm`) | Context-aware classification active |
| TypeScript strictness resolution | Reported `strict: false` (`SLOP-04`) | `effectiveStrict: true` (inherited via `astro/tsconfigs/strict`) | False positive eliminated |
| Total backlog tickets | 15 (`SLOP-01` through `SLOP-15`) | 8 (`SLOP-01` through `SLOP-08`: 2 `remediation`, 6 `investigation`) | -47% ticket noise; zero false rotation tickets |
| Total estimated effort | 47-160 hours | 16-64 hours | -60% to -66% wasted effort |
| Wave 1 secret-rotation false positive | `SLOP-01` ("Rotate exposed credentials and purge them from git history", high) | `0` confirmed secrets (`MemberOnboarding.tsx:48` downgraded by `secret-adjudicator.js` to `observation` in Appendix E) | Destructive `generic-api-key` false positive eliminated |
| Container & Python security | Not checked | `trivy-config` `DS-0002` (`docker/mongo.Dockerfile` root user -> `SLOP-01`) & `ruff` `S603/S607` (`scripts/test-coolify-poll.py:40,42` -> `SLOP-04`) | Net new real findings |
| Dependency vulnerabilities | Not checked | 3 OSV advisories surfaced (`@astrojs/node@11.1.9`, `astro@7.4.2`: `GHSA-r3h5-4585-7x3w`, `GHSA-mh32-jxcr-mh9f` -> `SLOP-02`) | Net new real finding |
| SAST & static correctness | Regex HTML/eval only | `opengrep 2.1.0` (`331` MIT rules -> 6 production matches in `SLOP-03`), `oxlint 1.96.0` across 463 files | Verified real findings |
| Scanner coverage transparency | None | Explicit `Appendix B: Scanner coverage and timing` table showing all 9 scanners `ok` | Complete provenance |

## Eliminated Baseline False Positives

| Baseline Ticket | Root Cause in v2 | Resolution in v3.1 (General Rule, Zero Repo Hardcoding) |
|---|---|---|
| `SLOP-01` (high): Rotate & `git filter-repo` purge test tokens + `MemberOnboarding.tsx:48` (`generic-api-key`) | Regex secret detector lacked entropy & AST dataflow usage context, flagging tests and `PASSKEY_NUDGE_DISMISSED_KEY = 'engage.passkeyNudgeDismissed'` in `sessionStorage`. | `gitleaks 8.30.1` + repo-relative role triage downgraded 6 test/example hits, and `secret-adjudicator.js` AST usage tracing downgraded `MemberOnboarding.tsx:48` cleanly to `observation` (logged in Appendix E). |
| `SLOP-02` (medium): `innerHTML`/eval in `scripts/security-perimeter-browser.mjs` | Treated a browser Playwright security verification script (`verification-script`) as a production XSS sink. | AST `.innerHTML`/`.outerHTML` and Oxlint/Opengrep checks exclude `test` and `verification-script` harnesses from production defect status. |
| `SLOP-04` (medium): Enable TypeScript strict mode (`tsconfig.json`) | Checked only direct JSON properties and missed `"extends": "astro/tsconfigs/strict"`. | `resolveTsConfig()` resolves local `extends` chains and known framework presets (`astro/tsconfigs/strict` -> `effectiveStrict: true`). `SLOP-07` instead audits 62 real production `as any` / `@ts-*` escapes. |
| `SLOP-05` (medium): Break 5 circular chains (`src/lib/types.ts <-> src/lib/rbac.ts`) | Regex import parser failed to ignore TypeScript `import type` / `export type` compile-time-only edges. | `ts-ast` inspects AST `isRuntimeImportClause()` and `dependency-cruiser 18.9.0` confirms `0` runtime cycles. |
| `SLOP-06`, `SLOP-07` (`fetch` / `process.env` adapters) and `SLOP-10` (delete thin pass-through wrappers such as `src/pages/api/email/webhook.ts`, `unsubscribe.ts`, `src/pages/api/policies/*.ts`) | Structural heuristics flagged Astro framework API route entrypoints (`src/pages/api/*`) as "thin pass-through wrappers". | `classifyFileRole()` identifies 75 Astro/framework route & middleware files as `framework-entrypoint`, suppressing misplaced wrapper-deletion advice. |
| `SLOP-12` (add licence & `GLOSSARY.md`) & `SLOP-14` (copy tells in `README.md` / admin TSX) | Generic SaaS handover and marketing prose rules applied regardless of repository intent. | `optional_improvement` items stay out of actionable remediation (`Fix now`) and group cleanly into `Improve later`. |
| `SLOP-15` (medium): Add JSON-LD `Product`/`Offers` pricing metadata, canonical links, `llms.txt`, `pricing.md` on `docs/member-lifecycle/verification-approved.html` | Treated email/documentation HTML templates as public commercial SaaS landing pages needing `/pricing.md` and `Offer` schemas. | `classifyRepository()` classifies Engage as `civic-governance-app` and `docs/member-lifecycle/verification-approved.html` as `docs-template`, skipping `commercialSeoDiscovery` while keeping real `jsx-a11y` findings (`SLOP-08`). |

## Real Issues Surfaced in v3.1 (Docker M1)

1. **Container non-root user (`SLOP-01`, remediation, `trivy-config`):** `docker/mongo.Dockerfile` triggers `DS-0002` (image user `'root'`).
2. **Dependency vulnerabilities (`SLOP-02`, remediation, `osv-scanner`):** 3 CVEs in `pnpm-lock.yaml` affecting `@astrojs/node@11.1.9` and `astro@7.4.2` (`GHSA-r3h5-4585-7x3w`, `GHSA-mh32-jxcr-mh9f`).
3. **SAST patterns (`SLOP-03`, investigation, `opengrep`):** 6 non-test matches (constant-time comparison rule in `src/components/PlatformSettings.tsx:636,641`; non-literal `RegExp` in `src/lib/collaboration.ts:1206`, `src/lib/proposal-register.ts:338,354`, `src/lib/public-proposals.ts:253`).
4. **Python subprocess security (`SLOP-04`, investigation, `ruff`):** `S603` / `S607` in `scripts/test-coolify-poll.py:40,42`.
5. **Function complexity (`SLOP-06`, investigation, `lizard`):** Measured `2,854` functions and isolated genuine complex handlers (`saveProposal` CCN `156`, `ratify.ts` `POST` CCN `85`, `ProposalBallot` CCN `75`, `listMemberActivityStream` CCN `66`, `saveMember` CCN `63`).

## Scanner Execution Coverage (`docker-engage`)

| Scanner | Version | Status | Wall Time | Findings |
|---|---|---|---:|---:|
| `typescript-ast` | `5.8.3` | `ok` | `794 ms` | `206` |
| `gitleaks` | `8.30.1` | `ok` | `5,497 ms` | `7` (`0` confirmed production secrets) |
| `opengrep` | `2.1.0` | `ok` (`gitlab-sast-rules-mit@v2.10.2`, `331` files) | `20,496 ms` | `12` |
| `osv-scanner` | `2.7.1` | `ok` | `2,697 ms` | `3` |
| `oxlint` | `1.96.0` | `ok` (`463` files scanned) | `913 ms` | `200` |
| `dependency-cruiser` | `18.9.0` | `ok` | `3,820 ms` | `0` |
| `lizard` | `1.26.1` | `ok` (`2,854` functions) | `21,320 ms` | `25` |
| `trivy-config` | `0.77.0` | `ok` | `5,811 ms` | `3` |
| `ruff` | `0.17.6` | `ok` | `92 ms` | `4` |
