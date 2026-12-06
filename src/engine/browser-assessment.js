/* Unified browser assessment engine (v4.0.0).
 *
 * Composes the same classification, triage, report and backlog functions used
 * by the Node assessment, but only with browser-safe modules. No node:* import
 * appears anywhere in this dependency graph; scripts/build.mjs bundles this
 * entry point into public/assessment-engine.js.
 */

import { analyse, gradeFor } from "../analysis.js";
import { classifyRepository } from "./classify.js";
import { triageAssessment } from "./triage.js";
import { SCANNER_STATUS, CLASSIFICATIONS, DIMENSIONS, makeEvidenceItem } from "./schema.js";
import { runUiDesignScanner } from "./scanners/ui-design.js";
import { runCopywritingStructuralAudit } from "./scanners/copywriting-core.js";
import { runProductJourneysAnalysis } from "./scanners/product-journeys.js";
import { analyseArchitecture } from "../report/architecture.js";
import { analyseQuality } from "../report/quality.js";
import { analyseSurfaces } from "../report/surfaces.js";
import { buildInventory } from "../report/inventory.js";
import { buildBacklog } from "../report/backlog.js";
import { buildExecutiveOverview } from "../report/executive.js";

export const BROWSER_SAMPLE_BUDGET = Object.freeze({
  maxFiles: 120,
  maxBytes: 1.5 * 1024 * 1024,
  batchSize: 6,
});

const PRIORITY_PATHS = [
  "package.json",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "README.md",
  "index.html",
  "vite.config.ts",
  "next.config.js",
];

const SOURCE_RE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|swift|vue|svelte|astro|css|scss)$/i;

function pathDepth(path) {
  return path.split("/").length;
}

