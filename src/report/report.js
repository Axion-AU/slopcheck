/* Report model (v3 assessment + fallback inline classification).
 *
 * Consumes either a full multi-scanner `assessment` (from nexus-debian runner /
 * CLI orchestrator) or inline static `analysis` + `tree`, producing the exact
 * model consumed by the PDF renderer, Markdown backlog builder, and tests.
 */

import { gradeFor } from "../analysis.js";
import { classifyRepository } from "../engine/classify.js";
import { formatLocation } from "../engine/schema.js";
import { buildInventory } from "./inventory.js";
import { buildPlan } from "./plan.js";
import { analyseArchitecture } from "./architecture.js";
import { analyseQuality } from "./quality.js";
import { analyseSurfaces } from "./surfaces.js";
import { buildExecutiveOverview } from "./executive.js";
import { buildBacklog, renderBacklogMarkdown } from "./backlog.js";
import { summariseCrossProject } from "../repo/sources.js";

export const REPORT_VERSION = "2.0.0";

const BOUNDARY = [
  "This report is a heuristic review of a codebase at one point in time. It is not a security audit, not a penetration test, and not legal or professional advice.",
  "Every finding is tied to something observed in the repository and states its own limitation. A finding is a place to look, not a proven defect.",
  "A clean result means the checks that executed found no matching issues. It does not mean the software is safe, correct, or fit for purpose. Nothing here is a guarantee.",
  "Static analysis reads source and configuration text. It cannot verify live runtime behaviour, infrastructure configuration, or external service state.",
];

const FULL_TREE_GRADE_LINES = {
  "Clean enough":
    "Nothing structural stands out in the full tree. That is not a clean bill of health: it means the executed checks found no matching defects.",
  "Ship with fixes":
    "A handful of fixable gaps. Clear the confirmed high-severity items before a real customer depends on this code.",
  "Fix before customers":
    "The code works, but it is carrying debt that will slow maintenance and hide bugs.",
  Risky:
    "Multiple confirmed risks or missing verification seams appear across the tree. Budget for targeted remediation.",
  "Do not ship this yet":
    "Multiple high-severity patterns appear in production code. Complete a stop-and-fix pass before onboarding customers.",
};

const METHOD = [
  "Classified repository languages, frameworks, package ecosystem, interface purpose, inherited TypeScript configuration, and file roles (production, test, fixture, script, docs) before running tools.",
  "Executed open-source static engineering scanners (Gitleaks, OSV-Scanner, Oxlint, TypeScript AST, dependency-cruiser, Lizard, Ruff, Trivy, and Opengrep where installed) with zero execution of untrusted repository code.",
  "Ran Impeccable static UI detection and CSS/markup/component inspection across HTML, CSS, Astro, JSX/TSX, Vue, and Svelte interfaces.",
  "Extracted visible user-facing copy (excluding code comments and test fixtures) for Vale plain-language and structural copywriting checks.",
  "Mapped static routes, forms, links, and redirects into candidate user journeys while explicitly preserving auth, consent, payment, and destructive-action safeguards.",
];

function countBySeverity(findings, severity) {
  return findings.filter((finding) => finding.severity === severity).length;
}

function evidenceToFindingGroups(assessment) {
  const { confirmedDefects, inferredRisks } = assessment.triaged;
  const buckets = new Map();

  for (const item of [...confirmedDefects, ...inferredRisks]) {
    const key = `${item.dimension}:${item.ruleId}:${item.classification}`;
    if (!buckets.has(key)) {
      buckets.set(key, {
        id: item.ruleId,
        severity: item.severity,
        classification: item.classification,
        points: item.severity === "high" ? 16 : item.severity === "medium" ? 8 : 3,
        title: item.title,
        checked: `Verified by ${item.tool.name}${item.tool.version ? ` (${item.tool.version})` : ""} against classified repository files.`,
        why: item.summary,
        confidence: item.confidence,
        limitation: item.triage && item.triage.reason
          ? item.triage.reason
          : "Static analysis observation; confirm operational context during remediation.",
        evidence: [],
      });
    }
    const group = buckets.get(key);
    const loc = formatLocation(item);
    if (loc && !group.evidence.includes(loc) && group.evidence.length < 6) {
      group.evidence.push(loc);
    }
  }

  return [...buckets.values()].sort(
    (a, b) => b.points - a.points || (a.title < b.title ? -1 : 1)
  );
}

