/* Deterministic context-aware triage, cross-scanner correlation, and dimension rollup.
 *
 * Transforms normalised scanner outputs + repository classification into
 * deduplicated confirmed defects, inferred risks (investigation tasks),
 * and suppressed/downgraded observations. Never invents evidence and propagates
 * scanner failures / coverage gaps explicitly.
 */

import {
  ASSESSMENT_AREAS,
  CLASSIFICATIONS,
  DIMENSIONS,
  DIMENSION_LABELS,
  SCANNER_STATUS,
  TRIAGE_STATUS,
  makeEvidenceItem,
} from "./schema.js";
import { adjudicateSecretFinding } from "./scanners/secret-adjudicator.js";

const SYNTHETIC_MARKER_RE = /\b(?:mock|dummy|fake|synthetic|placeholder|example\.test|example\.com|127\.0\.0\.1|localhost|test[_-]secret)\b/i;

function isTestLikeRole(role) {
  return role === "test" || role === "verification-script" || role === "fixture" || role === "generated-build";
}

function cycleSignature(cycle) {
  if (!Array.isArray(cycle) || cycle.length === 0) return "";
  const unique = [...new Set(cycle)];
  return unique.sort().join("|");
}

function getLineContext(fileText, lineNum, radius = 3) {
  if (typeof fileText !== "string" || !lineNum) return "";
  const lines = fileText.split(/\r?\n/);
  const start = Math.max(0, lineNum - 1 - radius);
  const end = Math.min(lines.length, lineNum + radius);
  return lines.slice(start, end).join("\n");
}

