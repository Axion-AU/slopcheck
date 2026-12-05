/* Actionable engineering ticket backlog and Markdown exporter (v3).
 *
 * Generates dependency-ordered Wave 1-3 tickets grounded in normalised scanner
 * evidence and repository classification:
 *   - Distinguishes confirmed `remediation` work from `investigation` tasks.
 *   - Enforces operator authorisation before destructive operations (git history
 *     rewrites, live credential revocations).
 *   - Never emits implementation tickets solely for observation items, synthetic
 *     test fixtures, static data modules, or non-applicable marketing checks.
 */

import { formatLocation } from "../engine/schema.js";

const WAVE_TITLES = {
  1: "Wave 1: Stop immediate risk",
  2: "Wave 2: Lock down verification seams",
  3: "Wave 3: Deepen architecture and pay down debt",
};

function effortSum(tickets) {
  return tickets.reduce(
    (sum, t) => ({ min: sum.min + t.effort.min, max: sum.max + t.effort.max }),
    { min: 0, max: 0 }
  );
}

function formatGitHubUrl(loc, repoName, ref = "HEAD") {
  if (ref?.startsWith("snapshot-") || !repoName || repoName.startsWith("local/") || !repoName.includes("/")) return null;
  const str = String(loc || "").trim();
  if (!str || str.startsWith("(")) return null;
  const m = str.match(/^([^:\s]+)(?::(\d+))?$/);
  if (!m) return null;
  const cleanPath = m[1].replace(/^\/+/, "");
  const encodedPath = cleanPath.split("/").map(encodeURIComponent).join("/");
  const cleanRef = !ref || ref === "default branch" || ref === "default-branch" ? "HEAD" : encodeURIComponent(ref);
  return `https://github.com/${repoName}/blob/${cleanRef}/${encodedPath}${m[2] ? `#L${m[2]}` : ""}`;
}

function makeTicket(draft, repoName, ref) {
  const evidenceList = Array.isArray(draft.evidence) ? draft.evidence.slice(0, 8) : [];
  const locations = evidenceList.map((loc) => ({
    label: loc,
    githubUrl: formatGitHubUrl(loc, repoName, ref),
  }));
  const issue = draft.issue || draft.whatToChange || draft.title;
  const consequence = draft.consequence || "Increases engineering risk or delays safe maintenance changes.";
  const action = draft.action || draft.whatToChange;
  return {
    id: draft.id,
    wave: draft.wave,
    waveTitle: WAVE_TITLES[draft.wave],
    kind: draft.kind || "remediation",
    requiresOperatorAuthorisation: Boolean(draft.requiresOperatorAuthorisation),
    title: draft.title,
    severity: draft.severity,
    tools: Array.isArray(draft.tools) ? [...new Set(draft.tools)] : [],
    blockedBy: draft.blockedBy || [],
    effort: draft.effort,
    evidence: evidenceList,
    locations,
    issue,
    consequence,
    action,
    whatToChange: draft.whatToChange || `${issue} ${action}`,
    acceptanceCriteria: draft.acceptanceCriteria,
    agentPrompt: draft.agentPrompt,
  };
}

function uniq(list) {
  return [...new Set(list.filter(Boolean))];
}

/**
 * Build Wave 1-3 backlog from v3 triaged assessment (primary path) or legacy inputs.
 */
