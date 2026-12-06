# Findings pages: query and evidence record

Tracks each evidence-backed resource page published from the 145-repository
audit, so every claim can be traced back to the audit that supports it.
Created 2026-12-06 for AXI-63. First two pages only; do not commission a third
until these two are live and indexed-eligible.

## The audit this is built from

The "145-codebase audit" is Axion's own portfolio review of 3–4 December 2026,
not third-party client code. Source: `Axion-AU/operations`,
`reviews/2026-12-03-portfolio/` (17 files, including `EVIDENCE.md`,
`01-portfolio-assessment.md`, `11-adversarial-review.md`, `ACTIONS.md`), plus
`LOG.md` entries of 2026-12-04 03:05 and 2026-12-05 00:45.

Verified facts used on the pages:

- 145 accessible repositories across 12 GitHub owners, enumerated with
  `gh repo list` on 3 December 2026 (`EVIDENCE.md` §1).
- Roughly 28 are substantive and 6 contain commercial-grade code
  (`README.md`, `01-portfolio-assessment.md` §1.2).
- 18 repositories were examined closely enough to record a specific fault.
  The matrix below is the denominator for the frequency counts.
- "GitHub detects no licence for any repository" across `Axion-AU` and
  `Fusion-Party-Aus`; PoliCRM's MIT file is not detected; `agent-quality`
  declares MIT but has no `LICENSE` file (`01-portfolio-assessment.md` §1.7).
- Nexus ran 276 tests, 149 passed and 127 failed (`EVIDENCE.md` §2).
- A voice app shipped with no STT/TTS dependency and unset Supabase
  environment variables; its website claimed a custom low-latency TTS
  pipeline (`EVIDENCE.md` §2, `01-portfolio-assessment.md` §1.7).
- A media tool's dashboard had no authentication by design; an electoral CRM
  had open registration (first registrant becomes `sys_admin`), no audit log,
  no MFA or rate limiting, and a default Postgres password on an exposed port
  (`01-portfolio-assessment.md` §1.7).
- MunchRun's API, customer app and restaurant dashboard were README-only; the
  shift-exchange repos had no backend, auth or persistence; the JobSpark repo
  was a mock UI (`EVIDENCE.md` §3a, `01-portfolio-assessment.md` §1.4–1.6).

### Fault matrix (18 repositories examined closely)

A fault is counted once per repository only where the audit recorded it
against a command output, file path or live check.

| # | Repository (owner) | No tests | No licence file | Claims > implementation | Auth gap | Mock/empty backend | Failing tests | Unsafe defaults | Unset config |
| ---: | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | PoliCRM (Axion-AU) | | | ✓ | ✓ | | | ✓ | |
| 2 | Encore (Axion-AU) | | ✓ | | ✓ | | | | |
| 3 | agent-quality (finneh4249) | | ✓ | ✓ | | | | | |
| 4 | Engage (Fusion-Party-Aus) | | ✓ | | | | | | |
| 5 | Signal (Fusion-Party-Aus) | | ✓ | | | | | | |
| 6 | Underground CRM (finneh4249) | | | | | | | | |
| 7 | TransportMap (Axion-AU) | | | | | | | | |
| 8 | After the Cut (finneh4249) | | | | | | | | |
| 9 | Forge (finneh4249) | ✓ | | | | | | | |
| 10 | FinnehSpoof (finneh4249) | ✓ | ✓ | ✓ | | | | | |
| 11 | MunchRun (munchrun-app) | | | ✓ | | ✓ | | | |
| 12 | zetto (Axion-AU) | ✓ | | ✓ | | | | | ✓ |
| 13 | Nexus (Axion-AU) | | | ✓ | | | ✓ | | |
| 14 | McShifts (finneh4249) | ✓ | | | ✓ | ✓ | | | |
| 15 | mcshift-swapper (finneh4249) | ✓ | | | ✓ | ✓ | | | |
| 16 | JobSpark (finneh4249) | ✓ | | | | ✓ | | | |
| 17 | Aometry (Aometry) | | ✓ | | | | | | |
| 18 | axion-website (Axion-AU) | ✓ | | | | | | | |
| | **Count** | **7** | **6** | **6** | **4** | **4** | **1** | **1** | **1** |

"Claims > implementation" means the audit recorded a stated capability the code
did not carry (for example a TTS pipeline with no TTS dependency, a platform
with README-only services, or a published package that is not on npm).

