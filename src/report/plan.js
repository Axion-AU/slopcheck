/* Remediation plan: turns findings into ordered work with effort ranges.
 *
 * The order is the product. A client paying for this report already knows the
 * findings list from the free scan; what they cannot do is decide what to do
 * first, and how much of their week it costs. Ordering rule:
 *   1. severity, high first
 *   2. within a severity, cheapest first (a 1 hour commit of .gitignore
 *      before a 20 hour test suite)
 *   3. stable by finding id
 *
 * Effort is in hours of one competent developer who knows the stack, working
 * with the existing code. Ranges, never a single number: the low end is the
 * mechanical version, the high end assumes the finding is entangled with
 * something else. Every range carries the assumption that produced it.
 */

const EFFORT = {
  "secret-pattern": {
    min: 1,
    max: 4,
    assumption: "Rotate the exposed credential, purge it from history, and confirm no service depends on the old value.",
    fix: "Rotate the key at the provider first, then rewrite history with git filter-repo, then force-push and tell every collaborator to re-clone.",
  },
  "committed-env": {
    min: 1,
    max: 5,
    assumption: "Delete the file, add it to .gitignore, rotate anything it contained, and document the variable names in .env.example.",
    fix: "Copy the variable names into .env.example, delete the real file, add it to .gitignore, and rotate every value it held.",
  },
  "no-tests": {
    min: 16,
    max: 40,
    assumption: "A first suite covering the money paths and the data model, not full coverage.",
    fix: "Pick the three flows a customer would notice breaking. Write one test per flow against the real function, not a mock of it. Wire the suite into CI so a red build blocks a merge.",
  },
  "thin-tests": {
    min: 8,
    max: 24,
    assumption: "Extend the existing suite to the flows that carry money or customer data.",
    fix: "List the flows that touch payment, auth and persistence. Add tests for those first; ignore UI detail until they are covered.",
  },
  "unsafe-html": {
    min: 4,
    max: 16,
    assumption: "Replace string-built HTML with framework escaping, or sanitise at the boundary, and add a test that a hostile string stays inert.",
    fix: "Find every path where user or database text reaches innerHTML. Replace with text nodes, or run the value through a maintained sanitiser and add a test with a script tag in the input.",
  },
  "type-escapes": {
    min: 2,
    max: 12,
    assumption: "Replace suppressions with real types, one at a time, starting where the suppression hides a data boundary.",
    fix: "Delete one suppression, run the compiler, and fix what it reports. Repeat. Where the type genuinely is unknown, use unknown and narrow it instead of any.",
  },
  "strict-off": {
    min: 2,
    max: 8,
    assumption: "Turn on strict, then work through the errors; expect most to be null checks at boundaries.",
    fix: "Set strict to true, run tsc --noEmit, and fix errors file by file. Land it as one commit so the build stays green.",
  },
  "committed-build": {
    min: 1,
    max: 3,
    assumption: "Remove generated directories from tracking and add them to .gitignore.",
    fix: "git rm -r --cached the generated directories, add them to .gitignore, and confirm a clean clone still builds.",
  },
  "no-lockfile": {
    min: 1,
    max: 2,
    assumption: "Commit a lockfile and make installs use it in CI.",
    fix: "Run a clean install to generate the lockfile, commit it, and change CI to the locked install command (npm ci) so drift is impossible.",
  },
  "mixed-lockfiles": {
    min: 2,
    max: 8,
    assumption: "Pick one package manager, delete the other lockfiles, update CI and docs.",
    fix: "Choose the manager the team actually uses. Delete the other lockfiles and their config, update CI, and add a README line so the next person does not reintroduce it.",
  },
  "huge-file": {
    min: 6,
    max: 24,
    assumption: "Split by responsibility, not by line count, with tests around the seams before moving code.",
    fix: "Identify the separate concerns inside the file. Add tests that pin current behaviour, then extract one concern at a time.",
  },
};

const SEVERITY_FALLBACK = {
  high: { min: 8, max: 24, assumption: "Estimate for a high-severity finding with no standard remedy.", fix: "Triage the evidence first, then size the fix." },
  medium: { min: 3, max: 10, assumption: "Estimate for a medium-severity finding with no standard remedy.", fix: "Triage the evidence first, then size the fix." },
  low: { min: 1, max: 4, assumption: "Estimate for a low-severity finding with no standard remedy.", fix: "Fix when the surrounding code is next touched." },
};

function severityRank(severity) {
  return severity === "high" ? 3 : severity === "medium" ? 2 : 1;
}

function effortFor(finding) {
  const entry = EFFORT[finding.id] || SEVERITY_FALLBACK[finding.severity] || SEVERITY_FALLBACK.medium;
  // Findings that scale with count get a wider band rather than a fixed one.
  if (finding.id === "type-escapes" && typeof finding.why === "string") {
    const counts = finding.why.match(/(\d+)\s+suppression|(\d+)\s+`as any`/g);
    if (counts && counts.length > 1) {
      return { ...entry, max: Math.min(24, entry.max + 6) };
    }
  }
  return entry;
}

/**
 * @param {Array} findings from analyse()
 * @returns {{steps: Array, total: {min: number, max: number}, band: string}}
 */
export function buildPlan(findings) {
  const list = Array.isArray(findings) ? findings.filter((f) => f && f.id) : [];

  const sized = list.map((finding) => {
    const effort = effortFor(finding);
    return {
      findingId: finding.id,
      title: finding.title,
      severity: finding.severity,
      points: finding.points,
      effort: { min: effort.min, max: effort.max, assumption: effort.assumption },
      fix: effort.fix,
      evidence: Array.isArray(finding.evidence) ? finding.evidence.slice(0, 5) : [],
      why: finding.why,
    };
  });

  sized.sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      a.effort.min - b.effort.min ||
      (a.findingId < b.findingId ? -1 : 1)
  );

  const steps = sized.map((step, index) => ({ ...step, order: index + 1 }));
  const total = steps.reduce(
    (sum, step) => ({ min: sum.min + step.effort.min, max: sum.max + step.effort.max }),
    { min: 0, max: 0 }
  );

  return { steps, total, band: describeBand(total) };
}

export function describeBand({ min, max }) {
  if (min === 0 && max === 0) return "No remediation work identified by the checks performed.";
  const days = (hours) => Math.max(1, Math.round((hours / 7.5) * 10) / 10);
  return `${min} to ${max} hours of a developer who knows the stack, roughly ${days(min)} to ${days(max)} working days, if the work is done in the order given.`;
}

/** Effort ranges for a single finding, used by the report body. */
export function effortLabel(effort) {
  if (!effort) return "Not estimated";
  return `${effort.min} to ${effort.max} hours`;
}
