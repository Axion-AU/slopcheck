/* Axion design acceptance policy layered over SlopCheck + Impeccable findings.
 *
 * Hard failures under Axion's standards:
 *   - eyebrow/kicker labels above headings (SlopCheck ui-eyebrow-kicker and
 *     Impeccable hero-eyebrow-chip / kicker-above-heading / numbered-section-labels);
 *   - tautological copy (SlopCheck copy-redundant-heading / copy-repeated-messaging);
 *   - any Impeccable slop rule, source or browser, advisory included;
 *   - any non-advisory Impeccable quality warning/error;
 *   - any non-observation SlopCheck finding (commercial assessment parity).
 */

export const EYEBROW_RULES = new Set([
  "ui-eyebrow-kicker",
  "hero-eyebrow-chip",
  "kicker-above-heading",
  "numbered-section-labels",
]);

export const TAUTOLOGICAL_COPY_RULES = new Set([
  "copy-redundant-heading",
  "copy-repeated-messaging",
]);

export const HARD_FAILURE_RULES = new Set([...EYEBROW_RULES, ...TAUTOLOGICAL_COPY_RULES]);

export function failureReasonForFinding(finding) {
  if (!finding) return null;
  const rule = String(finding.ruleId || "");
  if (EYEBROW_RULES.has(rule)) return "eyebrow";
  if (TAUTOLOGICAL_COPY_RULES.has(rule)) return "tautological-copy";
  if (rule === "overused-font" && finding.classification === "observation") return null;

  const category = finding.category
    ?? finding.evidence?.design?.impeccable?.category
    ?? null;
  const advisory = finding.advisory
    ?? finding.evidence?.design?.impeccable?.advisory
    ?? false;
  if (category === "slop") return "impeccable-slop";
  if (category === "quality") return advisory === true ? null : "impeccable-quality";

  const classification = String(finding.classification || "");
  if (classification && classification !== "observation") {
    return "slopcheck-finding";
  }
  return null;
}

export function evaluateDesignAcceptance(findings = []) {
  const failures = [];
  for (const finding of findings) {
    const reason = failureReasonForFinding(finding);
    if (reason) failures.push({ finding, reason });
  }
  const reasons = {};
  for (const { reason } of failures) reasons[reason] = (reasons[reason] || 0) + 1;
  return {
    verdict: failures.length > 0 ? "fail" : "pass",
    hardFailureCount: failures.length,
    reasons,
    failedRules: [...new Set(failures.map(({ finding }) => finding.ruleId))].sort(),
    failures,
  };
}
