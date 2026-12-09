/* Bounded commit history and change-size reviewability scanner (#25).
 *
 * Evaluates up to 30 commits for change size distribution (median, p90, max)
 * while separating lockfiles, generated files, migrations, initial imports,
 * and merge commits from genuine oversized source changes. Cleanly skips ZIP
 * archives and unavailable/shallow history without penalising the score.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";

export const MAX_COMMITS_WINDOW = 30;
const OVERSIZED_SOURCE_LINES_THRESHOLD = 1500;

const LOCKFILE_RE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum)$/i;
const GENERATED_RE = /(?:^|\/)(?:dist|build|\.next|coverage|vendor|generated|__generated__)\/|\.(?:min\.js|min\.css|map|snap)$/i;
const MIGRATION_RE = /(?:^|\/)(?:migrations|prisma\/migrations|supabase\/migrations)\//i;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function median(sorted) {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

function classifyCommit(commit, index, totalCommits) {
  const message = String(commit.message || "").split("\n")[0].trim();
  const files = Array.isArray(commit.files) ? commit.files : [];
  const isMerge = (commit.parentsCount || 0) > 1 || /^Merge\s+(?:pull request|branch|remote-tracking)/i.test(message);
  const isInitial = Boolean(commit.isRoot) || (index === totalCommits - 1 && /^(?:initial|init|first commit|bootstrap)\b/i.test(message));

  let totalLines = 0;
  let excludedLines = 0;
  let sourceLines = 0;
  let lockfileCount = 0;
  let generatedCount = 0;
  let migrationCount = 0;

  if (files.length > 0) {
    for (const f of files) {
      const path = String(f.filename || f.path || "");
      const delta = (Number(f.additions) || 0) + (Number(f.deletions) || 0);
      totalLines += delta;
      if (LOCKFILE_RE.test(path)) {
        lockfileCount++;
        excludedLines += delta;
      } else if (GENERATED_RE.test(path)) {
        generatedCount++;
        excludedLines += delta;
      } else if (MIGRATION_RE.test(path)) {
        migrationCount++;
        excludedLines += delta;
      } else {
        sourceLines += delta;
      }
    }
  } else {
    totalLines = (Number(commit.additions) || 0) + (Number(commit.deletions) || 0);
    sourceLines = totalLines;
  }

  return {
    sha: String(commit.sha || "").slice(0, 40),
    shortSha: String(commit.sha || "").slice(0, 7),
    date: commit.date || null,
    message: message.slice(0, 120),
    isMerge,
    isInitial,
    totalLines,
    sourceLines,
    excludedLines,
    lockfileCount,
    generatedCount,
    migrationCount,
    filesChanged: files.length || Number(commit.filesChanged) || 0,
  };
}

export function runCommitHistoryScanner({
  commits = null,
  sourceKind = "github",
  shallow = false,
  repoName = "",
  commitSha = "default-branch",
} = {}) {
  const t0 = Date.now();
  if (sourceKind === "zip") {
    return {
      scannerRun: {
        tool: "commit-history",
        version: "1.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: Date.now() - t0,
        findingsCount: 0,
        reason: "Local ZIP archive has no git commit history.",
      },
      evidence: [],
      metrics: null,
    };
  }

  if (!Array.isArray(commits) || commits.length === 0) {
    return {
      scannerRun: {
        tool: "commit-history",
        version: "1.0.0",
        status: SCANNER_STATUS.SKIPPED,
        durationMs: Date.now() - t0,
        findingsCount: 0,
        reason: shallow ? "Shallow clone history unavailable." : "Commit history metadata was not provided.",
      },
      evidence: [],
      metrics: null,
    };
  }

  const bounded = commits.slice(0, MAX_COMMITS_WINDOW);
  const classified = bounded.map((c, idx) => classifyCommit(c, idx, bounded.length));
  const totalSorted = classified.map((c) => c.totalLines).sort((a, b) => a - b);
  const sourceSorted = classified
    .filter((c) => !c.isMerge && !c.isInitial)
    .map((c) => c.sourceLines)
    .sort((a, b) => a - b);

  const dates = classified.map((c) => c.date).filter(Boolean).sort();
  const metrics = {
    sampleSize: classified.length,
    historyWindow: dates.length > 0 ? { oldestDate: dates[0], newestDate: dates[dates.length - 1] } : null,
    shallow: Boolean(shallow),
    medianChangedLines: median(sourceSorted.length ? sourceSorted : totalSorted),
    p90ChangedLines: percentile(sourceSorted.length ? sourceSorted : totalSorted, 90),
    maxChangedLines: totalSorted[totalSorted.length - 1] || 0,
    mergeCommits: classified.filter((c) => c.isMerge).length,
    initialImports: classified.filter((c) => c.isInitial).length,
    oversizedSourceCommits: [],
  };

  const oversized = classified.filter(
    (c) => !c.isMerge && !c.isInitial && c.sourceLines >= OVERSIZED_SOURCE_LINES_THRESHOLD
  );
  metrics.oversizedSourceCommits = oversized.map((c) => ({
    sha: c.sha,
    shortSha: c.shortSha,
    sourceLines: c.sourceLines,
    totalLines: c.totalLines,
    message: c.message,
  }));

  const evidence = [];
  if (oversized.length > 0) {
    const top = oversized.slice(0, 5);
    const summaryRefs = top.map((c) => `${c.shortSha} (+-${c.sourceLines} source lines: "${c.message}")`).join("; ");
    evidence.push(
      makeEvidenceItem({
        tool: { name: "commit-history", version: "1.0.0" },
        ruleId: "oversized-commit-history",
        dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
        commitSha,
        path: "",
        fileRole: "config",
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: oversized.length >= 3 || top[0].sourceLines >= 5000 ? "medium" : "low",
        confidence: "medium",
        title: `${oversized.length} oversized non-trivial commit${oversized.length === 1 ? "" : "s"} in recent ${classified.length}-commit window`,
        summary: `Median source commit delta is ${metrics.medianChangedLines} lines (p90: ${metrics.p90ChangedLines}, max: ${metrics.maxChangedLines}). Large commits (${summaryRefs}) are harder to review and bisect, even after excluding lockfiles, generated files, migrations, merges, and initial imports.`,
        evidence: {
          metric: metrics,
          related: repoName && repoName.includes("/")
            ? top.map((c) => ({ path: `https://github.com/${repoName}/commit/${c.sha}` }))
            : [],
          consequence: "Multi-thousand-line changes bundle unrelated edits and obscure regressions during review or rollback.",
          recommendedAction: "Review the cited commit(s) for test coverage and split future changes into smaller, focused pull requests.",
        },
        triage: {
          status: "active",
          reason: `Bounded window of ${classified.length} commits; process metric only (does not penalise branching model or infer authorship).`,
        },
      })
    );
  } else {
    evidence.push(
      makeEvidenceItem({
        tool: { name: "commit-history", version: "1.0.0" },
        ruleId: "commit-history-summary",
        dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
        commitSha,
        path: "",
        fileRole: "config",
        classification: CLASSIFICATIONS.OBSERVATION,
        severity: "low",
        confidence: "high",
        title: `Commit size profile across ${classified.length} commits: median ${metrics.medianChangedLines} lines (p90 ${metrics.p90ChangedLines})`,
        summary: `Recent history window shows manageable source commit sizes after separating lockfiles, generated assets, migrations, merges, and initial imports.`,
        evidence: {
          metric: metrics,
          consequence: "Small, focused commits simplify code review and regression diagnosis.",
          recommendedAction: "Keep changes scoped with matching tests.",
        },
      })
    );
  }

  return {
    scannerRun: {
      tool: "commit-history",
      version: "1.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - t0,
      findingsCount: evidence.length,
    },
    evidence,
    metrics,
  };
}

/**
 * Bounded GitHub REST commit history fetcher (<= 30 commits list + <= maxDetailFetches stats).
 */