function filterLegacyFindingsWithClassification(rawFindings, classification, tree) {
  const files = (tree && tree.files) || {};
  return rawFindings.filter((f) => {
    if (f.id === "strict-off" && classification.tsconfig.effectiveStrict === true) {
      return false;
    }
    if (f.id === "secret-pattern" && Array.isArray(f.evidence) && f.evidence.length > 0) {
      // Drop finding if EVERY cited file is a test/verification/fixture file with synthetic/mock hints
      const allSynthetic = f.evidence.every((p) => {
        const role = classification.fileRoles[p];
        const text = String(files[p] || "");
        return (
          role === "test" ||
          role === "fixture" ||
          role === "verification-script" ||
          /\b(?:synthetic preview only|mock-key|mock-signing-secret|dummy)\b/i.test(text)
        );
      });
      if (allSynthetic) return false;
    }
    return true;
  });
}

function postureFor({ score, findings, backlog, quality, assessment }) {
  if (assessment && assessment.reasoning && assessment.reasoning.posture) {
    return assessment.reasoning.posture;
  }
  const wave1Count = backlog.waves[0].tickets.length;
  const highFindings = countBySeverity(findings, "high");
  if (wave1Count > 0 || highFindings > 0 || score >= 70) {
    return {
      label: "Stabilise before scaling",
      guidance: `Complete the ${wave1Count || highFindings} Wave 1 risk items and lock down CI test gates before onboarding new paying users or taking on major feature work.`,
    };
  }
  if (score >= 30 || (quality && quality.ciGates && !quality.ciGates.runsTests)) {
    return {
      label: "Targeted remediation",
      guidance: "The codebase is workable. Schedule Wave 2 verification seams before adding features, then pay down Wave 3 debt incrementally.",
    };
  }
  return {
    label: "Maintain and verify",
    guidance: "Core structural hygiene is in place. Keep CI gates strict and work through the remaining low-severity items as surrounding files change.",
  };
}

function headlineFor({ score, findings, repoName, assessment }) {
  if (assessment && assessment.triaged) {
    const confirmedHigh = assessment.triaged.confirmedDefects.filter((d) => d.severity === "high").length;
    const confirmedTotal = assessment.triaged.confirmedDefects.length;
    if (confirmedTotal === 0 && assessment.triaged.inferredRisks.length === 0) {
      return `No confirmed defects or open investigations were found in ${repoName}. Review the scanner coverage table for verification boundaries.`;
    }
    if (confirmedHigh > 0) {
      return `${confirmedHigh} high-severity confirmed defect${confirmedHigh === 1 ? "" : "s"} identified in ${repoName}. Address Wave 1 items before scaling.`;
    }
    return `${confirmedTotal} confirmed defect${confirmedTotal === 1 ? "" : "s"} and ${assessment.triaged.inferredRisks.length} investigation items across ${repoName}.`;
  }

  const high = countBySeverity(findings, "high");
  if (findings.length === 0) {
    return `No structural problems were found in ${repoName}. That is the floor of what these checks can say, not a clean bill of health.`;
  }
  if (high > 0) {
    return `${high} high-severity ${high === 1 ? "issue would" : "issues would"} affect reliability in ${repoName}. Fix those before scaling.`;
  }
  if (score >= 50) {
    return `${repoName} has debt worth budgeting for before more customers arrive.`;
  }
  if (score >= 30) {
    return `${repoName} is close to shippable. The fixes below are small and specific.`;
  }
  return `${repoName} is in reasonable structural shape. The items below are targeted clean-up.`;
}

function leadFor({ score, grade, coverage, repoName, classification, assessment }) {
  const files = coverage.analysedFiles;
  const appLabel = classification ? `${classification.applicationType} (${classification.languages.join(", ") || "mixed"})` : "repository";
  if (assessment) {
    if (assessment.reasoning && assessment.reasoning.executiveNote) {
      return `Analysed ${files} files from ${repoName} (${appLabel}). ${assessment.reasoning.executiveNote}`;
    }
    return `Analysed ${files} files from ${repoName} (${appLabel}). Items below follow verified evidence and priority order.`;
  }
  return (
    `We read ${files} file${files === 1 ? "" : "s"} from ${repoName} (${appLabel}, heuristic index ${score}/100, "${grade.label}"). ` +
    `Items below are ordered into a plan so the highest-leverage remediation lands first.`
  );
}

