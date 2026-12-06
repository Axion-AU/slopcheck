/* One paid assessment can cover more than one project.
 *
 * Violet has two Lovable projects. The buyer's problem is not "is repo A bad?"
 * but "which of these two is the real one, and what is duplicated between
 * them?" So a coordinated assessment is built from several source trees that
 * each keep their own boundary and their own evidence paths.
 *
 * A source is either a public GitHub repository or an uploaded ZIP. Both are
 * reduced to the same shape { name, tree } and merged by a single function so
 * the report can name the project behind every observation.
 */

import { createHash } from "node:crypto";
import { parseRepo } from "../analysis.js";
import { RepoError } from "./tar.js";

export const MAX_PROJECTS = 4;

const UPLOAD_REF = /^(?:zip|upload|archive):([A-Za-z0-9_-]{12,80})$/i;

export function sanitiseProjectName(input, fallback = "project") {
  const cleaned = String(input || "")
    .replace(/\.(?:zip|tar|gz|tgz)$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || fallback;
}

/**
 * Decide what the checkout is asking for.
 *   "owner/repo"                       -> one repository
 *   "owner/a, owner/b"                 -> two repositories, assessed together
 *   "zip:AbCdEf1234567890"             -> one uploaded archive
 * Returns null when the value is not a source reference at all.
 */
export function parseSourceRequest(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;

  const upload = text.match(UPLOAD_REF);
  if (upload) return { kind: "zip", uploadId: upload[1] };

  const tokens = text
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;

  const repos = [];
  const invalid = [];
  for (const token of tokens) {
    const repo = parseRepo(token);
    if (repo) repos.push(repo);
    else invalid.push(token);
  }
  if (repos.length === 0) return null;
  if (invalid.length > 0) {
    return { kind: "invalid", reason: `These entries are not public GitHub repository addresses: ${invalid.join(", ")}` };
  }
  if (repos.length > MAX_PROJECTS) {
    return { kind: "invalid", reason: `A combined assessment covers up to ${MAX_PROJECTS} projects.` };
  }
  const seen = new Set();
  const unique = [];
  for (const repo of repos) {
    const key = `${repo.owner}/${repo.repo}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(repo);
  }
  return { kind: "repositories", repos: unique };
}

/** A buyer-facing label for the whole assessment. */
export function sourceLabel(source) {
  if (!source) return "your projects";
  if (source.kind === "repositories") {
    return source.repos.map((r) => `${r.owner}/${r.repo}`).join(" + ");
  }
  return "your uploaded projects";
}


/** Split a flat ZIP tree into one tree per top-level project folder. */
export function splitZipProjects(tree) {
  const paths = Array.isArray(tree?.paths) ? tree.paths : [];
  const files = tree?.files || {};
  const groups = new Map();

  for (const path of paths) {
    const segments = path.split("/");
    // A file at the archive root belongs to a shared project.
    const key = segments.length > 1 ? segments[0] : "";
    if (!groups.has(key)) groups.set(key, { paths: [], files: {} });
    groups.get(key).paths.push(path);
  }
  for (const [path, text] of Object.entries(files)) {
    const segments = path.split("/");
    const key = segments.length > 1 ? segments[0] : "";
    if (!groups.has(key)) groups.set(key, { paths: [], files: {} });
    groups.get(key).files[path] = text;
  }

  const named = [];
  let loose = null;
  for (const [key, group] of groups) {
    if (key === "") {
      loose = group;
      continue;
    }
    // Each group's paths still carry the folder prefix; strip it so the
    // project's own tree looks like a repository again.
    const prefix = `${key}/`;
    const nextPaths = group.paths.map((p) => p.slice(prefix.length)).filter(Boolean);
    const nextFiles = {};
    for (const [p, text] of Object.entries(group.files)) {
      if (!p.startsWith(prefix)) continue;
      nextFiles[p.slice(prefix.length)] = text;
    }
    named.push({ name: sanitiseProjectName(key), tree: { ...group, paths: nextPaths, files: nextFiles } });
  }

  if (loose && loose.paths.length > 0) {
    // Root-level files (README, package.json) are shared scaffolding, not a
    // project. Fold them into the first project so nothing is silently lost.
    if (named.length > 0) {
      const target = named[0].tree;
      target.paths = [...target.paths, ...loose.paths];
      Object.assign(target.files, loose.files);
    } else {
      named.push({ name: "project", tree: loose });
    }
  }

  return named.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function projectStats(name, tree) {
  const files = tree?.files || {};
  const paths = Array.isArray(tree?.paths) ? tree.paths : Object.keys(files);
  const manifests = paths.filter((p) => /(?:^|\/)(?:package\.json|pyproject\.toml|requirements\.txt|go\.mod|Cargo\.toml|composer\.json)$/.test(p));
  let declaredName = null;
  for (const manifest of manifests) {
    const text = files[manifest];
    if (!text || !manifest.endsWith("package.json")) continue;
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed.name === "string" && parsed.name.trim()) declaredName = parsed.name.trim();
    } catch {
      // A malformed manifest is a finding, not a crash.
    }
    if (declaredName) break;
  }
  return {
    name,
    declaredName,
    treeFiles: tree?.treeFiles || paths.length,
    analysedFiles: Object.keys(files).length,
    sourceFiles: paths.filter((p) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|php|java|kt|swift|cs|rs)$/i.test(p)).length,
    manifests: manifests.slice(0, 12),
    bytesRead: tree?.bytesRead || Object.entries(files).reduce((sum, [, text]) => sum + (text ? text.length : 0), 0),
  };
}

function contentHashes(projects) {
  const byProject = new Map();
  for (const project of projects) {
    const hashes = new Map();
    for (const [path, text] of Object.entries(project.tree.files || {})) {
      if (!text || text.length < 120) continue;
      if (/\.(?:lock|min\.js|map)$/i.test(path)) continue;
      const hash = createHash("sha256").update(text).digest("hex");
      if (!hashes.has(hash)) hashes.set(hash, path);
    }
    byProject.set(project.name, hashes);
  }
  return byProject;
}

/** The same relative path appearing in more than one project. */
export function findSharedPaths(projects, tree = null) {
  if (!Array.isArray(projects) || projects.length < 2) return [];
  const names = new Set(projects.map((p) => p.name).filter(Boolean));
  const index = new Map();

  const fileKeys = tree && tree.files ? Object.keys(tree.files) : [];
  const sourcePaths = fileKeys.length
    ? fileKeys
    : Array.isArray(tree?.paths)
      ? tree.paths
      : null;

  if (sourcePaths) {
    // Paths in the merged tree are namespaced as "<project>/<relative path>".
    for (const path of sourcePaths) {
      const slash = path.indexOf("/");
      if (slash <= 0) continue;
      const project = path.slice(0, slash);
      if (!names.has(project)) continue;
      const relative = path.slice(slash + 1);
      if (!index.has(relative)) index.set(relative, []);
      index.get(relative).push(project);
    }
  } else {
    for (const project of projects) {
      for (const path of Object.keys(project.tree?.files || {})) {
        if (!index.has(path)) index.set(path, []);
        index.get(path).push(project.name);
      }
    }
  }

  const shared = [];
  for (const [path, owners] of index) {
    const distinct = [...new Set(owners)];
    if (distinct.length < 2) continue;
    shared.push({ path, projects: distinct });
  }
  shared.sort((a, b) => b.projects.length - a.projects.length || a.path.localeCompare(b.path));
  return shared.slice(0, 25);
}

/**
 * Plain-language notes about what the two projects have in common. This is the
 * "is one of these a copy of the other" answer a non-technical buyer needs, and
 * it is deliberately worded as observation, not a verdict.
 */
export function summariseCrossProject(projects, duplicates = [], tree = null) {
  const list = Array.isArray(projects) ? projects : [];
  if (list.length < 2) return null;
  const shared = findSharedPaths(list, tree);
  const identical = Array.isArray(duplicates) ? duplicates : [];
  const identicalFiles = identical.reduce((sum, group) => sum + group.copies.length, 0);
  const biggest = [...list].sort((a, b) => (b.sourceFiles || 0) - (a.sourceFiles || 0))[0];

  const notes = [];
  if (identical.length === 0) {
    notes.push("No file with identical contents was found in both projects at this size threshold.");
  } else {
    notes.push(
      `${identical.length} file${identical.length === 1 ? " appears" : "s appear"} with identical contents in more than one project (${identicalFiles} copies). Those are candidates for a shared package rather than two maintained copies.`
    );
  }
  if (shared.length > 0) {
    const important = shared.filter((s) => /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig\.json|vite\.config\.[jt]s|tailwind\.config\.[jt]s|supabase\/|\.env)/.test(s.path));
    const ordered = [...important, ...shared.filter((s) => !important.includes(s))];
    const sample = ordered.slice(0, 4).map((s) => s.path);
    notes.push(
      `${shared.length} relative path${shared.length === 1 ? " exists" : "s exist"} in more than one project. Shared paths indicate competing sources of truth: ${sample.join(", ")}${shared.length > sample.length ? ", and others" : ""}. Confirm which copy is authoritative before changing either.`
    );
  }
  if (biggest) {
    notes.push(`Largest source tree: ${biggest.name} (${biggest.sourceFiles} source files, ${biggest.analysedFiles} analysed).`);
  }
  return {
    projects: list.map((p) => p.name),
    identicalGroups: identical.length,
    identicalFiles,
    sharedPaths: shared.length,
    sharedPathSamples: shared.slice(0, 10),
    largestProject: biggest ? biggest.name : null,
    notes,
  };
}

export function findCrossProjectDuplicates(projects) {
  if (!Array.isArray(projects) || projects.length < 2) return [];
  const hashes = contentHashes(projects);
  const index = new Map();
  for (const [projectName, map] of hashes) {
    for (const [hash, path] of map) {
      if (!index.has(hash)) index.set(hash, []);
      index.get(hash).push({ project: projectName, path });
    }
  }
  const duplicates = [];
  for (const [, copies] of index) {
    const projectsInvolved = new Set(copies.map((c) => c.project));
    if (projectsInvolved.size < 2) continue;
    duplicates.push({ copies, projects: [...projectsInvolved].sort() });
  }
  duplicates.sort((a, b) => b.copies.length - a.copies.length || a.copies[0].path.localeCompare(b.copies[0].path));
  return duplicates.slice(0, 25);
}

/**
 * Merge per-project trees into the single namespaced tree the assessment
 * pipeline consumes. Every path carries its project name, so every finding
 * location still says which project and file it came from.
 */
export function composeProjectTree(projects) {
  if (!Array.isArray(projects) || projects.length === 0) {
    throw new RepoError("no_projects", "No projects were found in the supplied source.");
  }
  const used = new Set();
  const normalised = projects.map((project, i) => {
    let name = sanitiseProjectName(project.name, `project-${i + 1}`);
    let suffix = 2;
    while (used.has(name.toLowerCase())) name = `${name}-${suffix++}`;
    used.add(name.toLowerCase());
    // Archive wrappers are removed by the caller (tar.js strips the GitHub
    // root, splitZipProjects strips the export folder). Stripping again here
    // would eat a real source directory when every project shares one.
    const tree = project.tree || {};
    return { name, tree };
  });

  const paths = [];
  let treeFiles = 0;
  let bytesRead = 0;
  const files = {};
  const omissions = { binary: 0, oversized: 0, budget: 0, rejected: 0 };

  for (const project of normalised) {
    const prefix = `${project.name}/`;
    for (const path of project.tree.paths || []) {
      paths.push(`${prefix}${path}`);
    }
    for (const [path, text] of Object.entries(project.tree.files || {})) {
      files[`${prefix}${path}`] = text;
      bytesRead += text ? text.length : 0;
    }
    treeFiles += project.tree.treeFiles || (project.tree.paths || []).length;
    const sourceOmissions = project.tree.omissions;
    if (sourceOmissions) {
      for (const key of Object.keys(omissions)) omissions[key] += sourceOmissions[key] || 0;
    }
  }

  return {
    tree: {
      paths,
      files,
      treeFiles,
      analysedFiles: Object.keys(files).length,
      bytesRead,
      truncated: normalised.some((p) => p.tree.truncated),
      omissions,
      multiProject: true,
    },
    projects: normalised.map((p) => ({
      ...projectStats(p.name, p.tree),
      sha256: p.tree.archiveSha256 || null,
      snapshot: p.tree.snapshot || null,
    })),
    duplicates: findCrossProjectDuplicates(normalised),
  };
}
