# SlopCheck Continuous Learning Workflow

Every manual SlopCheck (especially Ethan's) must improve the product, not
just fix one page. This is the loop, in order. No step may be skipped by
claiming completion — each produces an artefact.

## The loop

1. **Capture.** The observation becomes a labelled fixture *before* any fix:
   snapshot the offending HTML/CSS into `test/corpus/design-slop/`
   (ethan-<date>/), add a manifest case with `expectRules` / `expectAbsent`,
   source + observer + date. Benchmark criticisms are permanent; snapshots
   are never edited to make tests pass (remediated versions are new cases).
2. **Classify.** Assign the taxonomy class: objective defect / contextual
   deficiency / recognisable AI convention / subjective preference
   (`docs/design-slop-taxonomy.md`). Subjective preferences are recorded,
   not gated.
3. **Evaluate existing detection.** Run ui-design + impeccable scanners on
   the fixture (`scripts/design-scan.mjs`). Record hit/miss per rule.
   A miss is a detector gap, not a reviewer gap.
4. **Generalise.** Write the rule against the underlying pattern, including
   substitution vectors (other orientation, property, pseudo-element,
   SVG, utility class, renamed class, inline style). Add adversarial
   fixtures and at least one legitimate-exception fixture per new rule.
5. **Test.** `node scripts/eval-design-corpus.mjs` — per-rule precision/
   recall on train; held-out reported separately and never tuned against.
   Thresholds: precision ≥0.80 and recall ≥0.80 per tracked rule before a
   rule may gate Axion's own pipeline. Full suite: `node --test test/*.test.js`.
6. **Propagate.** (a) SlopCheck repo: merge + deploy (`npm run build &&
   wrangler deploy`) so the commercial offering improves; (b) Axion pipeline:
   bump the registry pin (`design-engineering/registry/refresh_registry.py`)
   and confirm the gate invokes the new rule; (c) log in axion-ops LOG.md
   with corpus metrics before/after.
7. **Regression.** The fixture set only grows. Held-out set is refreshed
   periodically with cases written *after* rules are tuned, from different
   industries/genres, to measure generalisation honestly.

## Customer feedback path (existing, separate)

`/api/feedback` (false positives/negatives from paying users) already
exists with redaction + triage (`test/feedback-corpus.test.js`). Triaged
customer findings enter this same corpus as labelled cases with source
`customer-feedback:<id>`; they follow steps 3–7 identically.

## Anti-overfitting rules

- Rules key on visual/copy patterns, never on the specific business,
  wording, or colours of the originating example.
- Every rule ships with an exception fixture (breadcrumb, tab indicator,
  blockquote, table rule…) proving the legitimate use still passes.
- Semantic findings that cannot be detected deterministically (invented
  wordmark vs photo logo, register/formality) go to the critique checklist
  and are labelled as such — never faked with a brittle regex.
- Precision matters as much as recall: a detector that flags everything
  teaches authors to ignore it. Exceptions are first-class.

## Blandness guard (2026-12-14)

Remediation changes are reviewed on the positive axis too: removing a
flagged treatment without a deliberate replacement is an incomplete fix.
Record in the project notes what was removed, what replaced it, and why
the replacement is business-specific. Corpus `bland-clean` fixture keeps
the failure mode visible: detector-clean ≠ good. Reviewers score the
five positive dimensions; a mean below the gate threshold is a FIX even
with zero detector findings.