function buildAdjudicatedModel({ assessment, backlog, repoName }) {
  const {
    confirmedDefects,
    recommendedSimplifications = [],
    inferredRisks,
    optionalImprovements,
    observations,
    coverageGaps,
    workingWell,
    areas = [],
  } = assessment.triaged;
  const tickets = backlog.tickets || [];

  const immediateActions = tickets.filter((t) => t.kind === "remediation");
  const investigations = tickets.filter((t) => t.kind === "investigation");
  const simplificationTickets = tickets.filter((t) => t.kind === "simplification");

  // Group optional improvements cleanly for scannability without hiding items
  const optGroups = new Map();
  for (const item of optionalImprovements) {
    const key = `${item.tool.name}:${item.ruleId}`;
    if (!optGroups.has(key)) {
      optGroups.set(key, {
        ruleId: item.ruleId,
        tool: item.tool.name,
        title: item.title,
        count: 0,
        locations: [],
      });
    }
    const g = optGroups.get(key);
    g.count++;
    const loc = formatLocation(item);
    if (loc && !g.locations.includes(loc) && g.locations.length < 5) g.locations.push(loc);
  }
  const simplifications = [...recommendedSimplifications, ...optionalImprovements.filter((item) => item.evidence?.deletion)];
  const improvementsLater = [...optGroups.values()].sort((a, b) => b.count - a.count);

  let verdictLabel = "Working well";
  let verdictSummary = `The executed checks found no work that needs action in ${repoName}.`;
  if (immediateActions.some((t) => t.severity === "high" || t.wave === 1)) {
    verdictLabel = "Fix now";
    verdictSummary = `${immediateActions.length} confirmed action item${immediateActions.length === 1 ? "" : "s"} need attention before scaling. Start with ${immediateActions[0].id}.`;
  } else if (immediateActions.length > 0) {
    verdictLabel = "Targeted fixes";
    verdictSummary = `${immediateActions.length} confirmed fix${immediateActions.length === 1 ? "" : "es"}, ${investigations.length} check${investigations.length === 1 ? "" : "s"}, and ${simplificationTickets.length} simplification${simplificationTickets.length === 1 ? "" : "s"} identified. Review the backlog in order.`;
  } else if (investigations.length > 0 || coverageGaps.length > 0 || confirmedDefects.length > 0) {
    verdictLabel = "Investigate";
    verdictSummary = `${investigations.length} open investigation${investigations.length === 1 ? "" : "s"}${simplificationTickets.length ? `, ${simplificationTickets.length} simplification${simplificationTickets.length === 1 ? "" : "s"}` : ""}, and ${coverageGaps.length} coverage gap${coverageGaps.length === 1 ? "" : "s"} need review before sign-off.`;
    if (confirmedDefects.length > 0 && immediateActions.length === 0) {
      verdictSummary += " Review confirmed evidence in the technical findings before choosing a fix.";
    }
  } else if (simplificationTickets.length > 0) {
    verdictLabel = "Simplify";
    verdictSummary = `No confirmed defects found. ${simplificationTickets.length} simplification opportunit${simplificationTickets.length === 1 ? "y" : "ies"} identified across code, design, copy, or journeys.`;
  } else if (improvementsLater.length > 0) {
    verdictLabel = "Improve later";
    verdictSummary = `No open remediation or investigation tickets. ${optionalImprovements.length} optional clean-up item${optionalImprovements.length === 1 ? "" : "s"} can wait.`;
  }

  const firstTicket = immediateActions[0] || tickets[0] || null;
  const nextAction = firstTicket
    ? {
        id: firstTicket.id,
        title: `Start ${firstTicket.id}: ${firstTicket.title}`,
        action: firstTicket.action,
        location: firstTicket.locations && firstTicket.locations[0] ? firstTicket.locations[0] : null,
        effort: firstTicket.effort,
      }
    : {
        id: null,
        title: coverageGaps.length > 0 ? `Review coverage: ${coverageGaps[0].tool}` : "Keep the current design",
        action:
          coverageGaps.length > 0
            ? coverageGaps[0].reason
            : "No urgent work is required. Review optional maintenance notes when touching those files.",
        location: null,
        effort: { min: 0, max: 1 },
      };

  return {
    verdictLabel,
    verdictSummary,
    areas,
    workingWell: (workingWell || []).slice(0, 6),
    nextAction,
    immediateActions,
    investigations,
    simplificationTickets,
    improvementsLater,
    simplifications,
    effortTotal: backlog.totalEffort,
    counts: {
      fixNow: immediateActions.length,
      investigate: investigations.length,
      simplify: simplificationTickets.length,
      improveLater: improvementsLater.length,
      optionalItems: optionalImprovements.length,
      confirmedSignals: confirmedDefects.length,
      simplificationSignals: recommendedSimplifications.length,
      inferredSignals: inferredRisks.length,
      observations: observations.length,
      coverageGaps: coverageGaps.length,
    },
  };
}

