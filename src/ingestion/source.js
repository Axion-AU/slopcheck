/* Shared source ingestion pipeline across public GitHub URLs and local/private ZIPs.
 *
 * Detects single repositories, legitimate monorepos, and multi-repository ZIPs,
 * enforcing product entitlements cleanly without executing uploaded code.
 */

import { parseRepo, pickFiles } from "../analysis.js";
import { checkSubmissionEntitlement, getEntitlement } from "../products/entitlements.js";
import { parseZipArchive } from "./zip.js";

const REPO_MANIFEST_RE =
  /^(?:package\.json|pyproject\.toml|requirements\.txt|Cargo\.toml|go\.mod|composer\.json|Gemfile|pom\.xml|build\.gradle(?:\.kts)?|wrangler\.(?:jsonc?|toml)|README\.md|\.gitignore)$/i;

const MONOREPO_ROOT_RE = /^(?:pnpm-workspace\.yaml|turbo\.json|nx\.json|lerna\.json|go\.work)$/i;

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function hasRootWorkspaceCoordinator(entriesAtRoot, allPaths) {
  for (const e of entriesAtRoot) {
    if (MONOREPO_ROOT_RE.test(e.path)) return true;
    if (e.path === "package.json") {
      const pkg = safeJsonParse(e.text);
      if (pkg && pkg.workspaces) return true;
    }
    if (e.path === "Cargo.toml" && /\[workspace\]/i.test(e.text)) return true;
    if (e.path === "pyproject.toml" && /\[tool\.(?:uv\.workspace|poetry)\]/i.test(e.text)) return true;
  }
  const hasRootPkg = entriesAtRoot.some((e) => e.path === "package.json" || e.path === "go.work");
  const hasMonorepoDirs = allPaths.some((p) => /^(?:apps|packages|services|libs)\/[^/]+\//i.test(p));
  return hasRootPkg && hasMonorepoDirs;
}

function stripTopWrapperIfSingleRoot(allPaths, entries, gitMarkers) {
  const topSegments = new Set(allPaths.map((p) => p.split("/")[0]).filter(Boolean));
  if (topSegments.size !== 1) {
    return { allPaths, entries, gitMarkers, strippedPrefix: null };
  }
  const [soleTop] = [...topSegments];
  // Only strip if the sole top directory actually contains files (e.g. GitHub zip root `repo-main/`)
  const prefix = `${soleTop}/`;
  const allUnderTop = allPaths.every((p) => p.startsWith(prefix));
  if (!allUnderTop) return { allPaths, entries, gitMarkers, strippedPrefix: null };

  return {
    strippedPrefix: soleTop,
    allPaths: allPaths.map((p) => p.slice(prefix.length)).filter(Boolean),
    entries: entries.map((e) => ({ ...e, path: e.path.slice(prefix.length) })).filter((e) => e.path),
    gitMarkers: gitMarkers
      .filter((m) => m === soleTop || m.startsWith(prefix))
      .map((m) => (m === soleTop ? "" : m.slice(prefix.length))),
  };
}

/**
 * Inspect parsed ZIP entries and distinguish:
 *   - single repository (including legitimate monorepo)
 *   - multi-repository archive (2+ independent sub-roots with no shared workspace)
 */
export function detectArchiveRepositories(parsedZip, fallbackName = "uploaded-archive") {
  const unwrapped = stripTopWrapperIfSingleRoot(
    parsedZip.allPaths || [],
    parsedZip.entries || [],
    parsedZip.gitMarkers || []
  );

  const paths = unwrapped.allPaths;
  const entries = unwrapped.entries;
  const rootEntries = entries.filter((e) => !e.path.includes("/"));
  const rootPaths = paths.filter((p) => !p.includes("/"));
  const hasRootManifest = rootPaths.some((p) => REPO_MANIFEST_RE.test(p));
  const isMonorepo = hasRootWorkspaceCoordinator(rootEntries, paths);

  const subDirs = [...new Set(paths.map((p) => p.includes("/") ? p.split("/")[0] : null).filter(Boolean))];
  const independentSubRoots = [];
  for (const dir of subDirs) {
    if (/^(?:src|lib|app|public|assets|docs|test|tests|scripts|components|pages)$/i.test(dir)) continue;
    const prefix = `${dir}/`;
    const subPaths = paths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
    const hasSubGit = unwrapped.gitMarkers.includes(dir);
    const hasSubManifest = subPaths.some((p) => !p.includes("/") && /^(?:package\.json|pyproject\.toml|Cargo\.toml|go\.mod|composer\.json|Gemfile|wrangler\.(?:jsonc?|toml))$/i.test(p));
    if (hasSubGit || (hasSubManifest && !isMonorepo && !hasRootManifest)) {
      independentSubRoots.push(dir);
    }
  }

  if (independentSubRoots.length >= 2 && (!isMonorepo || independentSubRoots.some((d) => unwrapped.gitMarkers.includes(d)))) {
    const groups = [];
    for (const dir of independentSubRoots.sort()) {
      const prefix = `${dir}/`;
      const repoPaths = paths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
      const repoEntries = entries
        .filter((e) => e.path.startsWith(prefix))
        .map((e) => ({ ...e, path: e.path.slice(prefix.length) }));
      groups.push({
        id: dir,
        name: dir,
        paths: repoPaths,
        entries: repoEntries,
        monorepo: hasRootWorkspaceCoordinator(repoEntries.filter((e) => !e.path.includes("/")), repoPaths),
      });
    }
    return {
      multiRepoZipDetected: true,
      groups,
    };
  }

  const repoName = unwrapped.strippedPrefix || fallbackName.replace(/\.zip$/i, "") || "uploaded-repo";
  return {
    multiRepoZipDetected: false,
    groups: [
      {
        id: repoName,
        name: repoName,
        paths,
        entries,
        monorepo: isMonorepo,
      },
    ],
  };
}

export function buildRepoTreeFromEntries({ name, paths, entries, limits }) {
  const maxFiles = limits.zipMaxFiles || limits.maxFiles || 500;
  const maxBytes = limits.zipMaxBytes || limits.maxTotalBytes || 6 * 1024 * 1024;
  const entryMap = new Map(entries.map((e) => [e.path, e]));

  // Use prioritise selector first, then remaining text files shallow-first
  const priorityOrder = pickFiles(paths, maxFiles);
  const orderedPaths = [...priorityOrder];
  const seen = new Set(priorityOrder);
  const rest = [...entryMap.keys()].filter((p) => !seen.has(p)).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  for (const p of rest) {
    if (orderedPaths.length >= maxFiles) break;
    orderedPaths.push(p);
  }

  const files = {};
  let bytesRead = 0;
  let truncated = false;
  const skippedByBudget = [];
  for (const p of orderedPaths) {
    const item = entryMap.get(p);
    if (!item) continue;
    if (Object.keys(files).length >= maxFiles || bytesRead + item.size > maxBytes) {
      truncated = true;
      if (skippedByBudget.length < 25) skippedByBudget.push(p);
      continue;
    }
    files[p] = item.text;
    bytesRead += item.size;
  }
  const budgetSkippedCount = Math.max(0, entryMap.size - Object.keys(files).length);
  if (budgetSkippedCount > 0) {
    truncated = true;
    for (const p of rest) {
      if (skippedByBudget.length >= 25) break;
      if (!Object.hasOwn(files, p) && !skippedByBudget.includes(p)) {
        skippedByBudget.push(p);
      }
    }
  }

  return {
    name,
    paths,
    files,
    bytesRead,
    truncated,
    eligibleTextFiles: entryMap.size,
    budgetSkippedCount,
    skippedByBudget,
  };
}

/**
 * Ingest arbitrary combination of repository URLs and local ZIP files under
 * explicit product entitlement enforcement.
 */
export async function ingestProjectSources({
  urls = [],
  zipInputs = [], // array of { name: string, bytes: Uint8Array }
  tierId = "slopcheck-free",
  selectedRepoId = null,
  fetchUrlRepoFn = null,
} = {}) {
  const entitlement = getEntitlement(tierId);
  const collected = [];
  let multiRepoZipDetected = false;
  let detectedRepoNames = [];

  for (const rawUrl of urls) {
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) continue;
    const parsed = parseRepo(trimmed);
    if (!parsed) {
      return {
        ok: false,
        code: "invalid_repo_url",
        message: `Could not parse repository URL: "${trimmed}". Use owner/repository or https://github.com/owner/repository.`,
      };
    }
    if (typeof fetchUrlRepoFn !== "function") {
      return {
        ok: false,
        code: "missing_fetcher",
        message: "GitHub URL fetcher is required to load repository URLs.",
      };
    }
    const fetched = await fetchUrlRepoFn(parsed, entitlement);
    collected.push({
      id: `${parsed.owner}/${parsed.repo}`,
      name: `${parsed.owner}/${parsed.repo}`,
      sourceKind: "github",
      url: `https://github.com/${parsed.owner}/${parsed.repo}`,
      branch: fetched.branch || "HEAD",
      privateSource: false,
      monorepo: hasRootWorkspaceCoordinator(
        Object.entries(fetched.files || {})
          .filter(([p]) => !p.includes("/"))
          .map(([p, text]) => ({ path: p, text })),
        fetched.paths || []
      ),
      paths: fetched.paths || [],
      files: fetched.files || {},
      bytesRead: fetched.bytesRead || 0,
      truncated: Boolean(fetched.truncated),
      omissions: fetched.omissions || [],
    });
  }

  for (const zipItem of zipInputs) {
    const parsedZip = await parseZipArchive(zipItem.bytes, {
      maxCompressedBytes: entitlement.limits.zipMaxCompressedBytes || 30 * 1024 * 1024,
      maxFileBytes: entitlement.limits.githubMaxFileBytes || 256 * 1024,
    });
    const detected = detectArchiveRepositories(parsedZip, zipItem.name || "archive.zip");
    if (detected.multiRepoZipDetected) {
      multiRepoZipDetected = true;
      detectedRepoNames = detected.groups.map((g) => g.name);
    }

    for (const group of detected.groups) {
      if (entitlement.id === "slopcheck-free" && selectedRepoId && group.id !== selectedRepoId) {
        continue;
      }
      const tree = buildRepoTreeFromEntries({
        name: group.name,
        paths: group.paths,
        entries: group.entries,
        limits: entitlement.limits,
      });
      collected.push({
        id: group.id,
        name: group.name,
        sourceKind: "zip",
        url: null,
        branch: null,
        privateSource: true,
        monorepo: Boolean(group.monorepo),
        paths: tree.paths,
        files: tree.files,
        bytesRead: tree.bytesRead,
        truncated: tree.truncated,
        omissions: tree.skippedByBudget || [],
        exclusions: {
          ...(parsedZip.exclusions || {}),
          budgetLimit: tree.budgetSkippedCount || 0,
        },
        excludedSample: parsedZip.excludedSample || [],
        eligibleTextFiles: tree.eligibleTextFiles,
      });
    }
  }

  const check = checkSubmissionEntitlement(tierId, {
    repositoryCount: collected.length,
    multiRepoZipDetected: multiRepoZipDetected && collected.length > 1,
    selectedRepoId,
  });

  if (!check.ok) {
    return {
      ok: false,
      code: check.code,
      message: check.message,
      multiRepoZipDetected,
      detectedRepoNames,
      repositories: collected,
    };
  }

  if (collected.length === 0) {
    return {
      ok: false,
      code: "empty_submission",
      message: "No readable source files were found in the submitted repository or ZIP archive.",
    };
  }

  return {
    ok: true,
    tierId: entitlement.id,
    repositories: collected,
    privateSource: collected.some((r) => r.privateSource),
    multiRepoZipDetected,
    detectedRepoNames,
  };
}
