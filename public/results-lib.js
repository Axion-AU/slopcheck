/* Pure view-model helpers for the v4.0.0 free scanner results experience.
 * No DOM, no browser globals and no node:* imports: these helpers are shared
 * by the browser view and the Node unit tests.
 */

export const VERDICTS = Object.freeze({
  FIX_NOW: "Fix now",
  INVESTIGATE: "Investigate",
  SIMPLIFY: "Simplify",
  WORKING_WELL: "Working well",
  PARTIAL_COVERAGE: "Partial coverage",
  NOT_APPLICABLE: "Not applicable",
});

export const VERDICT_VOCABULARY = Object.freeze(Object.values(VERDICTS));

export const AREA_FILTERS = Object.freeze([
  { id: "all", label: "All" },
  { id: "engineering", label: "Engineering" },
  { id: "design", label: "Design" },
  { id: "copywriting", label: "Copy" },
  { id: "product", label: "Product" },
]);

export const CONTAINER_TOOLS = Object.freeze([
  "Gitleaks",
  "OSV-Scanner (live CVE check)",
  "Opengrep",
  "TypeScript AST",
  "dependency-cruiser",
  "Impeccable CLI",
  "Vale",
  "Multi-page PDF",
  "Wave 1-3 Markdown backlog",
]);

const DIMENSION_TO_AREA = Object.freeze({
  secrets_security: "engineering",
  type_correctness: "engineering",
  architecture_complexity: "engineering",
  dependencies_licences: "engineering",
  testing_ci: "engineering",
  interface_design: "design",
  web_surfaces: "design",
  copywriting: "copywriting",
  product_journeys: "product",
});

export const HISTORY_KEY = "slopcheck.recentScans";
export const HISTORY_OPT_IN_KEY = "slopcheck.history.enabled";