export async function fetchGithubCommitHistory({
  owner,
  repo,
  branch = "HEAD",
  token = null,
  fetchImpl = fetch,
  maxCommits = MAX_COMMITS_WINDOW,
  maxDetailFetches = 10,
} = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "slopcheck-history/1.0",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const cap = Math.min(MAX_COMMITS_WINDOW, Math.max(1, maxCommits));
  const listUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=${cap}`;
  const listRes = await fetchImpl(listUrl, { headers, signal: AbortSignal.timeout(8000) });
  if (!listRes.ok) return null;
  const list = await listRes.json().catch(() => null);
  if (!Array.isArray(list) || list.length === 0) return null;

  const detailCap = Math.min(list.length, token ? cap : maxDetailFetches);
  const commits = [];
  for (let i = 0; i < detailCap; i++) {
    const entry = list[i];
    if (!entry?.sha) continue;
    const detailRes = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(entry.sha)}`,
      { headers, signal: AbortSignal.timeout(8000) }
    ).catch(() => null);
    if (!detailRes || !detailRes.ok) {
      commits.push({
        sha: entry.sha,
        date: entry.commit?.author?.date || null,
        message: entry.commit?.message || "",
        parentsCount: Array.isArray(entry.parents) ? entry.parents.length : 1,
        files: [],
      });
      continue;
    }
    const detail = await detailRes.json().catch(() => null);
    commits.push({
      sha: entry.sha,
      date: detail?.commit?.author?.date || entry.commit?.author?.date || null,
      message: detail?.commit?.message || entry.commit?.message || "",
      parentsCount: Array.isArray(detail?.parents) ? detail.parents.length : 1,
      isRoot: Array.isArray(detail?.parents) && detail.parents.length === 0,
      files: Array.isArray(detail?.files) ? detail.files : [],
    });
  }
  return commits;
}
