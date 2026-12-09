# Public Project Research Corpus & Continuous Regression Loop

This document defines how SlopCheck handles optional public GitHub research contributions (`#14`), finding feedback (`#15`), and conversion into regression fixtures without compromising user privacy, repository boundaries, or scoring integrity.

## 1. Strictly Opt-In Collection (`POST /api/corpus-optin`)

- **Default state:** Unchecked. A normal free GitHub scan, local ZIP scan, or published URL check sends **zero** project identifiers or findings to SlopCheck servers.
- **Eligible inputs:** Only canonical public GitHub repositories (`owner/repo` at a pinned commit SHA) when the user explicitly checks the research contribution box.
- **Excluded inputs:** Private repositories, local ZIP archives, and published-app URLs are strictly rejected by `/api/corpus-optin` and never offered for research collection.
- **Collected fields (minimised):**
  - Canonical `owner/repo` identifier and immutable `commitSha`
  - Explicit consent timestamp (`consentedAt`)
  - Non-sensitive ecosystem summary (`languages`, `appType`, `coverageSummary` counts)
  - Never collects user identity, raw files, secrets, or individual findings by default.

## 2. Retention, Deduplication, and Withdrawal

- **Deduplication:** Submissions are deduplicated by `owner/repo@commitSha` so forks/re-submissions do not double-count.
- **Retention:** Metadata records in KV expire after 180 days; durable research index records are bounded and pruned during periodic triage.
- **Withdrawal (`DELETE /api/corpus-optin`):** Every accepted contribution returns a `withdrawalToken`. Callers (or engineering admins via `RUNNER_AUTH_TOKEN`) can withdraw and delete the record immediately via:
  ```
  DELETE /api/corpus-optin?repo=owner/repo&sha=<commitSha>
  Authorization: Bearer <withdrawalToken>
  ```
- **Access & licence check:** Before engineering acquires any contributed public repository for independent review, the repo's public accessibility and licence are verified. If access or licence is revoked or restrictive, acquisition is skipped.

## 3. Finding & Report Feedback (`POST /api/feedback`)

- Free and paid users can report `false_positive`, `legitimate_exception`, `unclear_advice`, `missing_issue`, or `useful_fix` with a live payload preview before sending.
- Feedback is associated with `ruleId`, `ruleVersion`, `findingId`, optional `revision`, and a redacted `evidenceRef` (`<= 160` chars). Raw source files are rejected (`400 raw_source_not_allowed`).
- Feedback records enter `triageStatus: "pending_review"` and **never** automatically alter scores or suppress rules.
- Feedback can be deleted by its submitter via `DELETE /api/feedback/:feedbackId` using the returned `deleteToken`.

## 4. Regression Loop Workflow

1. **Triage:** Engineering reviews queued feedback and stratified corpus samples (`reviewStatus: "queued_for_eligibility"`).
2. **Independent verification:** Confirmed discrepancies (false positives, false negatives, or unclear advice) are reproduced against a pinned revision using native scanners and AST checks.
3. **Minimal fixture extraction:** Distil the pattern into a minimal synthetic or permissively licensed fixture under `test/corpus/` or `test/fixtures/` (never copying proprietary or unredacted secrets).
4. **Shared engine fix & test:** Update the shared scanner/triage module and add a regression test in `test/`, verifying both Free browser and Paid outputs plus a held-out validation set.
5. **Paid report corrections:** Delivered paid reports are immutable per order; verified corrections issue a clearly versioned follow-up deliverable preserving original provenance.