export function copyText(value, fallback = "") {
  if (value === null || value === undefined) return fallback;
  const text = String(value)
    .replace(/\s*[\u2014\u2013]\s*/g, ", ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return text || fallback;
}

export function normaliseVerdict(status) {
  const value = copyText(status);
  if (!value) return VERDICTS.INVESTIGATE;
  if (/^fix now/i.test(value)) return VERDICTS.FIX_NOW;
  if (/^investigate/i.test(value)) return VERDICTS.INVESTIGATE;
  if (/^simplify/i.test(value)) return VERDICTS.SIMPLIFY;
  if (/not applicable/i.test(value)) return VERDICTS.NOT_APPLICABLE;
  if (/partial coverage/i.test(value)) return VERDICTS.PARTIAL_COVERAGE;
  if (/working well|keep as is/i.test(value)) return VERDICTS.WORKING_WELL;
  if (/improve later|optional/i.test(value)) return VERDICTS.INVESTIGATE;
  return VERDICTS.INVESTIGATE;
}

export function verdictForClassification(classification) {
  const value = copyText(classification).toLowerCase();
  if (value === "confirmed_defect") return VERDICTS.FIX_NOW;
  if (value === "recommended_simplification") return VERDICTS.SIMPLIFY;
  return VERDICTS.INVESTIGATE;
}

export function areaForDimension(dimension) {
  return DIMENSION_TO_AREA[dimension] || "engineering";
}

export function evidenceUrl(owner, repo, branch, path, startLine, endLine) {
  if (!path) return "";
  const safePath = String(path).split("/").map(encodeURIComponent).join("/");
  const safeBranch = String(branch || "HEAD").split("/").map(encodeURIComponent).join("/");
  const line = startLine ? `#L${Number(startLine)}${endLine && endLine !== startLine ? `-L${Number(endLine)}` : ""}` : "";
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${safeBranch}/${safePath}${line}`;
}

export function promptForFinding({ repoFullName, title, explanation, consequence, remediation, evidence, verdict }) {
  const repo = copyText(repoFullName, "this repository");
  const lines = [
    `Review this SlopCheck finding in ${repo}: ${copyText(title, "Untitled finding")}.`,
    verdict ? `Verdict: ${verdict}.` : "",
    evidence ? `Evidence: ${evidence}.` : "",
    explanation ? `What it means: ${copyText(explanation)}` : "",
    consequence ? `Why it matters: ${copyText(consequence)}` : "",
    remediation ? `Suggested change: ${copyText(remediation)}` : "",
    "Confirm the evidence against the current code, then make the smallest safe change. Keep working features, sign-in, consent and safeguards intact, run the existing checks after each change, and report what passed and what still needs a decision.",
  ];
  return lines.filter(Boolean).join("\n");
}

export function buildAreaCards(assessment) {
  const areas = Array.isArray(assessment && assessment.areas) ? assessment.areas : [];
  return areas.map((area) => ({
    id: copyText(area && area.id, "unknown"),
    label: copyText(area && area.label, "Assessment area"),
    verdict: normaliseVerdict(area && area.status),
    statusNote: copyText(area && area.status),
    applicable: !(area && area.applicable === false),
    counts: {
      fixNow: Number(area && area.confirmedCount) || 0,
      investigate: Number(area && area.inferredCount) || 0,
      simplify: Number(area && area.simplificationCount) || 0,
    },
  }));
}

function scopeLimitFor(item, assessment) {
  const criteria = item.evidence && item.evidence.verificationCriteria;
  const own = Array.isArray(criteria) && criteria.length ? copyText(criteria[0]) : "";
  const gaps = Array.isArray(assessment && assessment.coverageGaps) ? assessment.coverageGaps : [];
  const gap = gaps.find((entry) => entry && entry.dimension === item.dimension);
  const gapText = gap ? copyText(gap.tool) : "";
  const parts = [own];
  if (gapText) parts.push(`${gapText} was not run in the browser sample.`);
  return parts.filter(Boolean).join(" ") || "Browser scan covers a prioritised sample of public files; container-only tools were not run.";
}

export function buildFindings(assessment, backlog, { repoFullName = "", branch = "HEAD" } = {}) {
  const items = Array.isArray(assessment && assessment.items)
    ? assessment.items.filter((item) => item && item.triage && item.triage.status !== "suppressed")
    : [];
  const [owner = "", repo = ""] = String(repoFullName).split("/");
  const tickets = Array.isArray(backlog && backlog.tickets) ? backlog.tickets : [];

  return items.map((item) => {
    const evidence = item.evidence || {};
    const area = areaForDimension(item.dimension);
    const verdict = verdictForClassification(item.classification);
    const line = item.startLine ? (item.endLine && item.endLine !== item.startLine
      ? `${item.startLine}-${item.endLine}` : String(item.startLine)) : "";
    const location = item.path ? `${item.path}${line ? `:${line}` : ""}` : "repository tree";
    const url = item.path ? evidenceUrl(owner, repo, branch, item.path, item.startLine, item.endLine) : "";
    const related = Array.isArray(evidence.related) ? evidence.related : [];
    const evidenceList = [];
    if (url) evidenceList.push({ label: location, url });
    for (const rel of related) {
      const relPath = typeof rel === "string" ? rel : rel && rel.path;
      if (!relPath) continue;
      evidenceList.push({
        label: relPath,
        url: evidenceUrl(owner, repo, branch, relPath, rel.startLine, rel.endLine),
      });
    }
    const ticket = tickets.find((entry) => Array.isArray(entry.evidenceIds) && entry.evidenceIds.includes(item.id))
      || tickets.find((entry) => Array.isArray(entry.evidence) && entry.evidence.includes(item.path) && item.path);

    const explanation = copyText(evidence.detail || item.summary, "No further detail recorded.");
    const consequence = copyText(evidence.consequence, "The practical impact should be checked against how you use this code.");
    const remediation = copyText(evidence.recommendedAction || (ticket && (ticket.whatToChange || ticket.action)), "Confirm this finding, then decide the smallest safe change.");

    return {
      id: copyText(item.id, `finding-${evidenceList.length}`),
      title: copyText(item.title, "Untitled finding"),
      area,
      verdict,
      classification: copyText(item.classification),
      severity: copyText(item.severity, "medium"),
      confidence: copyText(item.confidence, "unknown"),
      explanation,
      consequence,
      remediation,
      scopeLimit: scopeLimitFor(item, assessment),
      evidence: evidenceList,
      agentPrompt: copyText(ticket && ticket.agentPrompt) || promptForFinding({
        repoFullName, title: item.title, explanation, consequence, remediation,
        evidence: location, verdict,
      }),
    };
  });
}

export function filterFindings(findings, area) {
  if (!area || area === "all") return [...findings];
  return findings.filter((finding) => finding.area === area);
}

export function buildWorkingWell(assessment, executive) {
  const fromTriage = Array.isArray(assessment && assessment.workingWell) ? assessment.workingWell : [];
  const fromExecutive = Array.isArray(executive && executive.keep) ? executive.keep : [];
  return [...new Set([...fromTriage, ...fromExecutive].map((note) => copyText(note)).filter(Boolean))];
}

export function buildUpgradePanel(tree, sampledPaths = []) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const sampled = new Set((Array.isArray(sampledPaths) ? sampledPaths : []).filter((p) => typeof p === "string"));
  const unread = paths.filter((path) => !sampled.has(path));
  return {
    totalPaths: paths.length,
    sampledCount: sampled.size,
    unreadCount: unread.length,
    unreadFiles: unread.slice(0, 8),
    unreadFilesTruncated: unread.length > 8,
    containerTools: [...CONTAINER_TOOLS],
  };
}

export function buildMarkdownSummary({
  repoFullName = "", areaCards = [], findings = [], workingWell = [],
  coverage = {}, shareUrl = "", containerTools = [],
}) {
  const lines = [`# SlopCheck assessment: ${repoFullName || "repository"}`, ""];
  lines.push(`Free browser scan, four-area v4.0.0 verdicts. Sampled ${Number(coverage.sampled) || 0} of ${Number(coverage.total) || 0} files.`);
  lines.push("");
  lines.push("## Area verdicts");
  for (const card of areaCards) {
    lines.push(`- ${card.label}: ${card.verdict}${card.applicable ? "" : " (not applicable)"}`);
  }
  lines.push("");
  lines.push(`## Findings (${findings.length}, all shown)`);
  if (findings.length === 0) {
    lines.push("- No findings fired in the sampled files.");
  } else {
    for (const finding of findings) {
      const link = finding.evidence && finding.evidence[0] ? ` - ${finding.evidence[0].url}` : "";
      lines.push(`- [${finding.verdict}] ${finding.title}${link}`);
    }
  }
  if (workingWell.length > 0) {
    lines.push("", "## What is working well / Keep as is");
    for (const note of workingWell) lines.push(`- ${note}`);
  }
  if (containerTools.length > 0) {
    lines.push("", "## Not run in the browser (included in the A$79 full-tree assessment)");
    for (const tool of containerTools) lines.push(`- ${tool}`);
  }
  lines.push("", "Public GitHub repositories only. Code is fetched into your browser and is never sent to SlopCheck servers or retained by them. Heuristic static scan, not a security audit.");
  if (shareUrl) lines.push("", `Share: ${shareUrl}`);
  return lines.join("\n");
}

export function isSponsorRoute(pathname) {
  const path = String(pathname || "/").split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  return ["/terms", "/thanks", "/report"].some((route) => path === route || path.startsWith(`${route}/`));
}

export function isPrivacySignalActive(navigatorLike) {
  const nav = navigatorLike || {};
  return nav.doNotTrack === "1" || nav.doNotTrack === "yes"
    || nav.msDoNotTrack === "1" || nav.globalPrivacyControl === true
    || (typeof nav.globalPrivacyControl === "string" && /^(1|true)$/i.test(nav.globalPrivacyControl));
}

export function resolveSponsorMode(value) {
  const mode = copyText(value).toLowerCase();
  return ["off", "direct", "ethicalads"].includes(mode) ? mode : "off";
}

export function shouldLoadSponsorScript({ mode = "off", dnt = false, gpc = false } = {}) {
  return mode === "ethicalads" && !dnt && !gpc;
}

export function readLocalHistory(storage, key = HISTORY_KEY) {
  try {
    const raw = storage && storage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((entry) => entry && typeof entry === "object") : [];
  } catch {
    return [];
  }
}

export function appendLocalHistory(storage, entry, key = HISTORY_KEY, limit = 8) {
  const clean = copyText(entry && entry.repoFullName);
  if (!clean) return readLocalHistory(storage, key);
  const existing = readLocalHistory(storage, key).filter((item) => copyText(item.repoFullName) !== clean);
  const next = [{ repoFullName: clean, at: new Date().toISOString() }, ...existing].slice(0, Math.max(1, limit));
  try {
    if (storage) storage.setItem(key, JSON.stringify(next));
  } catch {
    /* Storage can be unavailable in private modes; history is optional. */
  }
  return next;
}

export function clearLocalHistory(storage, key = HISTORY_KEY) {
  try {
    if (storage) storage.removeItem(key);
  } catch {
    /* Ignore storage failures; the UI reports the cleared state regardless. */
  }
  return [];
}

export function historyEnabled(storage, key = HISTORY_OPT_IN_KEY) {
  try {
    return storage && storage.getItem(key) === "true";
  } catch {
    return false;
  }
}

export function setHistoryEnabled(storage, enabled, key = HISTORY_OPT_IN_KEY) {
  try {
    if (!storage) return false;
    if (enabled) storage.setItem(key, "true");
    else storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