Public pages use anonymised descriptions of private repositories and do not
name client or private codebases.

---

## Page 1 — What AI-built codebases get wrong

- **URL:** `/findings/`
- **Target query:** "what do AI generated codebases get wrong"
- **Secondary queries:** "common problems with AI generated code", "AI code quality issues", "what goes wrong with vibe coded apps"
- **Intent:** informational, top of funnel; the reader is deciding whether to trust or inherit an AI-built codebase.
- **Evidence backing:** the audit facts above and the fault matrix. Every count on the page maps to a row in the matrix.
- **Claims and traceability:**
  - 145 repositories, 12 owners, ~28 substantive, 6 commercial-grade → `EVIDENCE.md` §1, `README.md`.
  - 18 examined closely → this document.
  - Counts 7 / 6 / 6 / 4 / 4 / 1 / 1 / 1 → the matrix above, sourced to `01-portfolio-assessment.md` §1.4–1.7 and `EVIDENCE.md` §2–3a.
  - Nexus 127 of 276 tests failing → `EVIDENCE.md` §2.
- **Limits stated on the page:** our own portfolio, not a random sample; many repos are forks, coursework and demos; a fault count is not a market statistic; private names withheld.
- **Internal links:** `/findings/no-tests/`, `/check/`, `/vibe-coding-risks/`, `/#report`, `/teardowns/zetto/`.
- **Structured data:** `Article`, `BreadcrumbList`, `FAQPage`.
- **Canonical:** self-referencing.
- **Indexing:** added to `sitemap.xml`; `robots.txt` already allows all.

## Page 2 — No tests in an AI-built codebase

- **URL:** `/findings/no-tests/`
- **Target query:** "ai generated code no tests"
- **Secondary queries:** "codebase has no tests", "no automated tests risk", "should I add tests to vibe coded app"
- **Intent:** informational with a clear remediation path; the reader has a scan result or a suspicion and wants to know the cost and the fix order.
- **Evidence backing:** Ship Readiness's `no-tests` check (id `no-tests`, high severity, 16 points, `src/analysis.js`); the audit count of 7 of 18 with no test files; Nexus 127 of 276 failing as the "tests exist but do not protect" case.
- **Claims and traceability:**
  - "No test files is a high-severity finding worth 16 points" → `src/analysis.js` `no-tests`.
  - "7 of the 18 repositories examined had no test files" → the matrix above.
  - "The one project with a substantial suite had 127 of 276 tests failing" → Nexus row, `EVIDENCE.md` §2.
  - "A test file does not prove the tests assert anything" → the check's own limitation text in `src/analysis.js`.
- **Limits stated on the page:** presence only; a test script is not a test suite; one large test file can cover more than ten small ones; a custom convention can look like an absence.
- **Internal links:** `/findings/`, `/check/`, `/ai-code-review/`, `/technical-due-diligence/`, `/care/`, `/#report`.
- **Structured data:** `Article`, `BreadcrumbList`, `FAQPage`.
- **Canonical:** self-referencing.
- **Indexing:** added to `sitemap.xml`; `robots.txt` already allows all.

## Publication checklist

Live verification 2026-12-06 (Cloudflare Worker version `64f40b78`, commit
`df8636e` after rebasing onto the funnel-instrumentation commit `d497fb6`).

- [x] Both pages return HTTP 200 on the live domain.
- [x] Both URLs are in `sitemap.xml` with `lastmod` 2026-12-06 (14 URLs total).
- [x] `robots.txt` allows crawling and points at the sitemap (already true).
- [x] Canonical and `og:url` are self-referencing on both pages.
- [x] JSON-LD parses and matches visible content on both pages.
- [x] Internal links resolve: `/check/`, `/findings/`, `/findings/no-tests/`, `/care/`, `/#report`.
- [x] No private repository name or client claim appears on a public page.
- [x] The count on the aggregate page equals the matrix count (7 / 6 / 6 / 4 / 4 / 1 / 1 / 1).

Live URLs:

- <https://shipreadiness.axionventures.com.au/findings/>
- <https://shipreadiness.axionventures.com.au/findings/no-tests/>

## Next, and what not to do yet

The first two pages are shipped. Do not commission a third page until these two
have search impressions and a qualified session, per the issue acceptance rule.
When a third is justified, the next fault class in the ranking is "no licence
file", which needs its own page and the same evidence treatment.

