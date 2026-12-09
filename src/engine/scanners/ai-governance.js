/* AI agent instruction and development workflow governance scanner (#28).
 *
 * Inspects AGENTS.md (root & nested), CLAUDE.md, GEMINI.md,
 * .github/copilot-instructions.md, .cursor/rules/*, and CI workflow files.
 * Absent AI instructions are strictly informational (OBSERVATION, zero score
 * penalty). Never penalises valid branching workflows (Git Flow, GitHub Flow,
 * trunk-based). Treats instruction files purely as untrusted static text.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";

const INSTRUCTION_PATTERNS = [
  { kind: "AGENTS.md", re: /(?:^|\/)AGENTS\.md$/i },
  { kind: "CLAUDE.md", re: /(?:^|\/)CLAUDE\.md$/i },
  { kind: "GEMINI.md", re: /(?:^|\/)GEMINI\.md$/i },
  { kind: "copilot-instructions", re: /^\.github\/copilot-instructions\.md$/i },
  { kind: "cursor-rules", re: /^(?:\.cursorrules|\.cursor\/rules\/.+)$/i },
];

function classifyTopics(text) {
  const s = String(text || "");
  return {
    architecture: /\b(?:architecture|module|directory|structure|layer|boundary|entrypoints?)\b/i.test(s),
    testing: /\b(?:test|npm test|pytest|vitest|jest|node --test|cargo test|go test)\b/i.test(s),
    security: /\b(?:secret|credential|auth|permission|sanitiz|ssrf|injection|env)\b/i.test(s),
    branching: /\b(?:branch|pull request|\bpr\b|git flow|github flow|trunk|merge|release|commit)\b/i.test(s),
    deployment: /\b(?:deploy|release|wrangler|docker|ci|build|rollback)\b/i.test(s),
  };
}

function inspectCiWorkflows(files, paths) {
  const workflows = paths.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(p));
  let hasTests = false;
  let hasSwallowedTests = false;
  let hasTypecheckOrLint = false;
  let hasDeploy = false;

  for (const wf of workflows) {
    const text = files[wf];
    if (typeof text !== "string") continue;
    if (/\b(?:npm\s+test|pnpm\s+test|yarn\s+test|pytest|vitest|jest|node\s+--test|go\s+test|cargo\s+test)\b/i.test(text)) {
      hasTests = true;
      if (/(?:npm\s+test|pytest|vitest|jest|node\s+--test)[^\n]*\|\|\s*true\b/i.test(text)) {
        hasSwallowedTests = true;
      }
    }
    if (/\b(?:tsc\b|typecheck|eslint|oxlint|ruff|lint)\b/i.test(text)) {
      hasTypecheckOrLint = true;
    }
    if (/\b(?:wrangler\s+deploy|deploy|release|publish)\b/i.test(text)) {
      hasDeploy = true;
    }
  }

  return { workflows, hasTests, hasSwallowedTests, hasTypecheckOrLint, hasDeploy };
}

function detectPackageManagerMentions(text) {
  const mentioned = new Set();
  if (/\bpnpm\b/i.test(text)) mentioned.add("pnpm");
  if (/\byarn\b/i.test(text)) mentioned.add("yarn");
  if (/\bnpm\s+(?:install|ci|run|test)\b/i.test(text)) mentioned.add("npm");
  if (/\bbun\s+(?:install|run|test)\b/i.test(text)) mentioned.add("bun");
  return [...mentioned];
}

export function runAiGovernanceScanner({ tree, commitSha = "default-branch" } = {}) {
  const t0 = Date.now();
  const files = (tree && tree.files) || {};
  const paths = Array.isArray(tree && tree.paths) ? tree.paths.map(normalizeRepoPath) : Object.keys(files).map(normalizeRepoPath);

  const instructionFiles = [];
  for (const p of paths) {
    for (const pat of INSTRUCTION_PATTERNS) {
      if (pat.re.test(p)) {
        instructionFiles.push({ path: p, kind: pat.kind });
        break;
      }
    }
  }

  const ci = inspectCiWorkflows(files, paths);
  const evidence = [];

  if (instructionFiles.length === 0) {
    evidence.push(
      makeEvidenceItem({
        tool: { name: "ai-governance", version: "1.0.0" },
        ruleId: "ai-guidance-absent",
        dimension: DIMENSIONS.TESTING_CI,
        commitSha,
        path: "",
        fileRole: "docs",
        classification: CLASSIFICATIONS.OBSERVATION,
        severity: "low",
        confidence: "high",
        title: "No repository AI agent instructions detected (informational)",
        summary: "No AGENTS.md, CLAUDE.md, GEMINI.md, Copilot instructions, or Cursor rules were found. Missing agent instructions are optional and carry zero score penalty.",
        evidence: {
          consequence: "AI coding agents must infer test commands, module boundaries, and deployment rules from scratch on each session.",
          recommendedAction: "Optionally add a brief AGENTS.md documenting test/build commands, forbidden paths, and your team's preferred branch/release flow.",
        },
        triage: {
          status: "active",
          reason: "Informational guidance only; absence of agent instruction files is never treated as a code defect.",
        },
      })
    );

    return {
      scannerRun: {
        tool: "ai-governance",
        version: "1.0.0",
        status: SCANNER_STATUS.OK,
        durationMs: Date.now() - t0,
        findingsCount: evidence.length,
      },
      evidence,
      summary: { instructionFiles: [], ci },
    };
  }

  // Evaluate documented guidance coverage & contradictions
  const topicUnion = { architecture: false, testing: false, security: false, branching: false, deployment: false };
  const packageManagersInDocs = new Set();
  for (const item of instructionFiles) {
    const text = files[item.path];
    if (typeof text !== "string") continue;
    const topics = classifyTopics(text);
    for (const k of Object.keys(topicUnion)) {
      if (topics[k]) topicUnion[k] = true;
    }
    for (const pm of detectPackageManagerMentions(text)) {
      packageManagersInDocs.add(pm);
    }
  }

  const primaryDoc = instructionFiles[0].path;
  const repoLockManagers = new Set();
  if (paths.some((p) => p === "package-lock.json")) repoLockManagers.add("npm");
  if (paths.some((p) => p === "pnpm-lock.yaml")) repoLockManagers.add("pnpm");
  if (paths.some((p) => p === "yarn.lock")) repoLockManagers.add("yarn");
  if (paths.some((p) => p === "bun.lock" || p === "bun.lockb")) repoLockManagers.add("bun");

  if (repoLockManagers.size === 1 && packageManagersInDocs.size === 1) {
    const [docPm] = [...packageManagersInDocs];
    const [lockPm] = [...repoLockManagers];
    if (docPm !== lockPm) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "ai-governance", version: "1.0.0" },
          ruleId: "ai-guidance-contradiction",
          dimension: DIMENSIONS.TESTING_CI,
          commitSha,
          path: primaryDoc,
          startLine: 1,
          fileRole: "docs",
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "low",
          confidence: "medium",
          title: `Agent instructions reference "${docPm}" while the repository lockfile uses "${lockPm}"`,
          summary: `Instruction file ${primaryDoc} specifies ${docPm}, whereas the committed lockfile uses ${lockPm}.`,
          evidence: {
            consequence: "Agents following documented commands may generate mismatched lockfiles or fail CI.",
            recommendedAction: `Update ${primaryDoc} to reference ${lockPm} (or update the lockfile if migrating package managers).`,
          },
        })
      );
    }
  }

  if (ci.hasSwallowedTests) {
    const wfPath = ci.workflows[0] || ".github/workflows";
    evidence.push(
      makeEvidenceItem({
        tool: { name: "ai-governance", version: "1.0.0" },
        ruleId: "ci-swallowed-test-failure",
        dimension: DIMENSIONS.TESTING_CI,
        commitSha,
        path: wfPath,
        startLine: 1,
        fileRole: "config",
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        confidence: "high",
        title: `CI workflow masks test failures with "|| true" (${wfPath})`,
        summary: "Documented testing instructions are not technically enforced when the CI workflow ignores non-zero test exit codes.",
        evidence: {
          consequence: "Pull requests with failing tests can still report green CI status.",
          recommendedAction: `Remove "|| true" from the test command in ${wfPath} so test failures block merges.`,
        },
      })
    );
  }

  const coveredTopics = Object.entries(topicUnion).filter(([, ok]) => ok).map(([k]) => k);
  evidence.push(
    makeEvidenceItem({
      tool: { name: "ai-governance", version: "1.0.0" },
      ruleId: "ai-guidance-profile",
      dimension: DIMENSIONS.TESTING_CI,
      commitSha,
      path: primaryDoc,
      startLine: 1,
      fileRole: "docs",
      classification: CLASSIFICATIONS.OBSERVATION,
      severity: "low",
      confidence: "high",
      title: `Detected ${instructionFiles.length} agent instruction file${instructionFiles.length === 1 ? "" : "s"} (${instructionFiles.map((f) => f.kind).join(", ")})`,
      summary: `Documented topics: ${coveredTopics.join(", ") || "general conventions"}. CI enforcement observed: ${ci.workflows.length} workflow(s) (tests: ${ci.hasTests ? "yes" : "no"}, lint/types: ${ci.hasTypecheckOrLint ? "yes" : "no"}, deploy: ${ci.hasDeploy ? "yes" : "no"}).`,
      evidence: {
        related: instructionFiles.slice(1, 6).map((f) => ({ path: f.path })),
        consequence: "Written conventions only take effect reliably when paired with CI checks.",
        recommendedAction: "Ensure critical rules in agent instructions are backed by CI checks and branch protections.",
      },
    })
  );

  return {
    scannerRun: {
      tool: "ai-governance",
      version: "1.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - t0,
      findingsCount: evidence.length,
    },
    evidence,
    summary: {
      instructionFiles,
      topics: topicUnion,
      ci,
    },
  };
}
