/* Report model: analysis + inventory -> the object the PDF renderer consumes.
 *
 * Kept separate from rendering so the same report can be attached, served over
 * a signed link, or asserted on in tests without touching PDF layout.
 */

import { buildInventory } from "./inventory.js";
import { buildPlan } from "./plan.js";

export const REPORT_VERSION = "2.0.0";

const BOUNDARY = [
  "This report is a heuristic review of a codebase at one point in time. It is not a security audit, not a penetration test, and not legal or professional advice.",
  "Every finding is tied to something observed in the repository and states its own limitation. A finding is a place to look, not a proven defect.",
  "A clean result means the checks below found nothing. It does not mean the software is safe, correct, or fit for purpose. Nothing here is a guarantee.",
  "The analysis reads source and configuration text. It cannot see runtime behaviour, infrastructure configuration, credentials in use, or the internals of installed dependencies.",
];

/** analysis.js grade copy is written for the 40-file browser sample; the paid
 * report reads the whole tree, so the phrasing must not say "sample". */
const FULL_TREE_GRADE_LINES = {
  "Clean enough":
    "Nothing structural stands out in the full tree. That is not a clean bill of health: it means the patterns these checks look for are absent.",
  "Ship with fixes":
    "A handful of fixable gaps. Clear the high-severity items before a real customer depends on this code.",
  "Fix before customers":
    "The code works, but it is carrying debt that will slow every change and hide every bug.",
  Risky:
    "Several patterns that make production incidents likely and diagnosis slow. Budget for remediation, not just fixes.",
  "Do not ship this yet":
    "Multiple high-severity patterns appear in the tree. This needs a stop-and-fix pass before the code takes customer data or money.",
};

const METHOD = [
  "Downloaded the repository source at the branch head and read every text file in the tree, not a sample.",
  "Ran eleven structural checks: test presence and density, TypeScript escape hatches, strict mode, committed environment files, key-shaped strings, committed build output, lockfile presence and agreement, unsafe HTML and dynamic execution, file size, and dependency declarations.",
  "Read package.json and the lockfile to inventory dependencies, resolved versions and licences.",
  "Ordered the findings into a remediation plan by severity, then by effort, so the cheapest high-impact work comes first.",
];

function countBySeverity(findings, severity) {
  return findings.filter((finding) => finding.severity === severity).length;
}

function headlineFor({ score, findings, repoName }) {
  const high = countBySeverity(findings, "high");
  if (findings.length === 0) {
    return `No structural problems were found in ${repoName}. That is the floor of what these checks can say, not a clean bill of health.`;
  }
  if (high > 0) {
    return `${high} high-severity ${high === 1 ? "issue would" : "issues would"} land on a paying customer of ${repoName}. Fix those before taking money.`;
  }
  if (score >= 50) {
    return `${repoName} has debt worth budgeting for before more customers arrive.`;
  }
  if (score >= 30) {
    return `${repoName} is close to shippable. The fixes below are small and specific.`;
  }
  return `${repoName} is in reasonable structural shape. The items below are clean-up, not emergencies.`;
}

function leadFor({ score, grade, coverage, repoName }) {
  const files = coverage.analysedFiles;
  return (
    `We read ${files} file${files === 1 ? "" : "s"} from ${repoName} and scored it ${score} of 100. ` +
    `The grade is "${grade.label}". The findings below are ordered into a plan: working down the list ` +
    `closes the cheapest risks first. Nothing here calls for a rewrite.`
  );
}

/**
 * @param {object} input
 * @param {{owner: string, repo: string}} input.repo
 * @param {object} input.analysis result of analyse()
 * @param {object} input.tree {paths, files, truncated, bytesRead}
 * @param {string} input.orderId
 * @param {Date} [input.generatedAt]
 * @param {string} [input.ref]
 */
export function buildReport({ repo, analysis, tree, orderId, generatedAt = new Date(), ref = "default branch" }) {
  if (!repo || !repo.owner || !repo.repo) throw new Error("buildReport requires repo {owner, repo}");
  if (!analysis || !Array.isArray(analysis.findings)) throw new Error("buildReport requires analysis.findings");

  const repoName = `${repo.owner}/${repo.repo}`;
  const inventory = buildInventory(tree);
  const plan = buildPlan(analysis.findings);

  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = (tree && tree.files) || {};

  const coverage = {
    treeFiles: paths.length,
    analysedFiles: Object.keys(files).length,
    sourceFiles: analysis.coverage ? analysis.coverage.sourceFiles : 0,
    testFiles: analysis.coverage ? analysis.coverage.testFiles : 0,
    truncated: !!(tree && tree.truncated),
    bytesRead: (tree && tree.bytesRead) || 0,
  };

  const totals = {
    findings: analysis.findings.length,
    high: countBySeverity(analysis.findings, "high"),
    medium: countBySeverity(analysis.findings, "medium"),
    low: countBySeverity(analysis.findings, "low"),
  };

  const grade = {
    ...analysis.grade,
    line: FULL_TREE_GRADE_LINES[analysis.grade.label] || analysis.grade.line,
  };

  const summary = {
    headline: headlineFor({ score: analysis.score, findings: analysis.findings, repoName }),
    lead: leadFor({ score: analysis.score, grade, coverage, repoName }),
    topActions: plan.steps.slice(0, 3).map((step) => ({
      order: step.order,
      title: step.title,
      effort: step.effort,
      fix: step.fix,
      why: step.why,
    })),
    totals,
    effort: plan.total,
    effortBand: plan.band,
    inventoryLine:
      inventory.declared.total === 0
        ? "No dependency manifest was found, so there is no dependency inventory for this project."
        : `${inventory.declared.total} declared dependencies (${inventory.declared.prod} production, ${inventory.declared.dev} development); ` +
          `${inventory.licences.length} distinct licences or licence absences; ${inventory.flags.length} flagged for review.`,
  };

  return {
    version: REPORT_VERSION,
    meta: {
      orderId,
      repository: repoName,
      ref,
      generatedAt: generatedAt.toISOString(),
      generatedAtLabel: formatDate(generatedAt),
    },
    score: analysis.score,
    grade,
    coverage,
    summary,
    findings: analysis.findings,
    plan: { steps: plan.steps, total: plan.total, band: plan.band },
    inventory,
    boundary: BOUNDARY,
    method: METHOD,
  };
}

export function formatDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  // The buyer is in Australia; the date on the cover should be their date, not UTC.
  return new Intl.DateTimeFormat("en-AU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Australia/Melbourne",
  }).format(d);
}