/**
 * @param {object} input
 */
export function buildReport({
  repo,
  analysis,
  tree,
  orderId,
  generatedAt = new Date(),
  ref,
  assessment = null,
  projects = null,
  duplicates = null,
  projectLabel = null,
}) {
  if (!repo || !repo.owner || !repo.repo) throw new Error("buildReport requires repo {owner, repo}");
  if (!assessment && (!analysis || !Array.isArray(analysis.findings))) {
    throw new Error("buildReport requires analysis.findings or assessment");
  }

  ref ??= assessment?.commitSha && assessment.commitSha !== "default-branch" ? assessment.commitSha : "default branch";
  const repoName = projectLabel || `${repo.owner}/${repo.repo}`;
  const classification = (assessment && assessment.profile) || classifyRepository(tree);

  const inventory = (assessment && assessment.inventory) || buildInventory(tree);
  const architecture = (assessment && assessment.architecture) || analyseArchitecture(tree);
  const quality = (assessment && assessment.quality) || analyseQuality(tree);
  if (quality && quality.typeIntegrity && classification.tsconfig.present) {
    quality.typeIntegrity.strict = classification.tsconfig.effectiveStrict === true;
    quality.typeIntegrity.effectiveStrict = classification.tsconfig.effectiveStrict;
  }
  const surfaces = (assessment && assessment.surfaces) || analyseSurfaces(tree);

  const rawFindings = analysis && Array.isArray(analysis.findings) ? analysis.findings : [];
  const findings = assessment
    ? evidenceToFindingGroups(assessment)
    : filterLegacyFindingsWithClassification(rawFindings, classification, tree);

  const plan = buildPlan(findings);
  const backlog = buildBacklog({
    assessment,
    findings,
    architecture,
    quality,
    surfaces,
    inventory,
    repoName,
    ref,
  });

  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = (tree && tree.files) || {};

  const coverage = {
    treeFiles: tree?.treeFiles ?? paths.length,
    analysedFiles: tree?.analysedFiles ?? Object.keys(files).length,
    omissions: tree?.omissions || null,
    sourceFiles:
      assessment?.sourceFiles ?? ((analysis && analysis.coverage && analysis.coverage.sourceFiles) ||
      paths.filter((p) => classification.fileRoles[p] === "production" || classification.fileRoles[p] === "framework-entrypoint").length),
    testFiles:
      assessment?.testFiles ?? ((analysis && analysis.coverage && analysis.coverage.testFiles) ||
      paths.filter((p) => classification.fileRoles[p] === "test").length),
    truncated: !!(tree && tree.truncated),
    bytesRead: (tree && tree.bytesRead) || 0,
  };

  const totals = {
    findings: findings.length,
    high: countBySeverity(findings, "high"),
    medium: countBySeverity(findings, "medium"),
    low: countBySeverity(findings, "low"),
  };

  const productModel = (assessment && assessment.productModel) || null;
  const adjudicated = assessment ? buildAdjudicatedModel({ assessment, backlog, repoName }) : null;
  const executive = adjudicated ? buildExecutiveOverview({ classification, adjudicated, backlog, productModel }) : null;

  // Single source of truth: v3 adjudicated reports drop legacy regex risk scores/grades
  const rawScore = adjudicated
    ? null
    : analysis && Number.isFinite(analysis.score)
      ? Math.min(100, analysis.score)
      : Math.min(100, findings.reduce((s, f) => s + (f.points || 5), 0));
  const baseGrade = adjudicated
    ? null
    : analysis && analysis.grade
      ? analysis.grade
      : gradeFor(rawScore);

  const grade = baseGrade
    ? {
        ...baseGrade,
        line: FULL_TREE_GRADE_LINES[baseGrade.label] || baseGrade.line,
      }
    : null;

  if (adjudicated) {
    plan.total = backlog.totalEffort;
    plan.band = `${backlog.totalEffort.min}-${backlog.totalEffort.max} hours across ${backlog.tickets.length} ticket${backlog.tickets.length === 1 ? "" : "s"}`;
  }

  const summary = {
    headline: headlineFor({ score: rawScore, findings, repoName, assessment }),
    lead: leadFor({ score: rawScore, grade, coverage, repoName, classification, assessment }),
    topActions: adjudicated
      ? backlog.tickets.slice(0, 3).map((t, i) => ({
          order: i + 1,
          title: `${t.id}: ${t.title}`,
          effort: t.effort,
          fix: t.action,
          why: t.issue,
        }))
      : plan.steps.slice(0, 3).map((step) => ({
          order: step.order,
          title: step.title,
          effort: step.effort,
          fix: step.fix,
          why: step.why,
        })),
    totals,
    effort: adjudicated ? backlog.totalEffort : plan.total,
    effortBand: adjudicated ? plan.band : plan.band,
    inventoryLine:
      inventory.manifestPath && !inventory.manifestParsed
        ? inventory.limits
        : inventory.declared.total === 0
        ? "No dependencies were enumerated in the manifest inventory."
        : `${inventory.declared.total} declared dependencies (${inventory.declared.prod} production, ${inventory.declared.dev} development); ` +
          `${inventory.licences.length} distinct licences or licence absences; ${inventory.flags.length} flagged for review.`,
  };

  const decisionPosture = adjudicated
    ? { label: adjudicated.verdictLabel, guidance: adjudicated.verdictSummary }
    : postureFor({ score: rawScore, findings, backlog, quality, assessment });

  const report = {
    version: adjudicated ? assessment.version || "4.0.0" : REPORT_VERSION,
    assessmentProfile: assessment ? assessment.assessmentProfile || "standard-79" : null,
    meta: {
      orderId,
      repository: repoName,
      ref,
      snapshot: tree?.snapshot || null,
      generatedAt: generatedAt.toISOString(),
      generatedAtLabel: formatDate(generatedAt),
      projects: projects || null,
      projectCount: projects ? projects.length : 1,
    },
    projects: projects || null,
    crossProject: projects
      ? {
          duplicates: duplicates || [],
          summary: summariseCrossProject(projects, duplicates || [], tree),
        }
      : null,
    score: rawScore,
    grade,
    decisionPosture,
    adjudicated,
    executive,
    classification,
    productModel,
    areas: assessment && assessment.triaged ? assessment.triaged.areas : null,
    scannerRuns: assessment ? assessment.scannerRuns : null,
    resourceMetrics: assessment ? assessment.resourceMetrics : null,
    dimensions: assessment && assessment.triaged ? assessment.triaged.dimensions : null,
    coverageGaps: assessment && assessment.triaged ? assessment.triaged.coverageGaps : [],
    triaged: assessment ? assessment.triaged : null,
    reasoning: assessment ? assessment.reasoning : null,
    coverage,
    summary,
    findings,
    plan: { steps: plan.steps, total: plan.total, band: plan.band },
    architecture,
    quality,
    surfaces,
    backlog,
    inventory,
    boundary: BOUNDARY,
    method: METHOD,
  };

  report.backlogMarkdown = renderBacklogMarkdown(report);
  return report;
}

export function formatDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return new Intl.DateTimeFormat("en-AU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Australia/Melbourne",
  }).format(d);
}

/** The paid download and the assessment command share one evidence format. */
export function serialiseAssessment(report) {
  return JSON.stringify({
    version: report.version,
    assessmentProfile: report.assessmentProfile,
    meta: report.meta,
    projects: report.projects,
    crossProject: report.crossProject,
    verdict: report.decisionPosture,
    executive: report.executive,
    adjudicated: report.adjudicated,
    areas: report.areas,
    productModel: report.productModel,
    classification: report.classification,
    coverage: report.coverage,
    dimensions: report.dimensions,
    scannerRuns: report.scannerRuns,
    coverageGaps: report.coverageGaps,
    backlog: report.backlog,
    evidence: report.triaged?.items || [],
    resourceMetrics: report.resourceMetrics,
  }, null, 2);
}