export function buildBacklog({
  assessment = null,
  findings = [],
  architecture = null,
  quality = null,
  surfaces = null,
  inventory = null,
  repoName = "repository",
  ref = "default-branch",
}) {
  const raw = [];
  const keyToId = new Map();
  const add = (key, spec) => raw.push({ key, ...spec });

  if (assessment && assessment.triaged) {
    const { confirmedDefects, inferredRisks, optionalImprovements } = assessment.triaged;
    const allActionable = [...confirmedDefects, ...inferredRisks];
    const findBy = (pred) => allActionable.filter(pred);

    /* ---- Wave 1: Confirmed high-risk items (live prod secrets, production XSS/eval, critical/high CVEs, prod copyleft) */
    const confirmedSecrets = confirmedDefects.filter((e) => e.dimension === "secrets_security" && e.tool.name === "gitleaks");
    if (confirmedSecrets.length > 0) {
      const locs = uniq(confirmedSecrets.map(formatLocation));
      add("confirmed-secrets", {
        wave: 1,
        kind: "remediation",
        requiresOperatorAuthorisation: true,
        title: "Verify and rotate confirmed credential patterns in production source",
        severity: "high",
        tools: confirmedSecrets.map((e) => `${e.tool.name} (${e.ruleId})`),
        effort: { min: 2, max: 6, assumption: "Operator verifies live credentials, rotates at provider, then schedules history purge if needed." },
        evidence: locs,
        issue: "GitLeaks matched provider-formatted secret patterns inside tracked production files.",
        consequence: "Committed credentials allow unauthorised third-party API or infrastructure access.",
        action: "Verify whether matched strings are live, rotate active secrets at the provider first, then request operator approval before scrubbing history.",
        whatToChange:
          "Operator pre-flight required: confirm whether each flagged pattern is an active credential, revoke and replace it in environment secrets first, then request explicit operator sign-off before running any destructive git history rewrite (git filter-repo).",
        acceptanceCriteria: [
          "Operator verifies status of every flagged token and rotates active secrets at the provider.",
          "Hardcoded secret literals are removed from source and read via runtime configuration.",
          "History scrub (git filter-repo) executed only after explicit operator authorisation.",
        ],
        agentPrompt: `Inspect ${locs.join(", ")}. Replace literal credential assignments with runtime secret lookups, update .env.example, and do NOT rewrite git history without explicit operator approval.`,
      });
    }

    const inferredSecrets = inferredRisks.filter((e) => e.dimension === "secrets_security" && e.tool.name === "gitleaks");
    if (inferredSecrets.length > 0 && confirmedSecrets.length === 0) {
      const locs = uniq(inferredSecrets.map(formatLocation));
      add("investigate-secrets", {
        wave: 1,
        kind: "investigation",
        requiresOperatorAuthorisation: true,
        title: "Investigate generic credential patterns in non-test source files",
        severity: "medium",
        tools: inferredSecrets.map((e) => `${e.tool.name} (${e.ruleId})`),
        effort: { min: 1, max: 2, assumption: "Review matched lines and confirm whether tokens are synthetic or live before taking action." },
        evidence: locs,
        issue: "A generic credential pattern matched in non-test code without clear usage context.",
        consequence: "If live, exposed keys permit unauthorised access; if synthetic, unnecessary key rotation disrupts production.",
        action: "Inspect the flagged file line in read-only mode to confirm whether the string is a live secret or benign identifier before taking action.",
        whatToChange:
          "Review the flagged generic credential assignments to confirm whether they are test tokens or live secrets. Only rotate or rewrite history if live usage is confirmed.",
        acceptanceCriteria: [
          "Each flagged location is classified as live credential or benign constant.",
          "Any confirmed live credential is rotated at the provider with operator sign-off.",
        ],
        agentPrompt: `Inspect ${locs.slice(0, 5).join(", ")} (read-only verification). Confirm whether each token is synthetic or loaded dynamically, and flag live keys to an operator.`,
      });
    }

    const sastConfirmed = confirmedDefects.filter(
      (e) =>
        e.dimension === "secrets_security" &&
        e.tool.name !== "gitleaks" &&
        e.tool.name !== "trivy-config" &&
        e.tool.name !== "ruff"
    );
    if (sastConfirmed.length > 0) {
      const locs = uniq(sastConfirmed.map(formatLocation));
      add("prod-sast", {
        wave: 1,
        kind: "remediation",
        title: "Eliminate unsafe HTML injection or dynamic execution in production code",
        severity: sastConfirmed.some((e) => e.severity === "high") ? "high" : "medium",
        tools: sastConfirmed.map((e) => `${e.tool.name} (${e.ruleId})`),
        effort: { min: 3, max: 12, assumption: "Replace innerHTML/dangerouslySetInnerHTML/eval patterns with safe rendering or sanitisation." },
        evidence: locs,
        issue: "Static AST/SAST scans found unsafe DOM HTML injection, dynamic eval, or high-severity taint sinks in production modules.",
        consequence: "Attackers can run arbitrary script or inject commands through untrusted inputs.",
        action: "Replace raw HTML injection or eval patterns with text binding, parameterised APIs, or tested sanitisers.",
        whatToChange:
          "Replace raw HTML DOM injection or eval execution in production modules with safe framework bindings or strict HTML sanitisation.",
        acceptanceCriteria: [
          "Flagged sinks in production source are replaced or wrapped with a tested sanitiser.",
          "Regression test confirms hostile <script> payloads are escaped.",
        ],
        agentPrompt: `Inspect ${locs.slice(0, 6).join(", ")} and replace unsafe HTML or eval calls with safe rendering and regression tests.`,
      });
    }

    const sastInvestigate = inferredRisks.filter(
      (e) =>
        e.dimension === "secrets_security" &&
        e.tool.name !== "gitleaks" &&
        e.tool.name !== "trivy-config"
    );
    if (sastInvestigate.length > 0) {
      const locs = uniq(sastInvestigate.map(formatLocation));
      const byRule = new Map();
      for (const e of sastInvestigate) {
        const list = byRule.get(e.ruleId) || { title: e.title, locs: [] };
        const loc = formatLocation(e);
        if (loc && !list.locs.includes(loc)) list.locs.push(loc);
        byRule.set(e.ruleId, list);
      }
      const dedupedLines = [...byRule.values()]
        .slice(0, 4)
        .map((r) => `${r.locs.slice(0, 4).join(", ")}: ${r.title}`);
      add("investigate-sast", {
        wave: 2,
        kind: "investigation",
        title: "Check which flagged inputs reach sensitive code",
        severity: sastInvestigate.some((e) => e.severity === "high") ? "high" : "medium",
        tools: uniq(sastInvestigate.map((e) => `${e.tool.name} (${e.ruleId.split(".").pop()})`)).slice(0, 5),
        effort: { min: 1, max: 3, assumption: "Review SAST rule matches to distinguish real sinks from benign DOM or client checks." },
        evidence: locs,
        issue: dedupedLines.join("; "),
        consequence: "Depending on dataflow reachability, unvalidated sinks or timing checks could expose secrets or injection vectors.",
        action: "Verify whether inputs at flagged lines are attacker-controlled; record the existing guard or make a focused fix when the behavior is unsafe.",
        whatToChange: dedupedLines.join("; "),
        acceptanceCriteria: [
          "For each distinct behavior, record which input reaches it and whether existing controls are sufficient.",
          "Automated regression test covers any modified security boundary.",
        ],
        agentPrompt: `Inspect ${locs.slice(0, 6).join(", ")} flagged by SAST (${uniq(sastInvestigate.map((e) => e.ruleId.split(".").pop())).slice(0, 3).join(", ")}) and remediate any real sink.`,
      });
    }

    const trivyIssues = findBy((e) => e.tool.name === "trivy-config");
    if (trivyIssues.length > 0) {
      const hasConfirmed = trivyIssues.some((e) => e.classification === "confirmed_defect");
      const hasHigh = trivyIssues.some((e) => e.severity === "high");
      const locs = uniq(trivyIssues.map(formatLocation));
      add("trivy-iac", {
        wave: hasConfirmed || hasHigh ? 1 : 2,
        kind: hasConfirmed ? "remediation" : "investigation",
        title: hasConfirmed ? "Fix confirmed deployment configuration issues" : "Check which permissions the service actually uses",
        severity: hasHigh ? "high" : "medium",
        tools: uniq(trivyIssues.map((e) => `trivy-config (${e.ruleId})`)),
        effort: { min: 1, max: 3, assumption: "Update Dockerfile, Compose, or workflow permissions." },
        evidence: locs,
        issue: trivyIssues.slice(0, 4).map((e) => `${formatLocation(e)}: ${e.title}`).join("; "),
        consequence: "Permissive container or workflow settings widen privilege escalation or supply-chain blast radius.",
        action: hasConfirmed ? "Apply the smallest configuration fix that addresses the confirmed behavior." : "Check the deployed configuration and runtime service identity before changing image users or permissions.",
        whatToChange: trivyIssues.slice(0, 4).map((e) => e.summary).join(" "),
        acceptanceCriteria: [
          "Record the effective service user and any startup privileges that are required.",
          "Verify startup and health checks after any configuration change.",
        ],
        agentPrompt: `Verify the operational impact of configuration at ${locs.slice(0, 5).join(", ")}. Change only a confirmed issue and verify startup.`,
      });
    }

    const highVulns = confirmedDefects.filter((e) => e.tool.name === "osv-scanner" && e.severity === "high");
    if (highVulns.length > 0) {
      const pkgs = uniq(highVulns.map((e) => `${e.evidence.advisory.packageName}@${e.evidence.advisory.installedVersion} (${e.ruleId})`));
      const locs = uniq(highVulns.map(formatLocation));
      add("osv-high", {
        wave: 1,
        kind: "remediation",
        title: `Upgrade ${highVulns.length} high-severity vulnerable dependencies`,
        severity: "high",
        tools: uniq(highVulns.map((e) => `osv-scanner (${e.ruleId})`)),
        effort: { min: 2, max: 8, assumption: "Bump affected direct or transitive packages in lockfile and run regression tests." },
        evidence: locs,
        issue: `OSV-Scanner matched ${highVulns.length} high-severity dependency vulnerabilities: ${pkgs.slice(0, 6).join(", ")}.`,
        consequence: "Known upstream vulnerabilities may permit remote code execution, prototype pollution, or denial of service.",
        action: "Upgrade affected dependencies to patched releases in the lockfile and run tests to verify compatibility.",
        whatToChange: `Update packages flagged by OSV-Scanner to fixed releases: ${pkgs.slice(0, 6).join(", ")}.`,
        acceptanceCriteria: [
          "Lockfile resolves non-vulnerable versions for all listed high-severity advisories.",
          "osv-scanner re-run reports zero high-severity findings and test suite passes.",
        ],
        agentPrompt: `Review OSV advisories (${pkgs.slice(0, 4).join(", ")}) in ${locs.join(", ")}, upgrade packages cleanly in lockfile, and verify tests pass.`,
      });
    }

    const copyleftFlags = findBy((e) => e.ruleId === "strong-copyleft-prod");
    if (copyleftFlags.length > 0) {
      add("copyleft-prod", {
        wave: 1,
        kind: "investigation",
        title: "Verify legal obligations for strong-copyleft production dependencies",
        severity: "high",
        tools: ["inventory"],
        effort: { min: 2, max: 6, assumption: "Obtain legal review or substitute permissive package." },
        evidence: uniq(copyleftFlags.map(formatLocation)),
        issue: copyleftFlags.map((c) => `${c.title}: ${c.summary}`).join(" "),
        consequence: "Strong-copyleft production licences can trigger source disclosure obligations depending on distribution model.",
        action: "Obtain legal sign-off for your distribution model or replace flagged packages behind existing interfaces.",
        whatToChange: copyleftFlags.map((c) => `${c.title}: ${c.summary}`).join(" "),
        acceptanceCriteria: [
          "Legal sign-off is documented OR strong-copyleft package is replaced behind existing interface.",
          "Lockfile is regenerated and tests pass after dependency changes.",
        ],
        agentPrompt: `Check call sites for flagged copyleft dependencies in ${repoName} and propose permissive alternatives if distribution obligations do not fit.`,
      });
    }

    /* ---- Wave 2: Verification seams, CI gates, TypeScript strictness, medium CVEs */
    const ciGap = allActionable.find((e) => e.ruleId === "missing-ci-gates");
    if (ciGap) {
      add("ci-gates", {
        wave: 2,
        kind: ciGap.classification === "confirmed_defect" ? "remediation" : "investigation",
        title: ciGap.title,
        severity: ciGap.severity,
        tools: ["ci-audit"],
        effort: { min: 1, max: 3, assumption: "Add or extend GitHub Actions CI workflow." },
        evidence: [formatLocation(ciGap)],
        issue: ciGap.summary,
        consequence: "Broken tests, unpinned lockfile drifts, or type regressions can merge silently into the main branch.",
        action: "Check existing PR workflows and reusable jobs. Add only the relevant coverage that is missing.",
        whatToChange: ciGap.summary,
        acceptanceCriteria: [
          "Record where the applicable checks run on pull requests.",
          "CI fails on any non-zero test or compiler exit code.",
        ],
        agentPrompt: `Verify the checks at ${ciGap.path}, including reusable or indirect commands, before proposing a change.`,
      });
    }

    const noTests = inferredRisks.find((e) => e.ruleId === "no-tests");
    const untestedCrit = inferredRisks.filter((e) => e.ruleId === "untested-critical-path");
    if (noTests) {
      add("baseline-tests", {
        wave: 2,
        kind: "investigation",
        title: "Check verification for the main application workflow",
        severity: noTests.severity,
        tools: ["slopcheck-classifier"],
        effort: { min: 1, max: 3, assumption: "Identify existing verification and scope a single missing behavior." },
        evidence: [formatLocation(noTests)],
        issue: noTests.summary,
        consequence: "A missing check can let regressions in the main workflow go unnoticed.",
        action: "Find any existing verification of the primary interface. If it is missing, add a focused regression test for the main workflow.",
        whatToChange: noTests.summary,
        acceptanceCriteria: [
          "Record how the main workflow is verified.",
          "Cover a user-visible failure or data-handling behavior where a check is missing.",
        ],
        agentPrompt: `Check existing verification for the primary workflow in ${repoName}. Add a focused regression test if coverage is missing.`,
      });
    } else if (untestedCrit.length > 0) {
      const locs = uniq(untestedCrit.map(formatLocation));
      add("investigate-critical-tests", {
        wave: 2,
        kind: "investigation",
        title: "Verify test coverage across critical endpoints and middleware",
        severity: "medium",
        tools: ["test-seam-audit"],
        effort: { min: 4, max: 16, assumption: "Verify whether E2E tests already cover routes; add targeted seam tests where uncovered." },
        evidence: locs,
        issue: "Direct filename and import matching found no unit tests referencing these critical endpoints or middleware.",
        consequence: "Unverified route boundaries can regress silently unless already exercised by end-to-end tests.",
        action: "Confirm existing E2E coverage or add focused request/response seam tests for uncovered auth and validation branches.",
        whatToChange:
          "Critical middleware and API endpoints lacked direct filename or import links from unit tests. Verify coverage via E2E integration suites or add focused request/response seam tests.",
        acceptanceCriteria: [
          "Each listed endpoint/middleware is verified by either an integration suite or dedicated interface test.",
          "Tests assert observable HTTP/state outcomes without mocking internal helpers.",
        ],
        agentPrompt: `Check existing test coverage for ${locs.slice(0, 5).join(", ")} and add seam tests for any uncovered auth or validation branch.`,
      });
    }

    const strictOff = confirmedDefects.find((e) => e.ruleId === "ts-strict-off");
    const strictUnknown = inferredRisks.find((e) => e.ruleId === "ts-strict-inherited-unknown");
    if (strictOff) {
      add("strict-off", {
        wave: 2,
        kind: "remediation",
        title: "Enable TypeScript strict mode in tsconfig.json",
        severity: "medium",
        tools: ["typescript-ast"],
        effort: { min: 2, max: 8, assumption: "Set strict: true and resolve compiler errors without suppressions." },
        evidence: ["tsconfig.json"],
        issue: strictOff.summary,
        consequence: "Implicit `any` values and nullable dereferences bypass compiler verification and fail at runtime.",
        action: "Enable `strict: true` in `tsconfig.json` and narrow reported type boundaries cleanly.",
        whatToChange: strictOff.summary,
        acceptanceCriteria: [
          "tsconfig.json sets compilerOptions.strict: true cleanly.",
          "tsc --noEmit exits with 0 errors across the codebase.",
        ],
        agentPrompt: "Set strict: true in tsconfig.json, run typecheck, and narrow null/implicit-any boundaries cleanly.",
      });
    } else if (strictUnknown) {
      add("strict-verify", {
        wave: 2,
        kind: "investigation",
        title: "Confirm inherited TypeScript strict mode preset resolves cleanly in CI",
        severity: "low",
        tools: ["typescript-ast"],
        effort: { min: 1, max: 2, assumption: "Install dependencies and confirm tsc --noEmit enforces strict checks." },
        evidence: ["tsconfig.json"],
        whatToChange: strictUnknown.summary,
        acceptanceCriteria: [
          "Verified that inherited tsconfig preset enables strict null checks and noImplicitAny.",
          "CI executes type checking on every pull request.",
        ],
        agentPrompt: "Inspect installed node_modules tsconfig preset referenced in tsconfig.json and verify CI runs strict type checking.",
      });
    }

    const oxlintCorrectness = confirmedDefects.filter((e) => e.tool.name === "oxlint");
    if (oxlintCorrectness.length > 0) {
      const locs = uniq(oxlintCorrectness.map(formatLocation)).slice(0, 8);
      add("oxlint-correctness", {
        wave: 2,
        kind: "remediation",
        title: `Fix ${oxlintCorrectness.length} static correctness issues flagged by Oxlint`,
        severity: "medium",
        tools: uniq(oxlintCorrectness.map((e) => `oxlint (${e.ruleId})`)),
        effort: { min: 2, max: 8, assumption: "Resolve definite correctness errors in production code." },
        evidence: locs,
        issue: oxlintCorrectness.slice(0, 5).map((e) => `${formatLocation(e)}: ${e.title}`).join("; "),
        consequence: "Static correctness bugs cause unexpected runtime failures or bypass DOM execution safeguards.",
        action: "Resolve the listed Oxlint correctness errors cleanly and confirm tests pass.",
        whatToChange: oxlintCorrectness
          .slice(0, 5)
          .map((e) => `${formatLocation(e)}: ${e.title}`)
          .join("; "),
        acceptanceCriteria: [
          "All listed Oxlint correctness errors resolve cleanly.",
          "Typecheck and automated tests pass.",
        ],
        agentPrompt: `Fix Oxlint correctness diagnostics at ${locs.join(", ")} and verify tests pass.`,
      });
    }

    const medVulns = confirmedDefects.filter((e) => e.tool.name === "osv-scanner" && e.severity !== "high");
    if (medVulns.length > 0) {
      const locs = uniq(medVulns.map(formatLocation));
      add("osv-medium", {
        wave: 2,
        kind: "remediation",
        title: `Update ${uniq(medVulns.map((e) => e.evidence.advisory.packageName)).join(" and ")}`,
        severity: "medium",
        tools: uniq(medVulns.map((e) => `osv-scanner (${e.ruleId})`)),
        effort: { min: 1, max: 4, assumption: "Lockfile bump and regression test run." },
        evidence: locs,
        issue: `OSV-Scanner matched ${medVulns.length} medium/low advisories (${uniq(medVulns.map((e) => `${e.evidence.advisory.packageName}@${e.evidence.advisory.installedVersion}`)).slice(0, 6).join(", ")}).`,
        consequence: "Outdated transitive framework packages expose known low or moderate vulnerabilities until bumped.",
        action: "Update the declared packages where needed, regenerate the lockfile, then run the build and tests.",
        whatToChange: `Affected packages: ${uniq(medVulns.map((e) => `${e.evidence.advisory.packageName}@${e.evidence.advisory.installedVersion}`)).slice(0, 8).join(", ")}.`,
        acceptanceCriteria: [
          "Patched package versions committed in lockfile.",
          "Test suite passes after upgrade.",
        ],
        agentPrompt: `Update affected dependencies in ${locs.join(", ")} to non-vulnerable versions.`,
      });
    }

    /* ---- Wave 3: Architecture runtime cycles, corroborated complexity hotspots, production type escapes, surfaces */
    const runtimeCycles = confirmedDefects.filter(
      (e) => e.ruleId === "runtime-circular-dependency" || e.ruleId === "no-circular"
    );
    if (runtimeCycles.length > 0) {
      const locs = uniq(runtimeCycles.flatMap((e) => e.evidence.cycle || [e.path]));
      add("runtime-cycles", {
        wave: 3,
        kind: "remediation",
        blockedByKeys: raw.some((t) => t.key === "baseline-tests") ? ["baseline-tests"] : [],
        title: `Break ${runtimeCycles.length} runtime circular module dependencies`,
        severity: "medium",
        tools: uniq(runtimeCycles.map((e) => e.tool.name)),
        effort: { min: 3, max: 10, assumption: "Move shared runtime helpers/interfaces to a leaf module so dependency graph stays acyclic." },
        evidence: locs,
        whatToChange: runtimeCycles.map((c) => c.summary).join(" "),
        acceptanceCriteria: [
          "dependency-cruiser with tsPreCompilationDeps=false reports zero circular violations.",
          "Typecheck and tests pass.",
        ],
        agentPrompt: `Refactor runtime import cycle (${locs.slice(0, 6).join(", ")}) by extracting shared runtime code into a leaf module.`,
      });
    }

    const surfaceConfirmed = confirmedDefects.filter((e) => e.dimension === "web_surfaces");
    const surfaceInferred = inferredRisks.filter((e) => e.dimension === "web_surfaces");
    if (surfaceConfirmed.length > 0 || surfaceInferred.length > 0) {
      const surfaceItems = [...surfaceConfirmed, ...surfaceInferred];
      const locs = uniq(surfaceItems.map(formatLocation)).slice(0, 6);
      add("web-surfaces", {
        wave: 3,
        kind: surfaceConfirmed.length > 0 ? "remediation" : "investigation",
        title: "Resolve static UI consistency and web surface gaps",
        severity: surfaceItems.some((e) => e.severity === "medium") ? "medium" : "low",
        tools: ["surface-audit"],
        effort: { min: 2, max: 6, assumption: "Refine stylesheet tokens, chrome consistency, or metadata tags." },
        evidence: locs,
        issue: surfaceItems.map((e) => `${e.title}: ${e.detail || e.summary}`).slice(0, 3).join(" "),
        consequence: "Generic UI chrome or sub-12px labels weaken legibility and accessibility.",
        action: "Open the affected control and check its label, keyboard behavior and how assistive technology announces it. Change only the behavior shown to be wrong.",
        whatToChange: surfaceItems.map((e) => `${e.title}: ${e.summary}`).slice(0, 4).join(" "),
        acceptanceCriteria: [
          "The affected control can be used by keyboard and has a clear accessible name.",
        ],
        agentPrompt: `Fix flagged web surface items in ${locs.join(", ")}.`,
      });
    }
  } else {
    // Legacy inline Worker fallback preserving expected contract on test/fixtures/messy-repo
    const byFindingId = new Map(findings.map((f) => [f.id, f]));

    if (byFindingId.has("secret-pattern")) {
      const f = byFindingId.get("secret-pattern");
      add("secret-pattern", {
        wave: 1,
        kind: "remediation",
        requiresOperatorAuthorisation: true,
        title: "Verify and rotate exposed credentials with operator sign-off",
        severity: "high",
        tools: ["slopcheck-static"],
        effort: { min: 1, max: 4, assumption: "Confirm keys are live, rotate at provider first, then purge commits if needed." },
        evidence: f.evidence,
        whatToChange:
          "Operator pre-flight required: verify whether flagged values are live secrets, revoke active keys at the provider, read from runtime env, and seek explicit operator authorisation before rewriting git history.",
        acceptanceCriteria: [
          "Confirmed live credentials are revoked at each provider and loaded from runtime env.",
          "Zero live key literals remain in tracked files; history scrub performed only after operator sign-off.",
        ],
        agentPrompt: `Inspect ${f.evidence.join(", ")}. Replace hardcoded key-shaped strings with environment variable reads without rewriting git history unless authorised.`,
      });
    }

    if (byFindingId.has("committed-env")) {
      const f = byFindingId.get("committed-env");
      add("committed-env", {
        wave: 1,
        kind: "remediation",
        requiresOperatorAuthorisation: true,
        title: "Remove committed .env files and rotate contained secrets",
        severity: "high",
        tools: ["slopcheck-static"],
        effort: { min: 1, max: 5, assumption: "Remove file, update .gitignore, create .env.example and rotate values." },
        evidence: f.evidence,
        whatToChange:
          "Copy variable names into .env.example, untrack committed .env files, add .env* to .gitignore, and rotate any live secrets that were committed.",
        acceptanceCriteria: [
          "git ls-files reports zero .env files other than .env.example or test fixtures.",
          ".gitignore ignores .env files cleanly.",
        ],
        agentPrompt: `Untrack ${f.evidence.join(", ")}, move variable names into .env.example, and update .gitignore.`,
      });
    }

    if (byFindingId.has("unsafe-html")) {
      const f = byFindingId.get("unsafe-html");
      add("unsafe-html", {
        wave: 1,
        kind: "remediation",
        title: "Remove raw HTML injection and dynamic eval execution",
        severity: f.severity,
        tools: ["slopcheck-static"],
        effort: { min: 4, max: 16, assumption: "Replace innerHTML/eval patterns with safe rendering or explicit parsers." },
        evidence: f.evidence,
        whatToChange:
          "Replace direct innerHTML, outerHTML, document.write and eval/new Function calls with safe framework binding or HTML sanitisation.",
        acceptanceCriteria: [
          "No unguarded innerHTML, dangerouslySetInnerHTML, eval or new Function calls remain in production source.",
          "Automated test confirms hostile input containing <script> is escaped.",
        ],
        agentPrompt: `Audit ${f.evidence.join(", ")} for innerHTML, dangerouslySetInnerHTML, eval and new Function and replace with safe rendering.`,
      });
    }

    const highCopyleftFlags = inventory && Array.isArray(inventory.flags)
      ? inventory.flags.filter((flag) => flag.severity === "high")
      : [];
    if (highCopyleftFlags.length > 0) {
      add("copyleft-prod", {
        wave: 1,
        kind: "investigation",
        title: "Review or replace strong copyleft dependencies in production",
        severity: "high",
        tools: ["inventory"],
        effort: { min: 2, max: 8, assumption: "Verify licence obligation with counsel or swap to a permissive package." },
        evidence: [inventory.manifestPath || "package.json", inventory.lockfilePath].filter(Boolean),
        whatToChange: `Review production dependencies flagged for strong copyleft (${highCopyleftFlags.map((x) => x.name).join(", ")}).`,
        acceptanceCriteria: [
          "Written legal sign-off is recorded OR flagged copyleft packages are removed from production dependencies.",
          "Lockfile is regenerated and tests pass after changes.",
        ],
        agentPrompt: `Inspect ${highCopyleftFlags.map((x) => `${x.name} (${x.licence})`).join(", ")} usage in ${repoName}.`,
      });
    }

    if (byFindingId.has("no-tests")) {
      const f = byFindingId.get("no-tests");
      add("baseline-tests", {
        wave: 2,
        kind: "remediation",
        title: "Build a baseline test suite across customer-critical seams",
        severity: "high",
        tools: ["slopcheck-static"],
        effort: { min: 16, max: 40, assumption: "Cover critical revenue, auth and persistence seams." },
        evidence: f.evidence.length ? f.evidence : ["package.json"],
        whatToChange: "Choose a test runner matching the stack and cover core workflows with behaviour tests.",
        acceptanceCriteria: [
          "Test runner exits 0 deterministically in CI.",
          "Core workflows have behaviour tests covering happy and error paths.",
        ],
        agentPrompt: `Set up an automated test suite for core modules in ${repoName}.`,
      });
    }

    if (byFindingId.has("strict-off")) {
      const f = byFindingId.get("strict-off");
      add("strict-off", {
        wave: 2,
        kind: "remediation",
        title: "Enable TypeScript strict mode in tsconfig.json",
        severity: "medium",
        tools: ["slopcheck-static"],
        effort: { min: 2, max: 8, assumption: "Enable strict: true and resolve resulting null/any errors." },
        evidence: f.evidence,
        whatToChange: "Set compilerOptions.strict to true in tsconfig.json and resolve compiler errors.",
        acceptanceCriteria: [
          "tsconfig.json sets strict: true cleanly.",
          "tsc --noEmit exits 0 across the repository.",
        ],
        agentPrompt: "Set compilerOptions.strict to true in tsconfig.json and fix resulting errors cleanly.",
      });
    }

    const ci = quality && quality.ciGates;
    if (ci && (!ci.hasWorkflows || !ci.runsTests)) {
      add("ci-gates", {
        wave: 2,
        kind: "remediation",
        title: "Enforce automated tests in GitHub Actions CI",
        severity: "high",
        tools: ["ci-audit"],
        effort: { min: 1, max: 3, assumption: "Add CI workflow." },
        evidence: ci.workflowFiles.length ? ci.workflowFiles : ["package.json"],
        whatToChange: "Add a pull-request CI workflow running tests and locked install.",
        acceptanceCriteria: [
          "PRs run automated tests cleanly.",
          "Failing tests block merges into the default branch.",
        ],
        agentPrompt: `Add .github/workflows/ci.yml to run tests on pull requests in ${repoName}.`,
      });
    }

    if (byFindingId.has("type-escapes")) {
      const f = byFindingId.get("type-escapes");
      add("type-escapes", {
        wave: 3,
        kind: "remediation",
        blockedByKeys: raw.some((t) => t.key === "strict-off") ? ["strict-off"] : [],
        title: "Replace TypeScript suppressions and any casts with narrowed types",
        severity: f.severity,
        tools: ["slopcheck-static"],
        effort: { min: 2, max: 12, assumption: "Narrow unknown inputs with guards." },
        evidence: f.evidence,
        whatToChange: "Remove @ts-ignore and `as any` casts in production code.",
        acceptanceCriteria: [
          "Production TS files clear @ts-ignore and `as any` suppressions.",
          "tsc --noEmit and test suite pass.",
        ],
        agentPrompt: `Inspect ${f.evidence.join(", ")} and replace suppressions with real types.`,
      });
    }
  }

  const SEV_ORDER = { high: 0, medium: 1, low: 2 };
  raw.sort((a, b) => {
    const ka = a.kind === "remediation" ? 0 : 1;
    const kb = b.kind === "remediation" ? 0 : 1;
    if (ka !== kb) return ka - kb;
    if (a.wave !== b.wave) return a.wave - b.wave;
    return (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9);
  });

  raw.forEach((item, index) => {
    const id = `SLOP-${String(index + 1).padStart(2, "0")}`;
    keyToId.set(item.key, id);
    item.id = id;
  });

  const tickets = raw.map((item) => {
    const blockedBy = (item.blockedByKeys || [])
      .map((k) => keyToId.get(k))
      .filter((id) => id && id !== item.id);
    return makeTicket({ ...item, blockedBy }, repoName, ref);
  });

  const groups = new Map();
  for (const item of assessment?.triaged?.optionalImprovements || []) {
    if (!item.evidence?.deletion) continue;
    const repeatedOverride = item.ruleId === "redundant-override";
    const key = repeatedOverride ? item.ruleId : item.id;
    if (!groups.has(key)) {
      groups.set(key, {
        title: repeatedOverride ? "Remove overrides that only call the base method" : item.title,
        status: item.evidence.proof === "source" ? "unused-in-source" : "candidate",
        why: repeatedOverride
          ? "Each override repeats a call that the class already inherits."
          : item.ruleId === "unused-private-function"
            ? "The compiler found no reference to this private function in the file. Deleting it can make the surrounding code easier to read."
            : item.ruleId === "repeated-search-fields"
            ? "Adding a searchable field in one place can leave the other search returning different results."
            : item.ruleId === "duplicate-implementation"
            ? "Both copies currently behave the same way. A change in one can leave the other behind."
            : item.ruleId === "overwritten-result"
              ? "The second call replaces the first result before any caller reads it."
              : "A direct call can remove a step that adds no behavior.",
        action: item.evidence.deletion,
        verify: repeatedOverride
          ? "Exercise the affected classes through their public entry points."
          : "Exercise both paths and check that the same inputs give the same results after the change.",
        evidenceIds: [],
        locations: [],
      });
    }
    const group = groups.get(key);
    group.evidenceIds.push(item.id);
    for (const site of [item, ...item.evidence.related]) {
      const label = formatLocation(site);
      if (!group.locations.some((location) => location.label === label)) {
        group.locations.push({ label, githubUrl: formatGitHubUrl(label, repoName, ref) });
      }
    }
  }
  const simplifications = [...groups.values()].sort((a, b) => a.evidenceIds.length - b.evidenceIds.length);

  const waves = [1, 2, 3].map((wave) => {
    const items = tickets.filter((t) => t.wave === wave);
    return {
      wave,
      title: WAVE_TITLES[wave],
      tickets: items,
      effort: effortSum(items),
    };
  });

  const frontier = tickets.filter((t) => t.blockedBy.length === 0).map((t) => t.id);

  return {
    tickets,
    simplifications,
    waves,
    frontier,
    totalEffort: effortSum(tickets),
  };
}