function isFixedShellInvocation(item, fileText) {
  const rule = String(item.ruleId || "");
  if (!/^(?:S603|S607)$|subprocess-call|start-process-with-no-shell|child-process/i.test(rule)) {
    return false;
  }
  const snippet = getLineContext(fileText, item.startLine, 3);
  if (!snippet) return false;
  if (/\bshell\s*=\s*True\b|\bos\.system\s*\(|\bexecSync\s*\(/i.test(snippet)) return false;
  // Match static argv arrays like `subprocess.run(["git", "status"])` or `execFileSync("tar", ["-czf", ...])`
  // Only treat as fixed if no f-string / template interpolation / variable arg array is obvious
  const hasStaticArray = /\[\s*(['"][^'"${}]+['"]\s*(?:,\s*['"][^'"${}]+['"]\s*)*)\]/.test(snippet);
  const hasStaticCmd = /(?:subprocess\.(?:run|check_output|check_call|Popen)|execFile(?:Sync)?)\s*\(\s*(?:\[\s*['"][^'"${}]+['"]|['"][^'"${}]+['"])/.test(snippet);
  const hasDynamicVar = /\$\{[^}]+\}|f['"][^'"]*\{|\.format\s*\(|%\s*[a-zA-Z_(]/.test(snippet);
  return (hasStaticArray || hasStaticCmd) && !hasDynamicVar;
}

function isParameterisedSqlQuery(item, fileText) {
  const rule = String(item.ruleId || "");
  const title = String(item.title || "");
  if (!/S608|sql[-_]?injection|sqli|raw-sql/i.test(`${rule} ${title}`)) return false;
  const snippet = getLineContext(fileText, item.startLine, 4);
  if (!snippet) return false;
  // Parameterised query binding (`execute("SELECT ... WHERE id = ?", (id,))` / `$1` / `%s` with tuple/array)
  const hasPlaceholders = /(?:=\s*\?|\bVALUES\s*\([^)]*\?|%s|\$\d+|:[a-zA-Z_]\w*)/i.test(snippet);
  const hasBoundArgs = /\bexecute\s*\([^,]+,\s*(?:\(|\[|\{)/.test(snippet) || /\bquery\s*\([^,]+,\s*\[/.test(snippet);
  const hasFormatOrConcat = /\+\s*[a-zA-Z_]|f['"][^'"]*\{|\.format\s*\(|\$\{/.test(snippet);
  return hasPlaceholders && hasBoundArgs && !hasFormatOrConcat;
}

function dimensionForToolFallback(toolName) {
  if (toolName === "ruff") return DIMENSIONS.TYPE_CORRECTNESS;
  if (toolName === "gitleaks" || toolName === "opengrep" || toolName === "trivy-config") {
    return DIMENSIONS.SECRETS_SECURITY;
  }
  if (toolName === "osv-scanner") return DIMENSIONS.DEPENDENCIES_LICENCES;
  if (toolName === "typescript-ast") return DIMENSIONS.TYPE_CORRECTNESS;
  if (toolName === "python-deletion-review" || toolName === "snapshot" || toolName === "engineering-audit") {
    return DIMENSIONS.ARCHITECTURE_COMPLEXITY;
  }
  if (toolName === "oxlint" || toolName === "dependency-cruiser" || toolName === "lizard") {
    return DIMENSIONS.ARCHITECTURE_COMPLEXITY;
  }
  if (toolName === "impeccable" || toolName === "impeccable-browser" || toolName === "ui-design") return DIMENSIONS.INTERFACE_DESIGN;
  if (toolName === "vale-copywriting") return DIMENSIONS.COPYWRITING;
  if (toolName === "product-journeys") return DIMENSIONS.PRODUCT_JOURNEYS;
  return DIMENSIONS.TESTING_CI;
}

/**
 * Triage raw evidence items and quality/inventory/surface signals into
 * structured confirmed, inferred, optional, and observation items plus
 * working-well assertions and 6 dimension summaries.
 */
export function triageAssessment({
  profile,
  scannerRuns = [],
  rawEvidence = [],
  files = {},
  quality = null,
  inventory = null,
  architecture = null,
  surfaces = null,
  testsSummary = null,
  commitSha = "default-branch",
}) {
  const items = [];
  const seenKeys = new Set();

  // 1. Triage every raw scanner item using file role & content context
  for (const orig of rawEvidence) {
    const item = {
      ...orig,
      evidence: orig.evidence ? { ...orig.evidence } : {},
      triage: orig.triage ? { ...orig.triage } : {},
    };

    const role = profile.fileRoles[item.path] || item.fileRole || "production";
    item.fileRole = role;

    // Secret triage: never trigger credential rotation / git history rewrite for synthetic scripts/tests/fixtures
    // or provably benign browser storage/UI keys.
    if (item.dimension === DIMENSIONS.SECRETS_SECURITY && item.tool.name === "gitleaks") {
      const hay = `${item.path}\n${item.evidence.snippet || ""}\n${item.evidence.detail || ""}`;
      const highConfRule = /stripe|aws|github|private-key|slack|anthropic|openai/i.test(item.ruleId);
      const isExampleOrDocs =
        role === "docs-template" ||
        /(?:^|\/)(?:\.env\.(?:example|sample|template)|docs\/.*\.(?:md|rst|txt|adoc)|readme\.(?:md|rst|txt))$/i.test(item.path);
      if (isTestLikeRole(role) || SYNTHETIC_MARKER_RE.test(hay) || (!highConfRule && isExampleOrDocs)) {
        item.classification = CLASSIFICATIONS.OBSERVATION;
        item.severity = "low";
        item.triage = {
          status: TRIAGE_STATUS.DOWNGRADED,
          reason:
            "Matched inside test, fixture, verification harness, or example/documentation file. Verify non-live; do not rewrite git history.",
        };
      } else {
        const usageAdj = adjudicateSecretFinding({ item, fileText: files[item.path] });
        if (usageAdj.downgrade) {
          item.classification = CLASSIFICATIONS.OBSERVATION;
          item.severity = "low";
          item.triage = {
            status: TRIAGE_STATUS.DOWNGRADED,
            reason: usageAdj.reason,
          };
        } else {
          item.classification = highConfRule ? CLASSIFICATIONS.CONFIRMED_DEFECT : CLASSIFICATIONS.INFERRED_RISK;
          item.severity = highConfRule ? "high" : "medium";
          item.triage = {
            status: TRIAGE_STATUS.ACTIVE,
            reason: highConfRule
              ? "Provider-shaped key literal in non-test file."
              : "Generic credential pattern in non-test file; verify whether live before rotating.",
          };
        }
      }
    }

    // SAST / unsafe HTML triage in test/verification scripts (e.g. Playwright CSP browser tests)
    if (
      item.dimension === DIMENSIONS.SECRETS_SECURITY &&
      item.tool.name !== "gitleaks" &&
      isTestLikeRole(role)
    ) {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.severity = "low";
      item.triage = {
        status: TRIAGE_STATUS.DOWNGRADED,
        reason: "Observed in verification/test script rather than shipped application runtime.",
      };
    }

    // Downgrade fixed static shell invocations (no shell=True, no interpolation)
    if (
      item.dimension === DIMENSIONS.SECRETS_SECURITY &&
      item.triage?.status !== TRIAGE_STATUS.DOWNGRADED &&
      isFixedShellInvocation(item, files[item.path])
    ) {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.severity = "low";
      item.triage = {
        status: TRIAGE_STATUS.DOWNGRADED,
        reason: "Fixed static command invocation without shell interpolation or user-controlled arguments.",
      };
    }

    // Downgrade parameterised SQL queries flagged by heuristic SQL string rules
    if (
      item.dimension === DIMENSIONS.SECRETS_SECURITY &&
      item.triage?.status !== TRIAGE_STATUS.DOWNGRADED &&
      isParameterisedSqlQuery(item, files[item.path])
    ) {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.severity = "low";
      item.triage = {
        status: TRIAGE_STATUS.DOWNGRADED,
        reason: "Query uses bound parameter placeholders without string concatenation or interpolation.",
      };
    }

    // Type escapes in test files vs production files
    if (
      item.dimension === DIMENSIONS.TYPE_CORRECTNESS &&
      (item.ruleId === "ts-as-any" ||
        item.ruleId === "ts-suppression-directive" ||
        item.ruleId === "ts-double-cast" ||
        String(item.ruleId).includes("no-explicit-any"))
    ) {
      if (isTestLikeRole(role)) {
        item.classification = CLASSIFICATIONS.OBSERVATION;
        item.severity = "low";
        item.triage = {
          status: TRIAGE_STATUS.DOWNGRADED,
          reason: "Type escape sits in test or verification code rather than production modules.",
        };
      } else {
        item.triage = {
          status: TRIAGE_STATUS.ACTIVE,
          reason: "A production type escape is present. Its impact depends on the value and the caller contract.",
        };
      }
    }

    if (item.tool.name === "trivy-config" && /^(?:AVD-)?DS-0002$/i.test(item.ruleId)) {
      item.classification = CLASSIFICATIONS.INFERRED_RISK;
      item.severity = "medium";
      item.triage.reason = "The image default user can differ from the service identity after entrypoint initialisation.";
    }

    if (item.tool.name === "lizard") {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.triage.reason = "Complexity measurement. No behavior has been shown to be unnecessary.";
    }

    // Data-static files excluded from complexity refactoring
    if (item.dimension === DIMENSIONS.ARCHITECTURE_COMPLEXITY && role === "data-static") {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.triage = {
        status: TRIAGE_STATUS.SUPPRESSED,
        reason: "Static data module without algorithmic control flow.",
      };
    }

    // Deduplicate runtime cycles reported by both ts-ast and dependency-cruiser
    if (
      item.ruleId === "runtime-circular-dependency" ||
      item.ruleId === "no-circular"
    ) {
      const sig = cycleSignature(item.evidence.cycle);
      const dedupeKey = `cycle:${sig}`;
      if (sig && seenKeys.has(dedupeKey)) continue;
      if (sig) seenKeys.add(dedupeKey);
    }

    // Deduplicate OSV advisories by (ruleId + package + lockfile)
    if (item.tool.name === "osv-scanner" && item.evidence.advisory) {
      const adv = item.evidence.advisory;
      const dedupeKey = `osv:${item.path}:${adv.packageName}:${adv.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
    }

    // Deduplicate identical (path + line + titlePrefix) between ts-ast and oxlint
    const astLineKey =
      item.dimension === DIMENSIONS.TYPE_CORRECTNESS && item.startLine
        ? `type:${item.path}:${item.startLine}:${String(item.ruleId).includes("any") ? "any" : item.ruleId}`
        : null;
    if (astLineKey) {
      if (seenKeys.has(astLineKey)) continue;
      seenKeys.add(astLineKey);
    }

    // Deduplicate copywriting findings across vale-copywriting and copywriting-audit
    if (item.dimension === DIMENSIONS.COPYWRITING && item.startLine) {
      const copyKey = `copy:${item.path}:${item.startLine}:${item.ruleId}`;
      if (seenKeys.has(copyKey)) continue;
      seenKeys.add(copyKey);
    }

    items.push(item);
  }

  // 2. Add static Quality / Testing / CI / Committed-.env / Inventory observations & findings
  if (testsSummary) {
    if (testsSummary.sourceFiles > 0 && testsSummary.testFiles === 0 && !testsSummary.truncated) {
      items.push(
        makeEvidenceItem({
          tool: { name: "slopcheck-classifier", version: "3.0.0" },
          ruleId: "no-tests",
          dimension: DIMENSIONS.TESTING_CI,
          commitSha,
          path: files["package.json"] ? "package.json" : (inventory && inventory.manifestPath) || "(repository)",
          fileRole: "production",
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: profile.applicationType === "cli-application" ? "low" : "medium",
          confidence: "medium",
          title: "No automated test files detected in the repository",
          summary: `0 test files across ${testsSummary.sourceFiles} source files.`,
        })
      );
    }
  }

  if (quality && quality.ciGates) {
    const ci = quality.ciGates;
    if (!testsSummary?.truncated && (ci.hasWorkflows || testsSummary?.testFiles > 0)) {
      const missing = [];
      if (!ci.runsTests) missing.push("automated tests");
      if (ci.hasTypeScript && profile.applicableChecks.typeSafety.applicable && !ci.runsTypecheck) missing.push("TypeScript typecheck");
      if (!ci.usesLockedInstall && ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"].some((path) => Object.hasOwn(files, path))) {
        missing.push("locked dependency install");
      }
      if (missing.length > 0) {
        items.push(
          makeEvidenceItem({
            tool: { name: "ci-audit", version: "3.0.0" },
            ruleId: "missing-ci-gates",
            dimension: DIMENSIONS.TESTING_CI,
            commitSha,
            path: ci.workflowFiles[0] || ".github/workflows/",
            fileRole: "production",
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: `Verify CI coverage for ${missing.join(" and ")}`,
            summary: ci.hasWorkflows
              ? `Existing workflow (${ci.workflowFiles.join(", ")}) has no recognised command for ${missing.join(" and ")}.`
              : "No GitHub Actions workflow found under .github/workflows/.",
          })
        );
      }
    }

    if (quality.testSurface && quality.testSurface.untestedCritical && quality.testSurface.untestedCritical.length > 0) {
      for (const critPath of quality.testSurface.untestedCritical.slice(0, 5)) {
        const role = profile.fileRoles[critPath] || "production";
        items.push(
          makeEvidenceItem({
            tool: { name: "test-seam-audit", version: "3.0.0" },
            ruleId: "untested-critical-path",
            dimension: DIMENSIONS.TESTING_CI,
            commitSha,
            path: critPath,
            fileRole: role,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: `Critical-path module lacks direct matching unit/integration test: ${critPath}`,
            summary: "Direct filename/import matching found no test referencing this critical endpoint or middleware directly; indirect E2E tests may still exist.",
          })
        );
      }
    }
  }

  // Inventory flags (strong copyleft, wildcard ranges, missing root licence)
  if (inventory && Array.isArray(inventory.flags)) {
    for (const flag of inventory.flags) {
      if (flag.name === "(package.json)") {
        // Optional metadata notice for private repos; inferred improvement only if open-source/transferable
        items.push(
          makeEvidenceItem({
            tool: { name: "inventory", version: "3.0.0" },
            ruleId: "missing-root-licence",
            dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
            commitSha,
            path: inventory.manifestPath || "package.json",
            fileRole: "production",
            classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
            severity: "low",
            confidence: "high",
            title: "Project licence field is not declared in package.json",
            summary: "Adding an explicit SPDX licence (or 'private': true + internal notice) clarifies ownership and IP rights at handover.",
          })
        );
        continue;
      }
      items.push(
        makeEvidenceItem({
          tool: { name: "inventory", version: "3.0.0" },
          ruleId: flag.severity === "high" ? "strong-copyleft-prod" : "wildcard-dependency-range",
          dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
          commitSha,
          path: inventory.manifestPath || "package.json",
          fileRole: "production",
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: flag.severity,
          confidence: "high",
          title: `${flag.severity === "high" ? "Strong copyleft" : "Unpinned wildcard range"}: ${flag.name}`,
          summary: flag.reason,
        })
      );
    }
  }

  // Filter web surface checks strictly by repository classification!
  if (surfaces) {
    // Design chrome / CSS tells in real production UI files (skip docs-template!)
    // Deduplicate against dedicated ui-design / impeccable findings if already reported.
    if (profile.applicableChecks.uiDesignAndCopy.applicable && surfaces.design && Array.isArray(surfaces.design.signals)) {
      const uiRulesSeen = new Set(items.filter((i) => i.dimension === DIMENSIONS.INTERFACE_DESIGN).map((i) => i.ruleId));
      for (const sig of surfaces.design.signals) {
        if (uiRulesSeen.has(sig.id)) continue;
        const realFiles = (sig.files || []).filter((f) => profile.fileRoles[f] !== "docs-template");
        if (realFiles.length === 0 && (sig.files || []).length > 0) continue;
        items.push(
          makeEvidenceItem({
            tool: { name: "surface-audit", version: "3.0.0" },
            ruleId: sig.id,
            dimension: DIMENSIONS.WEB_SURFACES,
            commitSha,
            path: realFiles[0] || "public/",
            fileRole: "production",
            classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
            severity: sig.severity || "low",
            confidence: "medium",
            title: sig.title,
            summary: `${sig.detail} ${sig.fix}`,
          })
        );
      }
    }

    // Commercial SEO & pricing discovery checks ONLY run for commercial SaaS/marketing sites!
    if (profile.applicableChecks.commercialSeoDiscovery.applicable && surfaces.growth && Array.isArray(surfaces.growth.signals)) {
      for (const sig of surfaces.growth.signals) {
        const realFiles = (sig.files || []).filter((f) => profile.fileRoles[f] !== "docs-template");
        if (realFiles.length === 0 && sig.id === "growth-missing-meta") continue;
        items.push(
          makeEvidenceItem({
            tool: { name: "surface-audit", version: "3.0.0" },
            ruleId: sig.id,
            dimension: DIMENSIONS.WEB_SURFACES,
            commitSha,
            path: realFiles[0] || "public/",
            fileRole: "production",
            classification: sig.id === "growth-missing-meta" ? CLASSIFICATIONS.INFERRED_RISK : CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
            severity: sig.severity || "low",
            confidence: "medium",
            title: sig.title,
            summary: `${sig.detail} ${sig.fix}`,
          })
        );
      }
    }
  }

  // 4. Coverage gaps & Scanner Failures propagation
  const coverageGaps = [];
  if (testsSummary?.truncated) {
    coverageGaps.push({ tool: "snapshot", status: SCANNER_STATUS.PARTIAL, dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      reason: "Some repository entries exceeded snapshot limits or could not be included." });
  }
  for (const run of scannerRuns) {
    if ([SCANNER_STATUS.FAILED, SCANNER_STATUS.UNAVAILABLE, SCANNER_STATUS.PARTIAL].includes(run.status)) {
      coverageGaps.push({
        tool: run.tool,
        status: run.status,
        dimension: dimensionForToolFallback(run.tool),
        reason: run.error || run.reason || "Scanner did not complete",
      });
    }
  }

  // 5. Rollup all Assessment Dimensions
  const dimensions = Object.values(DIMENSIONS).map((dimId) => {
    const dimItems = items.filter((i) => i.dimension === dimId && i.triage.status !== TRIAGE_STATUS.SUPPRESSED);
    const confirmed = dimItems.filter((i) => i.classification === CLASSIFICATIONS.CONFIRMED_DEFECT);
    const simplifications = dimItems.filter((i) => i.classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION);
    const inferred = dimItems.filter((i) => i.classification === CLASSIFICATIONS.INFERRED_RISK);
    const optional = dimItems.filter((i) => i.classification === CLASSIFICATIONS.OPTIONAL_IMPROVEMENT);
    const observations = dimItems.filter((i) => i.classification === CLASSIFICATIONS.OBSERVATION);

    const dimGaps = coverageGaps.filter((g) => g.dimension === dimId);
    const applicableCheck =
      dimId === DIMENSIONS.TYPE_CORRECTNESS
        ? { applicable: profile.applicableChecks.typeSafety.applicable || profile.applicableChecks.ruff?.applicable === true }
        : dimId === DIMENSIONS.WEB_SURFACES
          ? profile.applicableChecks.uiDesignAndCopy
          : dimId === DIMENSIONS.INTERFACE_DESIGN
            ? (profile.applicableChecks.impeccable || profile.applicableChecks.uiDesignAndCopy)
            : dimId === DIMENSIONS.COPYWRITING
              ? (profile.applicableChecks.copywriting || profile.applicableChecks.uiDesignAndCopy)
              : dimId === DIMENSIONS.PRODUCT_JOURNEYS
                ? (profile.applicableChecks.productJourneys || { applicable: true })
                : { applicable: true };

    let status;
    if (applicableCheck && applicableCheck.applicable === false) {
      status = "Not applicable";
    } else if (confirmed.length > 0) {
      status = dimGaps.length > 0 ? "Fix now (partial coverage)" : "Fix now";
    } else if (inferred.length > 0) {
      status = dimGaps.length > 0 ? "Investigate (partial coverage)" : "Investigate";
    } else if (simplifications.length > 0) {
      status = dimGaps.length > 0 ? "Simplify (partial coverage)" : "Simplify";
    } else if (dimGaps.length > 0) {
      status = "Partial coverage";
    } else if (optional.length > 0) {
      status = "Improve later";
    } else {
      status = "Working well";
    }

    return {
      id: dimId,
      label: dimId === DIMENSIONS.TYPE_CORRECTNESS && !profile.applicableChecks.typeSafety.applicable
        ? "Code correctness" : DIMENSION_LABELS[dimId],
      status,
      applicable: !(applicableCheck && applicableCheck.applicable === false),
      confirmedCount: confirmed.length,
      simplificationCount: simplifications.length,
      inferredCount: inferred.length,
      optionalCount: optional.length,
      improvementCount: optional.length,
      observationCount: observations.length,
      coverageGaps: dimGaps,
      topItems: [...confirmed, ...simplifications, ...inferred, ...optional].slice(0, 6),
    };
  });

  const areas = Object.values(ASSESSMENT_AREAS).map((area) => {
    const areaDims = dimensions.filter((d) => area.dimensions.includes(d.id));
    const applicable = areaDims.some((d) => d.applicable);
    const confirmedCount = areaDims.reduce((s, d) => s + d.confirmedCount, 0);
    const simplificationCount = areaDims.reduce((s, d) => s + d.simplificationCount, 0);
    const inferredCount = areaDims.reduce((s, d) => s + d.inferredCount, 0);
    const optionalCount = areaDims.reduce((s, d) => s + d.optionalCount, 0);
    const gapCount = areaDims.reduce((s, d) => s + d.coverageGaps.length, 0);
    let status = "Working well";
    if (!applicable) status = "Not applicable";
    else if (confirmedCount > 0) status = "Fix now";
    else if (inferredCount > 0) status = "Investigate";
    else if (simplificationCount > 0) status = "Simplify";
    else if (gapCount > 0) status = "Partial coverage";
    else if (optionalCount > 0) status = "Improve later";
    return {
      id: area.id,
      label: area.label,
      applicable,
      status,
      confirmedCount,
      simplificationCount,
      inferredCount,
      optionalCount,
      gapCount,
    };
  });

  const confirmedDefects = items.filter(
    (i) => i.classification === CLASSIFICATIONS.CONFIRMED_DEFECT && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const recommendedSimplifications = items.filter(
    (i) => i.classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const inferredRisks = items.filter(
    (i) => i.classification === CLASSIFICATIONS.INFERRED_RISK && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const optionalImprovements = items.filter(
    (i) => i.classification === CLASSIFICATIONS.OPTIONAL_IMPROVEMENT && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const observations = items.filter(
    (i) => i.classification === CLASSIFICATIONS.OBSERVATION || i.triage.status !== TRIAGE_STATUS.ACTIVE
  );

  // Positive verified signals ("What is working well")
  const workingWell = [];
  if (profile.tsconfig && profile.tsconfig.present && profile.tsconfig.effectiveStrict === true) {
    const presetNote = profile.tsconfig.extendsChain && profile.tsconfig.extendsChain.length > 0
      ? ` (${profile.tsconfig.extendsChain.join(", ")})`
      : "";
    workingWell.push(`TypeScript strict mode is enabled${presetNote}.`);
  }
  const generatedCopy = items.find((item) => item.ruleId === "generated-source-copy");
  if (generatedCopy) workingWell.push(generatedCopy.summary);
  const tsAstOk = scannerRuns.some((r) => r.tool === "typescript-ast" && r.status === SCANNER_STATUS.OK);
  const depOk = scannerRuns.some((r) => r.tool === "dependency-cruiser" && r.status === SCANNER_STATUS.OK);
  const hasRuntimeCycles = items.some((i) => i.ruleId && /circular-dependency/i.test(i.ruleId));
  if ((tsAstOk || depOk) && !hasRuntimeCycles) {
    workingWell.push("No runtime import cycles were found in the analysed JS/TS module graph.");
  }
  const gitleaksOk = scannerRuns.some((r) => r.tool === "gitleaks" && r.status === SCANNER_STATUS.OK);
  const confirmedSecrets = confirmedDefects.filter((i) => i.dimension === DIMENSIONS.SECRETS_SECURITY);
  if (gitleaksOk && confirmedSecrets.length === 0) {
    workingWell.push("No confirmed production credentials or private keys were found by Gitleaks.");
  }
  const osvOk = scannerRuns.some((r) => r.tool === "osv-scanner" && r.status === SCANNER_STATUS.OK);
  const osvVulns = items.filter((i) => i.tool?.name === "osv-scanner");
  if (osvOk && osvVulns.length === 0) {
    workingWell.push("OSV-Scanner returned no advisories for the dependency versions it checked.");
  }
  if (osvVulns.length && osvVulns.every((item) => item.evidence.advisory?.scope === "development-only")) {
    workingWell.push("The dependency lock keeps the flagged development tools separate from the shipped package.");
  }
  if (testsSummary && testsSummary.testFiles > 0) {
    workingWell.push(`${testsSummary.testFiles} automated test file${testsSummary.testFiles === 1 ? "" : "s"} present.`);
  }
  if (
    quality &&
    quality.ciGates &&
    quality.ciGates.hasWorkflows &&
    quality.ciGates.runsTests &&
    testsSummary &&
    testsSummary.testFiles > 0
  ) {
    workingWell.push(`CI workflows define automated test commands (${quality.ciGates.workflowFiles.join(", ")}).`);
  }

  return {
    items,
    confirmedDefects,
    recommendedSimplifications,
    inferredRisks,
    optionalImprovements,
    observations,
    workingWell,
    corroboratedHotspots: [],
    coverageGaps,
    dimensions,
    areas,
  };
}
