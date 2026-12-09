/* Full multi-scanner assessment orchestrator.
 *
 * Selects applicable scanners via catalogue/profile policy, materialises a
 * verified repository tree onto an isolated temp directory (never executing
 * repository configs or scripts), measures runtime & resource metrics, runs
 * context-aware triage + secret adjudication, and cleans up temp files.
 */

import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { classifyRepository } from "../classify.js";
import { selectScanners } from "../profiles.js";
import { runReasoningLayer } from "../reasoning.js";
import { SCANNER_STATUS, normalizeRepoPath } from "../schema.js";
import { triageAssessment } from "../triage.js";
import { reviewPythonDeletions } from "./deletion-review.js";
import { runCopywritingStructuralAudit, runValeCopywritingScanner } from "./copywriting.js";
import { runDeepPatternsScanner } from "./deep-patterns.js";
import { runJsTsSemanticScanner } from "../semantic/js-ts-ast.js";
import { runDepcruiseScanner } from "./depcruise.js";
import { runEngineeringAudit } from "./engineering-audit.js";
import { runGitleaksScanner } from "./gitleaks.js";
import { runImpeccableScanner } from "./impeccable.js";
import { runLizardScanner } from "./lizard.js";
import { runOpengrepScanner } from "./opengrep.js";
import { runOsvScanner } from "./osv.js";
import { runOxlintScanner } from "./oxlint.js";
import { runProductJourneysAnalysis } from "./product-journeys.js";
import { runRuffScanner } from "./ruff.js";
import { runTrivyConfigScanner } from "./trivy.js";
import { runTsAstScanner } from "./ts-ast.js";
import { runUiDesignScanner } from "./ui-design.js";
import { runManagedPlatformScanner } from "./managed-platform.js";
import { runCommitHistoryScanner } from "./commit-history.js";
import { runAiGovernanceScanner } from "./ai-governance.js";
import { runPythonSecurityScanner } from "./python-security.js";
import { analyseArchitecture } from "../../report/architecture.js";
import { buildInventory } from "../../report/inventory.js";
import { analyseQuality } from "../../report/quality.js";
import { analyseSurfaces } from "../../report/surfaces.js";

function isSafeRelativePath(rel) {
  const norm = normalizeRepoPath(rel);
  if (!norm || isAbsolute(norm)) return false;
  const parts = norm.split("/");
  return !parts.some((p) => p === ".." || p === "");
}

async function materialiseTreeToTempDir(tree) {
  const root = await mkdtemp(join(tmpdir(), "slopcheck-ws-"));
  const files = (tree && tree.files) || {};
  for (const [rawPath, content] of Object.entries(files)) {
    if (typeof content !== "string") continue;
    const rel = normalizeRepoPath(rawPath);
    if (!isSafeRelativePath(rel)) continue;
    const dest = resolve(root, rel);
    const back = relative(root, dest);
    if (!back || back.startsWith("..") || isAbsolute(back)) continue;
    await mkdir(dirname(dest), { recursive: true });
    if (lstatSync(dirname(dest)).isSymbolicLink()) continue;
    await writeFile(dest, content, "utf8");
  }
  return root;
}

function buildAdapterMap({ tree, effectiveDir, profile, paths, commitSha }) {
  return {
    "typescript-ast": async () => runTsAstScanner({ tree, profile, commitSha }),
    gitleaks: () => runGitleaksScanner({ workDir: effectiveDir, profile, commitSha }),
    opengrep: () => runOpengrepScanner({ workDir: effectiveDir, profile, commitSha }),
    "osv-scanner": () => runOsvScanner({ workDir: effectiveDir, profile, paths, commitSha }),
    oxlint: () => runOxlintScanner({ workDir: effectiveDir, profile, commitSha }),
    "dependency-cruiser": () => runDepcruiseScanner({ workDir: effectiveDir, profile, commitSha }),
    lizard: () => runLizardScanner({ workDir: effectiveDir, profile, commitSha }),
    "trivy-config": () => runTrivyConfigScanner({ workDir: effectiveDir, profile, commitSha }),
    ruff: () => runRuffScanner({ workDir: effectiveDir, profile, commitSha }),
    impeccable: () => runImpeccableScanner({ tree, profile, commitSha }),
    "vale-copywriting": () => runValeCopywritingScanner({ tree, profile, commitSha }),
  };
}

