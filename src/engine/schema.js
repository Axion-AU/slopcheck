/* Normalised multi-scanner evidence model and redaction primitives. */

import { standardsForRule } from "./security-standards.js";

export const DIMENSIONS = {
  SECRETS_SECURITY: "secrets_security",
  TYPE_CORRECTNESS: "type_correctness",
  ARCHITECTURE_COMPLEXITY: "architecture_complexity",
  DEPENDENCIES_LICENCES: "dependencies_licences",
  TESTING_CI: "testing_ci",
  WEB_SURFACES: "web_surfaces",
  INTERFACE_DESIGN: "interface_design",
  COPYWRITING: "copywriting",
  PRODUCT_JOURNEYS: "product_journeys",
};

export const DIMENSION_LABELS = {
  [DIMENSIONS.SECRETS_SECURITY]: "Secrets and Security",
  [DIMENSIONS.TYPE_CORRECTNESS]: "Type Safety and Correctness",
  [DIMENSIONS.ARCHITECTURE_COMPLEXITY]: "Architecture and Complexity",
  [DIMENSIONS.DEPENDENCIES_LICENCES]: "Dependencies and Licences",
  [DIMENSIONS.TESTING_CI]: "Testing and CI Gates",
  [DIMENSIONS.WEB_SURFACES]: "Web Surfaces and Discoverability",
  [DIMENSIONS.INTERFACE_DESIGN]: "Interface Design and Accessibility",
  [DIMENSIONS.COPYWRITING]: "Copywriting and User Communication",
  [DIMENSIONS.PRODUCT_JOURNEYS]: "Product Simplicity and User Journeys",
};

export const ASSESSMENT_AREAS = {
  engineering: {
    id: "engineering",
    label: "Engineering quality",
    dimensions: [
      DIMENSIONS.SECRETS_SECURITY,
      DIMENSIONS.TYPE_CORRECTNESS,
      DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      DIMENSIONS.DEPENDENCIES_LICENCES,
      DIMENSIONS.TESTING_CI,
    ],
  },
  design: {
    id: "design",
    label: "Interface design",
    dimensions: [DIMENSIONS.INTERFACE_DESIGN, DIMENSIONS.WEB_SURFACES],
  },
  copywriting: {
    id: "copywriting",
    label: "Copywriting",
    dimensions: [DIMENSIONS.COPYWRITING],
  },
  product: {
    id: "product",
    label: "Product simplicity and journeys",
    dimensions: [DIMENSIONS.PRODUCT_JOURNEYS],
  },
};

export const CLASSIFICATIONS = {
  CONFIRMED_DEFECT: "confirmed_defect",
  RECOMMENDED_SIMPLIFICATION: "recommended_simplification",
  INFERRED_RISK: "inferred_risk",
  OBSERVATION: "observation",
  OPTIONAL_IMPROVEMENT: "optional_improvement",
};

export const SCANNER_STATUS = {
  OK: "ok",
  FAILED: "failed",
  PARTIAL: "partial",
  SKIPPED: "skipped",
  UNAVAILABLE: "unavailable",
  NOT_APPLICABLE: "not_applicable",
};

export const TRIAGE_STATUS = {
  ACTIVE: "active",
  DOWNGRADED: "downgraded",
  SUPPRESSED: "suppressed",
};

export function normalizeRepoPath(path) {
  return String(path || "").replace(/\\/g, "/").replace(/^\.?\//, "");
}

/** Mask secret literals before they reach evidence JSON, logs, PDFs or LLMs. */
export function redactSecret(text) {
  if (typeof text !== "string" || text.length === 0) return "";
  return text
    .replace(/-----BEGIN [A-Z ]+-----/g, "-----BEGIN [REDACTED KEY]-----")
    .replace(/\b(sk[_-][A-Za-z0-9_-]{4})[A-Za-z0-9_-]{8,}\b/g, "$1...[REDACTED]")
    .replace(/\b(AKIA)[0-9A-Z]{16,}\b/g, "$1...[REDACTED]")
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{4})[A-Za-z0-9]{16,}\b/g, "$1...[REDACTED]")
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{4})[A-Za-z0-9-]{6,}\b/g, "$1...[REDACTED]")
    .replace(/\b(whsec_[A-Za-z0-9_-]{4})[A-Za-z0-9_-]{6,}\b/g, "$1...[REDACTED]")
    .replace(
      /((?:api[_-]?key|apikey|secret|token|password|passwd)\s*[:=]\s*['"])([^'"\n]{6,})(['"])/gi,
      (_, pre, val, quote) => {
        if (/mock|test|dummy|fake|example|placeholder|sample/i.test(val)) return `${pre}${val}${quote}`;
        return `${pre}${val.slice(0, 3)}...[REDACTED]${quote}`;
      }
    );
}

let seq = 0;

export function makeEvidenceItem(raw) {
  const id = raw.id || `ev_${++seq}`;
  return {
    id,
    tool: {
      name: (raw.tool && raw.tool.name) || "slopcheck",
      version: (raw.tool && raw.tool.version) || "3.0.0",
    },
    ruleId: String(raw.ruleId || "unknown"),
    dimension: raw.dimension || DIMENSIONS.ARCHITECTURE_COMPLEXITY,
    commitSha: raw.commitSha || "default-branch",
    path: normalizeRepoPath(raw.path || ""),
    startLine: Number.isFinite(raw.startLine) && raw.startLine > 0 ? raw.startLine : null,
    endLine: Number.isFinite(raw.endLine) && raw.endLine > 0 ? raw.endLine : null,
    fileRole: raw.fileRole || "production",
    classification: raw.classification || CLASSIFICATIONS.INFERRED_RISK,
    severity: raw.severity || "medium",
    confidence: raw.confidence || "medium",
    title: String(raw.title || "Untitled observation"),
    summary: redactSecret(String(raw.summary || "")),
    evidence: {
      deletion: raw.evidence?.deletion || null,
      proof: raw.evidence?.proof || null,
      related: raw.evidence?.related || [],
      snippet: raw.evidence && raw.evidence.snippet ? redactSecret(String(raw.evidence.snippet)).slice(0, 300) : null,
      detail: raw.evidence && raw.evidence.detail ? redactSecret(String(raw.evidence.detail)) : null,
      metric: raw.evidence && raw.evidence.metric ? raw.evidence.metric : null,
      advisory: raw.evidence && raw.evidence.advisory ? raw.evidence.advisory : null,
      cycle: raw.evidence && Array.isArray(raw.evidence.cycle) ? raw.evidence.cycle : null,
      copy: raw.evidence && raw.evidence.copy ? raw.evidence.copy : null,
      design: raw.evidence && raw.evidence.design ? raw.evidence.design : null,
      journey: raw.evidence && raw.evidence.journey ? raw.evidence.journey : null,
      consequence: raw.evidence && raw.evidence.consequence ? String(raw.evidence.consequence) : null,
      recommendedAction: raw.evidence && raw.evidence.recommendedAction ? String(raw.evidence.recommendedAction) : null,
      verificationCriteria: Array.isArray(raw.evidence?.verificationCriteria) ? raw.evidence.verificationCriteria : null,
    },
    triage: {
      status: (raw.triage && raw.triage.status) || TRIAGE_STATUS.ACTIVE,
      reason: (raw.triage && raw.triage.reason) || null,
    },
    standards: raw.standards || standardsForRule(raw.ruleId, raw.tool && raw.tool.name),
  };
}

export function formatLocation(item) {
  if (!item.path) return "repository tree";
  return item.startLine ? `${item.path}:${item.startLine}` : item.path;
}
