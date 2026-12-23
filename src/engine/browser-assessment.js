/* Unified Browser Assessment Entrypoint (bundled into public/assessment-engine.js).
 *
 * Executes the exact same v4.0.0 classification, triage, deep structural rules,
 * UI design inspection, plain-language copywriting audit, product-journey
 * analysis, architecture/quality/inventory passes, backlog & executive synthesis
 * used by the paid A$79 assessment, plus unified ZIP ingestion and inference-free
 * multi-repository relationship analysis — completely in the user's browser.
 */

import { parseRepo, pickFiles, analyse, isGitHubScanPath } from "../analysis.js";
import { classifyRepository } from "./classify.js";
import { runReasoningLayer } from "./reasoning.js";
import {
  ASSESSMENT_SCHEMA_VERSION,
  CLASSIFICATIONS,
  DIMENSIONS,
  SCANNER_STATUS,
  buildPortableContract,
  compareAssessments,
  formatAgentBrief,
  makeEvidenceItem,
  normalizeRepoPath,
} from "./schema.js";
import {
  applyUnifiedPatch,
  formatUnifiedPatchBundle,
  generateDeterministicRemediations,
} from "./remediation.js";
import { triageAssessment } from "./triage.js";
import { runCopywritingStructuralAudit } from "./scanners/copywriting-core.js";
import { runDeepPatternsScanner } from "./scanners/deep-patterns.js";
import { runProductJourneysAnalysis } from "./scanners/product-journeys.js";
import { runUiDesignScanner } from "./scanners/ui-design.js";
import { runManagedPlatformScanner } from "./scanners/managed-platform.js";
import { runCommitHistoryScanner } from "./scanners/commit-history.js";
import { runAiGovernanceScanner } from "./scanners/ai-governance.js";
import { runPythonSecurityScanner } from "./scanners/python-security.js";
import { analyseArchitecture } from "../report/architecture.js";
import { buildInventory } from "../report/inventory.js";
import { analyseQuality } from "../report/quality.js";
import { buildReport } from "../report/report.js";
import { analyseSurfaces } from "../report/surfaces.js";

export { parseRepo, pickFiles, analyse };
export { detectArchiveRepositories, ingestProjectSources } from "../ingestion/source.js";
export { parseZipArchive, ZipSecurityError } from "../ingestion/zip.js";
export { checkSubmissionEntitlement, getEntitlement, PRODUCTS } from "../products/entitlements.js";
export { analyseProjectRelationships, RELATIONSHIP_STATUS } from "../project/relationships.js";
export { consolidateMultiRepoAssessment, runCombinedSystemAnalysis } from "../project/system-analysis.js";
export { runPublicSitePreview, PUBLIC_SITE_PRIORITY } from "./public-site.js";
export {
  ASSESSMENT_SCHEMA_VERSION,
  buildPortableContract,
  compareAssessments,
  formatAgentBrief,
};
export {
  applyUnifiedPatch,
  formatUnifiedPatchBundle,
  generateDeterministicRemediations,
};

const CONTAINER_TOOLS_UNAVAILABLE = [
  { tool: "gitleaks", dimension: DIMENSIONS.SECRETS_SECURITY, reason: "Container binary (Gitleaks entropy & provider scan) runs in the A$79 full-tree assessment." },
  { tool: "osv-scanner", dimension: DIMENSIONS.DEPENDENCIES_LICENCES, reason: "Lockfile CVE matching (OSV-Scanner live DB) runs in the A$79 container assessment." },
  { tool: "opengrep", dimension: DIMENSIONS.SECRETS_SECURITY, reason: "Cross-language SAST rules (Opengrep 331 MIT rules) run in the A$79 container assessment." },
  { tool: "oxlint", dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY, reason: "Container AST linter runs in the A$79 assessment." },
  { tool: "dependency-cruiser", dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY, reason: "Full-tree dependency graph verification runs in the A$79 assessment." },
  { tool: "impeccable", dimension: DIMENSIONS.INTERFACE_DESIGN, reason: "Extended visual engine checks run alongside UI heuristics in the A$79 container assessment." },
];