/** Deterministically select up to 120 prioritised paths for browser sampling. */
export function pickBrowserFiles(paths, limit = BROWSER_SAMPLE_BUDGET.maxFiles) {
  const unique = [];
  const seen = new Set();
  for (const raw of Array.isArray(paths) ? paths : []) {
    if (typeof raw !== "string") continue;
    const path = raw.replace(/^\.?\//, "");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    unique.push(path);
  }

  const rank = (path) => {
    const priority = PRIORITY_PATHS.indexOf(path);
    if (priority !== -1) return priority;
    if (/^\.github\/workflows\//i.test(path)) return PRIORITY_PATHS.length;
    if (/(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING)(?:\.md)?$/i.test(path) || /(?:^|\/)docs\//i.test(path)) return PRIORITY_PATHS.length + 1;
    if (SOURCE_RE.test(path) && !/(?:^|\/)(?:node_modules|vendor|dist|build)\//i.test(path)) return PRIORITY_PATHS.length + 2;
    return PRIORITY_PATHS.length + 3;
  };

  return unique
    .map((path, index) => ({ path, index }))
    .sort((a, b) => {
      const ra = rank(a.path);
      const rb = rank(b.path);
      if (ra !== rb) return ra - rb;
      const da = pathDepth(a.path);
      const db = pathDepth(b.path);
      if (da !== db) return da - db;
      if (a.path.length !== b.path.length) return a.path.length - b.path.length;
      return a.path < b.path ? -1 : a.path > b.path ? 1 : a.index - b.index;
    })
    .slice(0, Math.max(0, Number(limit) || 0))
    .map((entry) => entry.path);
}

const LEGACY_DIMENSIONS = {
  "no-tests": DIMENSIONS.TESTING_CI,
  "thin-tests": DIMENSIONS.TESTING_CI,
  "type-escapes": DIMENSIONS.TYPE_CORRECTNESS,
  "strict-off": DIMENSIONS.TYPE_CORRECTNESS,
  "committed-env": DIMENSIONS.SECRETS_SECURITY,
  "secret-pattern": DIMENSIONS.SECRETS_SECURITY,
  "committed-build": DIMENSIONS.ARCHITECTURE_COMPLEXITY,
  "no-lockfile": DIMENSIONS.DEPENDENCIES_LICENCES,
  "mixed-lockfiles": DIMENSIONS.DEPENDENCIES_LICENCES,
  "unsafe-html": DIMENSIONS.WEB_SURFACES,
  "huge-file": DIMENSIONS.ARCHITECTURE_COMPLEXITY,
};

/** Normalise the legacy structural checks from analysis.js into v4 evidence. */
export function normaliseStructuralFindings(structural, commitSha = "default-branch") {
  const findings = Array.isArray(structural?.findings) ? structural.findings : [];
  return findings.map((finding) => {
    const paths = Array.isArray(finding.evidence) ? finding.evidence.filter((p) => typeof p === "string") : [];
    return makeEvidenceItem({
      tool: { name: "browser-structural", version: "4.0.0" },
      ruleId: String(finding.id || "structural"),
      commitSha,
      path: paths[0] || "",
      dimension: LEGACY_DIMENSIONS[finding.id] || DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      classification: finding.severity === "high" ? CLASSIFICATIONS.CONFIRMED_DEFECT : CLASSIFICATIONS.INFERRED_RISK,
      severity: finding.severity || "medium",
      confidence: finding.confidence || "medium",
      title: String(finding.title || "Structural check"),
      summary: String(finding.why || finding.checked || ""),
      evidence: {
        snippet: null,
        related: paths.slice(1, 6).map((path) => ({ path })),
        detail: String(finding.checked || ""),
        consequence: String(finding.why || ""),
        recommendedAction: String(finding.checked || "Verify this finding against the sampled files."),
        verificationCriteria: [String(finding.limitation || "Confirm the finding in the full repository before acting.")],
      },
    });
  });
}

function minimalAdjudicated({ triaged, backlog }) {
  const tickets = Array.isArray(backlog?.tickets) ? backlog.tickets : [];
  return {
    verdict: {
      label: triaged.confirmedDefects.length > 0 ? "Fix what is confirmed" : "Review the sample",
      summary: `Browser sample: ${triaged.confirmedDefects.length} confirmed item(s) and ${triaged.inferredRisks.length} open question(s).`,
    },
    immediateActions: tickets.filter((ticket) => ticket.kind === "remediation"),
    investigations: tickets.filter((ticket) => ticket.kind === "investigation"),
    workingWell: Array.isArray(triaged.workingWell) ? triaged.workingWell : [],
  };
}

/**
 * Run one unified assessment over a browser-sampled tree.
 *
 * @param {object} options
 * @param {{paths: string[], files: Record<string, string>}} options.tree
 * @param {object} [options.meta] GitHub metadata / sampling coverage
 * @param {string} [options.commitSha]
 * @param {string} [options.repoName]
 * @param {object[]} [options.rawEvidence] additional precomputed v4 evidence items
 * @param {object[]} [options.scannerRuns] additional precomputed scanner runs
 * @param {object|null} [options.ts] optional TypeScript module (tests only; browser omits it)
 */
export function runBrowserAssessment({
  tree,
  meta = {},
  commitSha = "default-branch",
  repoName = "repository",
  rawEvidence: extraEvidence = [],
  scannerRuns: extraRuns = [],
  ts = null,
} = {}) {
  const safeTree = tree && typeof tree === "object" ? tree : {};
  const paths = Array.isArray(safeTree.paths) ? safeTree.paths.filter((p) => typeof p === "string") : [];
  const files = safeTree.files && typeof safeTree.files === "object" ? safeTree.files : {};
  const normalisedTree = { paths, files };

  const profile = classifyRepository(normalisedTree);

  const ui = runUiDesignScanner({ tree: normalisedTree, profile, commitSha });
  const copy = runCopywritingStructuralAudit({ tree: normalisedTree, profile, commitSha, ts });
  const journeys = runProductJourneysAnalysis({ tree: normalisedTree, profile, commitSha });

  const scannerRuns = [ui.scannerRun, copy.scannerRun, journeys.scannerRun, ...extraRuns].filter(Boolean);
  const rawEvidence = [ui.evidence, copy.evidence, journeys.evidence, extraEvidence]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .filter(Boolean);

  const structural = analyse({
    meta: { ...meta, fullTree: false },
    paths,
    files,
  });
  const structuralEvidence = normaliseStructuralFindings(structural, commitSha);
  rawEvidence.push(...structuralEvidence);
  scannerRuns.push({
    tool: "browser-structural",
    version: "4.0.0",
    status: structuralEvidence.length > 0 ? SCANNER_STATUS.OK : SCANNER_STATUS.NOT_APPLICABLE,
    durationMs: 0,
    findingsCount: structuralEvidence.length,
  });

  const architecture = analyseArchitecture(normalisedTree);
  const quality = analyseQuality(normalisedTree);
  if (quality?.typeIntegrity && profile.tsconfig?.present) {
    quality.typeIntegrity.strict = profile.tsconfig.effectiveStrict === true;
    quality.typeIntegrity.effectiveStrict = profile.tsconfig.effectiveStrict;
  }
  const surfaces = analyseSurfaces(normalisedTree);
  const inventory = buildInventory(normalisedTree);

  const fileRoles = profile.fileRoles || {};
  const testsSummary = {
    testFiles: paths.filter((p) => fileRoles[p] === "test").length,
    sourceFiles: paths.filter((p) => fileRoles[p] === "production" || fileRoles[p] === "framework-entrypoint").length,
    truncated: Boolean(meta.truncated || safeTree.truncated),
  };

  const assessment = triageAssessment({
    profile,
    scannerRuns,
    rawEvidence,
    files,
    quality,
    inventory,
    architecture,
    surfaces,
    testsSummary,
    commitSha,
    ts,
  });

  const productModel = journeys.productModel || null;
  const backlog = buildBacklog({
    assessment,
    architecture,
    quality,
    surfaces,
    inventory,
    repoName,
    ref: commitSha,
  });
  const executive = buildExecutiveOverview({
    classification: profile,
    adjudicated: minimalAdjudicated({ triaged: assessment, backlog }),
    backlog,
    productModel,
  });

  return {
    version: "4.0.0",
    mode: "browser",
    commitSha,
    repoName,
    profile,
    tree: {
      paths,
      filesRead: Object.keys(files).length,
      bytesRead: Number(meta.bytesRead) || 0,
      truncated: Boolean(meta.truncated || safeTree.truncated),
      budget: BROWSER_SAMPLE_BUDGET,
    },
    structural: {
      findings: structural.findings,
      score: structural.score,
      grade: structural.grade || gradeFor(structural.score),
      coverage: structural.coverage,
    },
    scannerRuns,
    assessment,
    evidence: assessment.items,
    architecture,
    quality,
    surfaces,
    inventory,
    productModel,
    backlog,
    executive,
    limitations: [
      "The browser scan reads a prioritised sample of public source files; it does not execute repository code or scanners.",
      "TypeScript AST declaration lookup is unavailable in the browser; secret adjudication uses line context instead.",
      "Runtime behaviour, deployed configuration and rendered layout cannot be verified from static files.",
    ],
  };
}

export default runBrowserAssessment;
