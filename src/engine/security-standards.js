/* Deterministic CWE and OWASP ASVS reference mapping and OWASP Benchmark
 * scoring utilities. SlopCheck provides heuristic static analysis aligned with
 * published industry taxonomies; this mapping never implies OWASP endorsement,
 * certification, or a comprehensive security audit.
 */

const EXACT_RULE_STANDARDS = {
  "shell-command-injection": { cwe: "CWE-78", cweName: "OS Command Injection", asvs: ["V5.3.8"] },
  "python-command-injection": { cwe: "CWE-78", cweName: "OS Command Injection", asvs: ["V5.3.8"] },
  "unsafe-html": { cwe: "CWE-79", cweName: "Cross-site Scripting (XSS)", asvs: ["V5.3.3"] },
  "python-xss": { cwe: "CWE-79", cweName: "Cross-site Scripting (XSS)", asvs: ["V5.3.3"] },
  "unvalidated-manifest-path": { cwe: "CWE-22", cweName: "Path Traversal", asvs: ["V12.3.1"] },
  "path-traversal": { cwe: "CWE-22", cweName: "Path Traversal", asvs: ["V12.3.1"] },
  "python-path-traversal": { cwe: "CWE-22", cweName: "Path Traversal", asvs: ["V12.3.1"] },
  "sql-injection": { cwe: "CWE-89", cweName: "SQL Injection", asvs: ["V5.3.4"] },
  "python-sql-injection": { cwe: "CWE-89", cweName: "SQL Injection", asvs: ["V5.3.4"] },
  "code-injection": { cwe: "CWE-94", cweName: "Improper Control of Generation of Code", asvs: ["V5.2.4"] },
  "python-code-injection": { cwe: "CWE-94", cweName: "Improper Control of Generation of Code", asvs: ["V5.2.4"] },
  "weak-hash": { cwe: "CWE-328", cweName: "Use of Weak Hash", asvs: ["V6.2.2"] },
  "python-weak-hash": { cwe: "CWE-328", cweName: "Use of Weak Hash", asvs: ["V6.2.2"] },
  "python-weak-random": { cwe: "CWE-330", cweName: "Use of Insufficiently Random Values", asvs: ["V6.3.1"] },
  "python-unsafe-deserialization": { cwe: "CWE-502", cweName: "Deserialization of Untrusted Data", asvs: ["V5.5.3"] },
  "open-redirect": { cwe: "CWE-601", cweName: "URL Redirection to Untrusted Site", asvs: ["V5.1.5"] },
  "python-open-redirect": { cwe: "CWE-601", cweName: "URL Redirection to Untrusted Site", asvs: ["V5.1.5"] },
  "python-insecure-cookie": { cwe: "CWE-614", cweName: "Sensitive Cookie in HTTPS Session Without Secure Attribute", asvs: ["V3.4.1"] },
  "hardcoded-fallback-credential": { cwe: "CWE-798", cweName: "Use of Hard-coded Credentials", asvs: ["V2.6.2", "V2.10.4"] },
  "secret-pattern": { cwe: "CWE-798", cweName: "Use of Hard-coded Credentials", asvs: ["V2.10.4"] },
  "python-hardcoded-credential": { cwe: "CWE-798", cweName: "Use of Hard-coded Credentials", asvs: ["V2.10.4"] },
  "ssrf": { cwe: "CWE-918", cweName: "Server-Side Request Forgery (SSRF)", asvs: ["V5.2.6"] },
  "python-ssrf": { cwe: "CWE-918", cweName: "Server-Side Request Forgery (SSRF)", asvs: ["V5.2.6"] },
  "committed-env": { cwe: "CWE-312", cweName: "Cleartext Storage of Sensitive Information", asvs: ["V14.1.1"] },
  "system-auth-inconsistency": { cwe: "CWE-942", cweName: "Permissive Cross-domain Policy with Untrusted Domains", asvs: ["V14.5.3"] },
  "strong-copyleft-prod": { cwe: "CWE-1395", cweName: "Dependency on Vulnerable or Restricted Third-Party Component", asvs: ["V14.2.1"] },
};

export function standardsForRule(ruleId, toolName = "") {
  if (EXACT_RULE_STANDARDS[ruleId]) return EXACT_RULE_STANDARDS[ruleId];
  const r = String(ruleId || "").toLowerCase();
  const t = String(toolName || "").toLowerCase();
  if (t === "osv-scanner") return { cwe: "CWE-1395", cweName: "Vulnerable Third-Party Component", asvs: ["V14.2.1"] };
  if (t === "gitleaks" || /secret|token|api[-_]?key|credential|password/.test(r)) {
    return { cwe: "CWE-798", cweName: "Use of Hard-coded Credentials", asvs: ["V2.10.4"] };
  }
  if (/sqli|sql[-_]?injection|s608/.test(r)) return { cwe: "CWE-89", cweName: "SQL Injection", asvs: ["V5.3.4"] };
  if (/xss|innerhtml|dangerously/.test(r)) return { cwe: "CWE-79", cweName: "Cross-site Scripting (XSS)", asvs: ["V5.3.3"] };
  if (/cmd|exec|command|subprocess|shell|s603|s607/.test(r)) return { cwe: "CWE-78", cweName: "OS Command Injection", asvs: ["V5.3.8"] };
  if (/travers|path[-_]?join/.test(r)) return { cwe: "CWE-22", cweName: "Path Traversal", asvs: ["V12.3.1"] };
  return null;
}

/**
 * Standard OWASP Benchmark confusion-matrix scoring:
 *   TPR = TP / (TP + FN)
 *   FPR = FP / (FP + TN)
 *   Youden Index = TPR - FPR
 */
export function computeOwaspMetrics({ tp = 0, fp = 0, fn = 0, tn = 0 } = {}) {
  const positives = tp + fn;
  const negatives = fp + tn;
  const tpr = positives > 0 ? tp / positives : 0;
  const fpr = negatives > 0 ? fp / negatives : 0;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tpr;
  const youdenIndex = tpr - fpr;
  return {
    tp,
    fp,
    fn,
    tn,
    tpr: Number(tpr.toFixed(4)),
    fpr: Number(fpr.toFixed(4)),
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    youdenIndex: Number(youdenIndex.toFixed(4)),
  };
}