/**
 * Render the complete engineering backlog as standalone Markdown ready to
 * hand to a developer or coding agent.
 */
export function renderBacklogMarkdown(report) {
  const { meta, score, grade, decisionPosture, backlog, coverage, classification, dimensions, scannerRuns, adjudicated } = report;
  const lines = [];

  lines.push(`# Slopcheck Remediation Backlog: ${meta.repository}`);
  lines.push("");
  if (report.executive) {
    lines.push("", "## Starting prompt for your coding agent", "",
      "Attach this backlog and paste:", "", `> ${report.executive.startingPrompt}`, "");
  }
  lines.push(`- **Generated:** ${meta.generatedAtLabel} (${meta.ref})`);
  lines.push(`- **Order:** ${meta.orderId}`);
  if (report.assessmentProfile) {
    lines.push(`- **Assessment profile:** ${report.assessmentProfile}`);
  }
  if (classification) {
    lines.push(
      `- **Classification:** ${classification.applicationType} | Languages: ${classification.languages.join(", ") || "Mixed"} | Frameworks: ${classification.frameworks.join(", ") || "None detected"} | TypeScript strict: ${
        classification.tsconfig && classification.tsconfig.present
          ? String(classification.tsconfig.effectiveStrict)
          : "N/A"
      }`
    );
  }
  if (adjudicated) {
    lines.push(`- **Verdict:** ${adjudicated.verdictLabel}: ${adjudicated.verdictSummary}`);
  } else {
    if (decisionPosture) {
      lines.push(`- **Posture:** ${decisionPosture.label}: ${decisionPosture.guidance}`);
    }
    lines.push(`- **Heuristic index:** ${score}/100 (${grade.label})`);
  }
  lines.push(`- **Scope read:** ${coverage.analysedFiles} of ${coverage.treeFiles} files`);
  if (meta.snapshot) {
    lines.push(`- **Snapshot:** ${meta.snapshot.kind} | SHA-256 \`${meta.snapshot.sha256}\``);
  }
  if (coverage.omissions) {
    const omissions = Object.entries(coverage.omissions).filter(([, count]) => count > 0);
    if (omissions.length) lines.push(`- **Unread entries:** ${omissions.map(([reason, count]) => `${reason} ${count}`).join(", ")}`);
  }
  lines.push(`- **Total estimated effort:** ${backlog.totalEffort.min}-${backlog.totalEffort.max} hours`);
  lines.push(`- **Ready now (unblocked frontier):** ${backlog.frontier.length ? backlog.frontier.join(", ") : "None"}`);
  lines.push("");
  lines.push(
    "> Boundary: Static engineering assessment of source and configuration text. Not a security audit, penetration test, or production guarantee."
  );

  if (adjudicated && Array.isArray(adjudicated.workingWell) && adjudicated.workingWell.length > 0) {
    lines.push("");
    lines.push("## What Is Working Well");
    lines.push("");
    for (const win of adjudicated.workingWell) {
      lines.push(`- ${win}`);
    }
  }

  if (backlog.simplifications?.length) {
    lines.push("", "## Simplify after a behavior check", "");
    for (const group of backlog.simplifications) {
      lines.push(`### ${group.title}`, "", group.status === "unused-in-source" ? "Unused in the source. Check the build before removing it." : "Check behavior before changing this.", "", group.why, "", group.action, "", group.verify, "");
      lines.push(group.locations.map(({ label, githubUrl }) => githubUrl
        ? `[\`${label}\`](${githubUrl})` : `\`${label}\``).join(", "), "");
    }
  }
  lines.push("");
  if (backlog.tickets.length === 0) {
    lines.push("No confirmed remediation or investigation tickets were generated from the checks performed.");
    lines.push("");
  }

  for (const wave of backlog.waves) {
    if (wave.tickets.length === 0) continue;
    lines.push(`## ${wave.title} (${wave.effort.min}-${wave.effort.max} hours)`);
    lines.push("");
    for (const t of wave.tickets) {
      lines.push(`### ${t.id}: ${t.title}`);
      lines.push("");
      lines.push(`- **Kind:** ${t.kind}${t.requiresOperatorAuthorisation ? " (requires operator authorisation before destructive changes)" : ""}`);
      lines.push(`- **Severity:** ${t.severity}`);
      if (t.tools && t.tools.length) lines.push(`- **Tools:** ${t.tools.join(", ")}`);
      lines.push(`- **Blocked by:** ${t.blockedBy.length ? t.blockedBy.join(", ") : "None (ready now)"}`);
      lines.push(`- **Estimated effort:** ${t.effort.min}-${t.effort.max} hours (${t.effort.assumption})`);
      const evFormatted = (t.locations && t.locations.length ? t.locations : t.evidence.map((label) => ({ label, githubUrl: null })))
        .map((loc) => (loc.githubUrl ? `[\`${loc.label}\`](${loc.githubUrl})` : `\`${loc.label}\``))
        .join(", ");
      lines.push(`- **Location:** ${evFormatted || "Repository tree"}`);
      lines.push("");
      lines.push(`**Issue:** ${t.issue}`);
      lines.push("");
      lines.push(`**Consequence:** ${t.consequence}`);
      lines.push("");
      lines.push(`**Recommended action:** ${t.action}`);
      lines.push("");
      lines.push("**Acceptance criteria**");
      lines.push("");
      for (const ac of t.acceptanceCriteria) {
        lines.push(`- [ ] ${ac}`);
      }
      lines.push("");
      lines.push("**Coding-agent prompt**");
      lines.push("");
      lines.push("```text");
      lines.push(t.agentPrompt);
      lines.push("```");
      lines.push("");
    }
  }

  if (Array.isArray(dimensions) && dimensions.length > 0) {
    lines.push("");
    lines.push("## Assessment Dimensions");
    lines.push("");
    lines.push("| Dimension | Status | Fix now | Investigate | Improve later | Observations |");
    lines.push("|---|---|---:|---:|---:|---:|");
    for (const d of dimensions) {
      lines.push(
        `| ${d.label} | ${d.status} | ${d.confirmedCount} | ${d.inferredCount} | ${d.improvementCount ?? d.optionalCount ?? 0} | ${d.observationCount} |`
      );
    }
  }

  if (Array.isArray(scannerRuns) && scannerRuns.length > 0) {
    lines.push("");
    lines.push("## Scanner Execution Coverage");
    lines.push("");
    lines.push("| Scanner | Version | Status | Runtime (ms) | Items |");
    lines.push("|---|---|---|---:|---:|");
    for (const r of scannerRuns) {
      const extra = r.error ? ` (${r.error})` : r.reason ? ` (${r.reason})` : r.rulePack ? ` [${r.rulePack}]` : "";
      lines.push(`| ${r.tool} | ${r.version || "n/a"} | ${r.status}${extra} | ${r.durationMs || 0} | ${r.findingsCount || 0} |`);
    }
    const osvRun = scannerRuns.find((r) => r.tool === "osv-scanner" && r.attribution);
    if (osvRun) {
      lines.push("");
      lines.push(`> Attribution: ${osvRun.attribution}.`);
    }
  }

  return lines.join("\n");
}