function findFirstLine(text, re) {
  if (typeof text !== "string" || !text) return 1;
  const m = text.match(re);
  if (!m || m.index === undefined) return 1;
  return text.slice(0, m.index).split("\n").length;
}

function adaptCoreChecksToEvidence({ analysis, paths, files, profile, commitSha }) {
  const evidence = [];
  for (const finding of analysis?.findings || []) {
    if (finding.id === "strict-off" && profile.tsconfig?.effectiveStrict === true) {
      continue;
    }

    const firstPath = Array.isArray(finding.evidence) && finding.evidence[0]
      ? String(finding.evidence[0]).split(":")[0]
      : "";
    const fileText = files[firstPath] || "";
    let startLine = 1;
    if (finding.id === "unsafe-html") {
      startLine = findFirstLine(fileText, /dangerouslySetInnerHTML|\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write\s*\(|\beval\s*\(|new\s+Function\s*\(/);
    } else if (finding.id === "secret-pattern") {
      startLine = findFirstLine(fileText, /sk_(?:live|test)_|AKIA|ghp_|whsec_|-----BEGIN|(?:api[_-]?key|secret|token|password)\s*[:=]/i);
    } else if (finding.id === "type-escapes") {
      startLine = findFirstLine(fileText, /@ts-(?:ignore|expect-error|nocheck)|\bas\s+any\b/);
    }

    let dimension = DIMENSIONS.ARCHITECTURE_COMPLEXITY;
    if (["committed-env", "secret-pattern", "unsafe-html"].includes(finding.id)) {
      dimension = DIMENSIONS.SECRETS_SECURITY;
    } else if (["strict-off", "type-escapes"].includes(finding.id)) {
      dimension = DIMENSIONS.TYPE_CORRECTNESS;
    } else if (["no-tests", "thin-tests"].includes(finding.id)) {
      dimension = DIMENSIONS.TESTING_CI;
    } else if (["no-lockfile", "mixed-lockfiles"].includes(finding.id)) {
      dimension = DIMENSIONS.DEPENDENCIES_LICENCES;
    }

    const isConfirmed =
      finding.confidence === "high" &&
      !["no-tests", "thin-tests"].includes(finding.id);

    evidence.push(
      makeEvidenceItem({
        tool: { name: "slopcheck-core", version: "4.1.0" },
        ruleId: finding.id === "strict-off" ? "ts-strict-off" : finding.id,
        dimension,
        commitSha,
        path: firstPath,
        startLine,
        fileRole: (firstPath && profile.fileRoles[firstPath]) || "production",
        classification: isConfirmed ? CLASSIFICATIONS.CONFIRMED_DEFECT : CLASSIFICATIONS.INFERRED_RISK,
        severity: finding.severity || "medium",
        confidence: finding.confidence || "medium",
        title: finding.title,
        summary: `${finding.why} ${finding.limitation ? `(${finding.limitation})` : ""}`.trim(),
        evidence: {
          related: (finding.evidence || []).slice(1, 6).map((p) => ({ path: String(p).split(":")[0], startLine: 1 })),
          consequence: finding.why,
          recommendedAction: finding.checked ? `Verify ${finding.checked.toLowerCase()} Resolve the flagged locations cleanly.` : "Verify and fix flagged items.",
        },
      })
    );
  }
  return evidence;
}

const DEPENDENCY_OR_BUILD_SEG_RE = /(?:^|\/)(?:node_modules|vendor|\.next|dist|build|coverage|\.cloudflare|\.wrangler|\.vercel|\.netlify|\.nuxt|\.svelte-kit|\.astro|\.turbo|\.venv|venv|__pycache__)\//i;
const BINARY_ASSET_PATH_RE = /\.(?:png|jpe?g|gif|webp|bmp|ico|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|mp[34]|wav|ogg|webm|mov|avi|woff2?|ttf|otf|eot|so|dylib|dll|exe|bin|wasm|class|jar|lockb|db|sqlite3?|parquet)$/i;

function buildBrowserInventorySummary({
  normPaths,
  files,
  exclusions = {},
  failedReads = [],
  oversizedFiles = [],
  binaryFiles = [],
  emptyFiles = [],
  budgetSkipped = [],
  chosenCount = null,
  githubSelection = false,
}) {
  const inspectedSet = new Set(Object.keys(files));
  let treeDepsOrBuild = 0;
  let treeBinary = 0;
  let treeEligible = 0;
  let unsupportedFormat = 0;
  const unreadEligibleSample = [];

  for (const p of normPaths) {
    if (DEPENDENCY_OR_BUILD_SEG_RE.test(p)) {
      treeDepsOrBuild++;
      continue;
    }
    if (BINARY_ASSET_PATH_RE.test(p)) {
      treeBinary++;
      continue;
    }
    if (githubSelection && !isGitHubScanPath(p)) {
      unsupportedFormat++;
      continue;
    }
    treeEligible++;
    if (!inspectedSet.has(p) && unreadEligibleSample.length < 15) {
      unreadEligibleSample.push(p);
    }
  }

  const dependenciesAndBuild = (exclusions.dependenciesAndBuild || 0) + treeDepsOrBuild;
  const binaryOrAsset = (exclusions.binaryFiles || 0) + treeBinary + binaryFiles.length;
  const osOrGitMetadata = (exclusions.osMetadata || 0) + (exclusions.gitMetadata || 0);
  const oversizedCount = (exclusions.oversizedFiles || 0) + oversizedFiles.length;
  const emptyCount = (exclusions.emptyFiles || 0) + emptyFiles.length;
  const failedCount = failedReads.length;
  const budgetCapCount = Math.max(
    (exclusions.budgetLimit || 0) + (exclusions.totalSizeBudgetSkipped || 0) + budgetSkipped.length,
    Math.max(0, treeEligible - inspectedSet.size - oversizedCount - failedCount - emptyCount - binaryFiles.length)
  );
  const totalDiscovered = normPaths.length + (exclusions.dependenciesAndBuild || 0) + (exclusions.osMetadata || 0) + (exclusions.gitMetadata || 0);

  return {
    totalDiscovered,
    eligibleFiles: treeEligible,
    inspectedFiles: inspectedSet.size,
    requestedFiles: chosenCount ?? inspectedSet.size,
    excludedByReason: {
      dependenciesAndBuild,
      binaryOrAsset,
      osOrGitMetadata,
      oversizedFiles: oversizedCount,
      emptyFiles: emptyCount,
      ...(githubSelection ? { unsupportedFormat } : {}),
      failedReads: failedCount,
      budgetLimit: budgetCapCount,
    },
    failedReads: failedReads.slice(0, 15),
    unreadEligibleSample,
  };
}

function summarizeCheckStates({ scannerRuns, triaged, truncated, failedReadsCount }) {
  const items = Array.isArray(triaged?.items) ? triaged.items : [];
  const states = [];
  for (const run of scannerRuns || []) {
    if (run.status === SCANNER_STATUS.UNAVAILABLE) {
      states.push({
        tool: run.tool,
        state: "not_run",
        label: "Not run in browser",
        reason: run.reason,
      });
      continue;
    }
    if (run.status === SCANNER_STATUS.NOT_APPLICABLE || run.status === SCANNER_STATUS.SKIPPED) {
      states.push({
        tool: run.tool,
        state: "not_applicable",
        label: run.status === SCANNER_STATUS.NOT_APPLICABLE ? "Not applicable" : "Skipped",
        reason: run.reason || "Not applicable for this submission.",
      });
      continue;
    }
    const toolFindings = items.filter((item) => item.tool?.name === run.tool);
    if (toolFindings.length > 0) {
      states.push({
        tool: run.tool,
        state: "confirmed_finding",
        label: `${toolFindings.length} finding${toolFindings.length === 1 ? "" : "s"}`,
        reason: truncated || failedReadsCount > 0 ? "Inspected files completed; unread files remain out of scope." : "Completed on all eligible files.",
      });
    } else if (truncated || failedReadsCount > 0) {
      states.push({
        tool: run.tool,
        state: "incomplete",
        label: "Incomplete (no findings in inspected files)",
        reason: "No findings in read files, but some eligible files were outside browser caps or failed to load.",
      });
    } else {
      states.push({
        tool: run.tool,
        state: "no_finding",
        label: "No findings",
        reason: "All eligible files inspected.",
      });
    }
  }
  return states;
}

/**
 * Execute a full unified v4.0.0 browser assessment on one repository (from GitHub API or local ZIP).
 */
export async function runBrowserAssessment({
  repoName = "owner/repository",
  branch = "HEAD",
  meta = {},
  paths = [],
  files = {},
  bytesRead = 0,
  truncated = false,
  privateSource = false,
  exclusions = {},
  failedReads = [],
  oversizedFiles = [],
  binaryFiles = [],
  emptyFiles = [],
  budgetSkipped = [],
  chosenCount = null,
  commitHistory = null,
} = {}) {
  const wallStart = Date.now();
  const normPaths = paths.map(normalizeRepoPath);
  const tree = { paths: normPaths, files, meta: { ...meta, truncated }, bytesRead, truncated };

  const profile = classifyRepository(tree);
  const coreAnalysis = analyse({ meta: { ...meta, truncated }, paths: normPaths, files });
  const quality = analyseQuality(tree);
  if (quality?.typeIntegrity && profile.tsconfig?.present) {
    quality.typeIntegrity.strict = profile.tsconfig.effectiveStrict === true;
    quality.typeIntegrity.effectiveStrict = profile.tsconfig.effectiveStrict;
  }
  const architecture = analyseArchitecture(tree);
  const surfaces = analyseSurfaces(tree);
  const inventory = buildInventory(tree);

  const deepRes = runDeepPatternsScanner({ tree, profile, commitSha: branch });
  const uiRes = runUiDesignScanner({ tree, profile, commitSha: branch });
  const copyRes = runCopywritingStructuralAudit({ tree, profile, commitSha: branch });
  const journeyRes = runProductJourneysAnalysis({ tree, profile, commitSha: branch });
  const platformRes = runManagedPlatformScanner({ tree, profile, commitSha: branch });
  const historyRes = runCommitHistoryScanner({
    commits: commitHistory,
    sourceKind: privateSource ? "zip" : "github",
    shallow: Boolean(truncated),
    repoName,
    commitSha: branch,
  });
  const governanceRes = runAiGovernanceScanner({ tree, commitSha: branch });
  const pythonSecRes = runPythonSecurityScanner({ tree, profile, commitSha: branch });

  const coreEvidence = adaptCoreChecksToEvidence({
    analysis: coreAnalysis,
    paths: normPaths,
    files,
    profile,
    commitSha: branch,
  });

  const scannerRuns = [
    { tool: "slopcheck-core", version: "4.1.0", status: SCANNER_STATUS.OK, durationMs: 0, findingsCount: coreEvidence.length },
    deepRes.scannerRun,
    pythonSecRes.scannerRun,
    uiRes.scannerRun,
    copyRes.scannerRun,
    journeyRes.scannerRun,
    platformRes.scannerRun,
    historyRes.scannerRun,
    governanceRes.scannerRun,
    ...CONTAINER_TOOLS_UNAVAILABLE.map((t) => ({
      tool: t.tool,
      version: null,
      status: SCANNER_STATUS.UNAVAILABLE,
      durationMs: 0,
      findingsCount: 0,
      reason: t.reason,
      dimension: t.dimension,
    })),
  ];

  const rawEvidence = [
    ...coreEvidence,
    ...(deepRes.evidence || []),
    ...(pythonSecRes.evidence || []),
    ...(uiRes.evidence || []),
    ...(copyRes.evidence || []),
    ...(journeyRes.evidence || []),
    ...(platformRes.evidence || []),
    ...(historyRes.evidence || []),
    ...(governanceRes.evidence || []),
  ];

  const textPaths = Object.keys(files);
  const testFiles = textPaths.filter((p) => profile.fileRoles[p] === "test").length;
  const sourceFiles = textPaths.filter(
    (p) =>
      /\.(?:[cm]?[jt]sx?|py|astro|vue|svelte|sh|bat|rb|go|rs|php|java|cs|cc|cpp|c|swift|kt)$/i.test(p) &&
      (profile.fileRoles[p] === "production" || profile.fileRoles[p] === "framework-entrypoint")
  ).length;

  const triaged = triageAssessment({
    profile,
    scannerRuns,
    rawEvidence,
    files,
    quality,
    inventory,
    architecture,
    surfaces,
    testsSummary: { testFiles, sourceFiles, truncated: Boolean(truncated) },
    commitSha: branch,
  });

  const reasoning = await runReasoningLayer({ profile, triaged, allowExternalLlm: false });

  const inventorySummary = buildBrowserInventorySummary({
    normPaths,
    files,
    exclusions,
    failedReads,
    oversizedFiles,
    binaryFiles,
    emptyFiles,
    budgetSkipped,
    chosenCount,
    githubSelection: !privateSource && chosenCount !== null,
  });
  const effectiveTruncated =
    Boolean(truncated) ||
    inventorySummary.excludedByReason.budgetLimit > 0 ||
    inventorySummary.excludedByReason.failedReads > 0 ||
    inventorySummary.excludedByReason.oversizedFiles > 0;
  const checkStates = summarizeCheckStates({
    scannerRuns,
    triaged,
    truncated: effectiveTruncated,
    failedReadsCount: failedReads.length,
  });

  const assessment = {
    version: "4.1.0",
    commitSha: branch,
    assessmentProfile: "slopcheck-free",
    profile,
    scannerRuns,
    triaged,
    reasoning,
    quality,
    inventory,
    inventorySummary,
    checkStates,
    architecture,
    surfaces,
    productModel: journeyRes.productModel,
    sourceFiles,
    testFiles,
    resourceMetrics: { wallMs: Date.now() - wallStart },
  };

  const parts = String(repoName).split("/");
  const repoObj = parts.length >= 2
    ? { owner: parts[0], repo: parts.slice(1).join("/") }
    : { owner: "local", repo: repoName || "archive" };

  const report = buildReport({
    repo: repoObj,
    tree: {
      paths: normPaths,
      files,
      treeFiles: normPaths.length,
      analysedFiles: Object.keys(files).length,
      truncated: Boolean(truncated),
      bytesRead,
    },
    orderId: "free-browser-scan",
    generatedAt: new Date(),
    ref: branch || "HEAD",
    assessment,
  });

  const coverage = {
    sampledFiles: Object.keys(files).length,
    totalFiles: normPaths.length,
    eligibleFiles: inventorySummary.eligibleFiles,
    bytesRead,
    truncated: effectiveTruncated || ((privateSource || chosenCount === null) && Object.keys(files).length < normPaths.length),
    inventorySummary,
    checkStates,
  };

  const portableContract = buildPortableContract({
    assessment,
    report,
    coverage,
    source: {
      kind: privateSource ? "zip" : "github",
      name: repoName,
      revision: branch || "HEAD",
      url: privateSource ? null : `https://github.com/${repoName}`,
      privateSource: Boolean(privateSource),
    },
  });

  const remediations = generateDeterministicRemediations({ files, paths: normPaths });

  return {
    assessment,
    report,
    legacy: coreAnalysis,
    privateSource: Boolean(privateSource),
    coverage,
    portableContract,
    remediations,
  };
}