/**
 * Execute profile-selected multi-scanner assessment on a repository tree.
 */
export async function runEngineAssessment({
  tree,
  workDir = null,
  commitSha = "default-branch",
  assessmentProfile = "standard-79",
  disabledTools = [],
  offlineOnly = false,
  allowExternalLlm = false,
  llmClient = null,
}) {
  const wallStart = Date.now();
  const ruBefore = typeof process.resourceUsage === "function" ? process.resourceUsage() : null;

  const profile = classifyRepository(tree);
  const paths = Array.isArray(tree && tree.paths) ? tree.paths.map(normalizeRepoPath) : [];
  const selection = selectScanners({
    repoProfile: profile,
    assessmentProfile,
    policy: { disabledTools, offlineOnly },
  });

  let tempWorkspace = null;
  const effectiveDir = workDir || (tempWorkspace = await materialiseTreeToTempDir(tree));

  try {
    const adapters = buildAdapterMap({ tree, effectiveDir, profile, paths, commitSha });

    const skippedRuns = selection.skipped.map((s) => ({
      scannerRun: {
        tool: s.id,
        version: null,
        status: s.status === "not_applicable" ? SCANNER_STATUS.NOT_APPLICABLE : SCANNER_STATUS.SKIPPED,
        durationMs: 0,
        findingsCount: 0,
        reason: s.reason,
      },
      evidence: [],
    }));

    const selectedPromises = selection.selected.map(async (sel) => {
      const fn = adapters[sel.id];
      if (!fn) {
        return {
          scannerRun: {
            tool: sel.id,
            version: null,
            status: SCANNER_STATUS.UNAVAILABLE,
            durationMs: 0,
            findingsCount: 0,
            reason: "Adapter not implemented",
          },
          evidence: [],
        };
      }
      const res = await fn();
      return {
        ...res,
        scannerRun: {
          ...res.scannerRun,
          required: sel.required,
        },
      };
    });

    const [selectedResults, pythonDeletions] = await Promise.all([
      Promise.all(selectedPromises),
      reviewPythonDeletions({ tree, workDir: effectiveDir, profile, commitSha }),
    ]);
    if (pythonDeletions) selectedResults.push(pythonDeletions);
    const allResults = [...selectedResults, ...skippedRuns];

    const quality = analyseQuality(tree);
    if (quality && quality.typeIntegrity && profile.tsconfig.present) {
      quality.typeIntegrity.strict = profile.tsconfig.effectiveStrict === true;
      quality.typeIntegrity.effectiveStrict = profile.tsconfig.effectiveStrict;
    }

    const inventory = buildInventory(tree);
    const architecture = analyseArchitecture(tree);
    const surfaces = analyseSurfaces(tree);

    const disabledSet = new Set(disabledTools || []);
    if (!disabledSet.has("engineering-audit")) {
      allResults.push(runEngineeringAudit({ tree, profile, architecture, commitSha }));
    }
    if (!disabledSet.has("js-ts-semantic-ast")) {
      allResults.push(runJsTsSemanticScanner({ tree, profile, commitSha }));
    }
    if (!disabledSet.has("python-security")) {
      allResults.push(runPythonSecurityScanner({ tree, profile, commitSha }));
    }
    if (!disabledSet.has("deep-patterns")) {
      allResults.push(runDeepPatternsScanner({
        tree,
        profile,
        commitSha,
        manifestOnly: !disabledSet.has("js-ts-semantic-ast"),
      }));
    }
    if (!disabledSet.has("ui-design")) {
      allResults.push(runUiDesignScanner({ tree, profile, commitSha }));
    }
    if (!disabledSet.has("copywriting-audit")) {
      allResults.push(runCopywritingStructuralAudit({ tree, profile, commitSha }));
    }
    const journeyResult = !disabledSet.has("product-journeys")
      ? runProductJourneysAnalysis({ tree, profile, commitSha })
      : { scannerRun: { tool: "product-journeys", version: "4.0.0", status: SCANNER_STATUS.SKIPPED, durationMs: 0, findingsCount: 0, reason: "Disabled by caller policy" }, evidence: [], productModel: null };
    if (!disabledSet.has("product-journeys")) {
      allResults.push(journeyResult);
    }
    if (!disabledSet.has("managed-platform")) {
      allResults.push(runManagedPlatformScanner({ tree, profile, commitSha }));
    }
    if (!disabledSet.has("commit-history")) {
      allResults.push(runCommitHistoryScanner({
        commits: tree?.commitHistory || null,
        sourceKind: tree?.sourceKind || "github",
        shallow: Boolean(tree?.truncated),
        repoName: tree?.repoName || "",
        commitSha,
      }));
    }
    if (!disabledSet.has("ai-governance")) {
      allResults.push(runAiGovernanceScanner({ tree, commitSha }));
    }

    const textPaths = Object.keys(tree.files || {});
    const testFiles = textPaths.filter((p) => profile.fileRoles[p] === "test").length;
    const sourceFiles = textPaths.filter(
      (p) => /\.(?:[cm]?[jt]sx?|py|astro|vue|svelte|sh|bat|rb|go|rs|php|java|cs|cc|cpp|c|swift|kt)$/i.test(p) &&
        (profile.fileRoles[p] === "production" || profile.fileRoles[p] === "framework-entrypoint")
    ).length;

    const scannerRuns = allResults.map((r) => r.scannerRun);
    const rawEvidence = allResults.flatMap((r) => r.evidence || []);

    const triaged = triageAssessment({
      profile,
      scannerRuns,
      rawEvidence,
      files: (tree && tree.files) || {},
      quality,
      inventory,
      architecture,
      surfaces,
      testsSummary: { testFiles, sourceFiles, truncated: Boolean(tree && tree.truncated) },
      commitSha,
    });

    const evidenceIds = new Map();
    for (const item of triaged.items) {
      const hash = createHash("sha256").update(JSON.stringify([
        commitSha, item.tool.name, item.ruleId, item.path, item.startLine, item.endLine,
        item.title, item.summary, item.evidence.detail,
      ])).digest("hex").slice(0, 16);
      const occurrence = (evidenceIds.get(hash) || 0) + 1;
      evidenceIds.set(hash, occurrence);
      item.id = `ev_${hash}${occurrence > 1 ? `_${occurrence}` : ""}`;
    }

    const reasoning = await runReasoningLayer({
      profile,
      triaged,
      allowExternalLlm,
      llmClient,
    });

    const ruAfter = typeof process.resourceUsage === "function" ? process.resourceUsage() : null;
    const mem = process.memoryUsage();
    const resourceMetrics = {
      wallMs: Date.now() - wallStart,
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      maxRssKb: ruAfter ? ruAfter.maxRSS : null,
      cpuUserMs: ruAfter && ruBefore ? Math.round((ruAfter.userCPUTime - ruBefore.userCPUTime) / 1000) : null,
      cpuSystemMs: ruAfter && ruBefore ? Math.round((ruAfter.systemCPUTime - ruBefore.systemCPUTime) / 1000) : null,
    };

    return {
      version: "4.0.0",
      commitSha,
      assessmentProfile: selection.profile.id,
      selectedScanners: selection.selected,
      skippedScanners: selection.skipped,
      profile,
      scannerRuns,
      triaged,
      reasoning,
      quality,
      inventory,
      architecture,
      surfaces,
      productModel: journeyResult.productModel,
      sourceFiles,
      testFiles,
      resourceMetrics,
    };
  } finally {
    if (tempWorkspace) {
      await rm(tempWorkspace, { recursive: true, force: true });
    }
  }
}
