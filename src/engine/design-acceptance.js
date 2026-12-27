/* Axion design acceptance policy layered over SlopCheck + Impeccable findings.
 *
 * Hard failures under Axion's standards:
 *   - eyebrow/kicker labels above headings (SlopCheck ui-eyebrow-kicker and
 *     Impeccable hero-eyebrow-chip / kicker-above-heading / numbered-section-labels);
 *   - tautological copy (SlopCheck copy-redundant-heading / copy-repeated-messaging);
 *   - any Impeccable slop rule, source or browser, advisory included;
 *   - any non-advisory Impeccable quality warning/error;
 *   - any non-observation SlopCheck finding (commercial assessment parity);
 *   - fail-closed: any requested scanner that reported failed, unavailable,
 *     partial or skipped makes the acceptance fail even when no findings exist.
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

export const FAIL_CLOSED_SCANNER_STATUSES = new Set([
  "failed",
  "unavailable",
  "partial",
  "skipped",
]);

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

export function evaluateDesignAcceptance(findings = [], { scanners = [] } = {}) {
  const failures = [];
  for (const finding of findings) {
    const reason = failureReasonForFinding(finding);
    if (reason) failures.push({ finding, reason });
  }
  const scannerFailures = [];
  for (const scanner of scanners) {
    if (!scanner) continue;
    const status = String(scanner.status || "");
    if (!FAIL_CLOSED_SCANNER_STATUSES.has(status)) continue;
    scannerFailures.push({
      id: String(scanner.id || scanner.tool || "scanner"),
      tool: String(scanner.tool || scanner.id || "scanner"),
      status,
      reason: String(scanner.error || scanner.reason || `scanner reported ${status}`).slice(0, 600),
    });
  }
  const reasons = {};
  for (const { reason } of failures) reasons[reason] = (reasons[reason] || 0) + 1;
  const verdict = failures.length > 0 || scannerFailures.length > 0 ? "fail" : "pass";
  return {
    verdict,
    hardFailureCount: failures.length + scannerFailures.length,
    findingFailureCount: failures.length,
    scannerFailureCount: scannerFailures.length,
    reasons,
    failedRules: [...new Set(failures.map(({ finding }) => finding.ruleId))].sort(),
    scannerFailures,
    failures,
  };
}
