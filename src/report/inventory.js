/* Dependency and licence inventory.
 *
 * Reads package.json and a lockfile from the fetched tree and produces:
 *   - declared dependency counts by scope
 *   - resolved versions where the lockfile gives them
 *   - a licence histogram, grouped by obligation kind
 *   - flags: strong copyleft in production, unknown licences, wildcard ranges
 *
 * Only npm-family lockfiles are parsed (package-lock.json v1/v2/v3 and
 * npm-shrinkwrap.json). pnpm and yarn lockfiles are detected and reported as
 * present but not parsed, because guessing at their formats produces an
 * inventory that looks complete and is not.
 */

const PERMISSIVE = new Set([
  "mit",
  "mit-0",
  "isc",
  "bsd-2-clause",
  "bsd-3-clause",
  "bsd",
  "0bsd",
  "apache-2.0",
  "apache 2.0",
  "unlicense",
  "cc0-1.0",
  "blueoak-1.0.0",
  "python-2.0",
  "wtfpl",
  "zlib",
  "artistic-2.0",
  "psf-2.0",
  "bsl-1.0",
]);

const WEAK_COPYLEFT = new Set([
  "lgpl-2.1",
  "lgpl-2.1-only",
  "lgpl-2.1-or-later",
  "lgpl-3.0",
  "lgpl-3.0-only",
  "lgpl-3.0-or-later",
  "mpl-2.0",
  "epl-2.0",
  "epl-1.0",
  "cddl-1.0",
  "cddl-1.1",
]);

const STRONG_COPYLEFT = new Set([
  "gpl-2.0",
  "gpl-2.0-only",
  "gpl-2.0-or-later",
  "gpl-3.0",
  "gpl-3.0-only",
  "gpl-3.0-or-later",
  "agpl-3.0",
  "agpl-3.0-only",
  "agpl-3.0-or-later",
  "sspl-1.0",
  "osl-3.0",
  "eupl-1.2",
  "cc-by-sa-4.0",
]);

export const LICENCE_KINDS = {
  PERMISSIVE: "permissive",
  WEAK_COPYLEFT: "weak copyleft",
  STRONG_COPYLEFT: "strong copyleft",
  UNKNOWN: "unknown",
};

function normaliseLicence(value) {
  if (!value) return null;
  if (typeof value === "object") {
    if (typeof value.type === "string") return value.type.trim();
    return null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  // SPDX expressions such as "(MIT OR Apache-2.0)" are reported with the first
  // clause so the histogram stays readable, and the raw string is kept.
  return text.replace(/^\(|\)$/g, "");
}

export function licenceKind(licence) {
  if (!licence) return LICENCE_KINDS.UNKNOWN;
  const first = licence
    .replace(/^[\(\[]+/, "")
    .split(/\s+OR\s+|\s+AND\s+|\//i)[0]
    .trim()
    .toLowerCase();
  if (PERMISSIVE.has(first)) return LICENCE_KINDS.PERMISSIVE;
  if (WEAK_COPYLEFT.has(first)) return LICENCE_KINDS.WEAK_COPYLEFT;
  if (STRONG_COPYLEFT.has(first)) return LICENCE_KINDS.STRONG_COPYLEFT;
  return LICENCE_KINDS.UNKNOWN;
}

function safeJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const LOCKFILE_MANAGERS = [
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
];

function findManifest(files, paths) {
  if (typeof files["package.json"] === "string") return "package.json";
  if (typeof files["pyproject.toml"] === "string") return "pyproject.toml";
  const nested = paths
    .filter((path) => path.endsWith("/package.json"))
    .filter((path) => !path.includes("node_modules/") && !path.includes("/test/") && !path.includes("/fixtures/"))
    .sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
  return nested[0] || null;
}

/** Walk an npm lockfile v1 `dependencies` tree, bounded. */
function walkV1(deps, rows, depth) {
  if (!deps || typeof deps !== "object" || depth > 10) return;
  for (const [name, entry] of Object.entries(deps)) {
    if (!entry || typeof entry !== "object") continue;
    rows.push({
      name,
      version: typeof entry.version === "string" ? entry.version : null,
      licence: normaliseLicence(entry.license ?? entry.licences),
      scope: "resolved",
    });
    if (entry.dependencies) walkV1(entry.dependencies, rows, depth + 1);
  }
}

function readResolved(lockText) {
  const lock = safeJSON(lockText);
  if (!lock || typeof lock !== "object") return null;
  const rows = [];

  if (lock.packages && typeof lock.packages === "object") {
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!entry || typeof entry !== "object") continue;
      if (!path.startsWith("node_modules/")) continue;
      const segments = path.split("node_modules/");
      const name = segments[segments.length - 1];
      if (!name || name.includes("/node_modules")) continue;
      rows.push({
        name,
        version: typeof entry.version === "string" ? entry.version : null,
        licence: normaliseLicence(entry.license ?? entry.licenses),
        scope: entry.dev ? "dev" : entry.optional ? "optional" : "prod",
      });
    }
    if (rows.length) return rows;
  }

  if (lock.dependencies && typeof lock.dependencies === "object") {
    walkV1(lock.dependencies, rows, 0);
    return rows;
  }
  return rows;
}

function readPnpmResolved(lockText) {
  if (typeof lockText !== "string") return [];
  const lines = lockText.split(/\r?\n/);
  const rows = [];
  let inPackages = false;

  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^[a-zA-Z0-9_-]+:/.test(line)) {
      inPackages = false;
      continue;
    }
    if (!inPackages) continue;
    const match = line.match(/^  ['"]?\/?((?:@[^/'"]+\/)?[^@/'"]+)[@/]([0-9][^:'"( ]*)/);
    if (match) {
      rows.push({ name: match[1], version: match[2], licence: null, scope: "resolved" });
    }
  }
  return rows;
}

function readYarnResolved(lockText) {
  if (typeof lockText !== "string") return [];
  const lines = lockText.split(/\r?\n/);
  const rows = [];
  let currentName = null;

  for (const line of lines) {
    if (!line.startsWith(" ") && !line.startsWith("#") && line.endsWith(":")) {
      const firstSpec = line.split(",")[0].trim().replace(/^['"]|['"]:$/g, "").replace(/:$/, "");
      const atIdx = firstSpec.lastIndexOf("@");
      currentName = atIdx > 0 ? firstSpec.slice(0, atIdx) : null;
      continue;
    }
    if (currentName) {
      const verMatch = line.match(/^\s{2,4}version(?::\s*|\s+)["']?([^"'\s]+)["']?/);
      if (verMatch) {
        rows.push({ name: currentName, version: verMatch[1], licence: null, scope: "resolved" });
        currentName = null;
      }
    }
  }
  return rows;
}

const WILDCARD = /^(?:\*|latest|next|workspace:\*)$/i;

/**
 * @param {{files: Record<string,string>, paths: string[]}} tree
 * @returns inventory object, always defined and always honest about limits
 */
export function buildInventory(tree) {
  const files = (tree && tree.files) || {};
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];

  const manifestPath = findManifest(files, paths);
  const manifestText = manifestPath ? files[manifestPath] : null;
  const manifest = manifestPath?.endsWith("package.json") && manifestText ? safeJSON(manifestText) : null;

  const scopes = {
    prod: [],
    dev: [],
    peer: [],
    optional: [],
  };

  if (manifest) {
    const add = (field, bucket) => {
      const deps = manifest[field];
      if (!deps || typeof deps !== "object") return;
      for (const [name, range] of Object.entries(deps)) {
        bucket.push({ name, range: typeof range === "string" ? range : String(range) });
      }
    };
    add("dependencies", scopes.prod);
    add("devDependencies", scopes.dev);
    add("peerDependencies", scopes.peer);
    add("optionalDependencies", scopes.optional);
  }

  const manifestDir = manifestPath && manifestPath.includes("/")
    ? manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1)
    : "";
  const isFixturePath = (p) => /(?:^|\/)(?:node_modules|test|tests|__tests__|fixtures)\//i.test(p);
  const manifestInFixture = manifestPath ? isFixturePath(manifestPath) : false;

  const findMatchingLockfile = (candidatePaths) => {
    for (const [name] of LOCKFILE_MANAGERS) {
      const found = candidatePaths.find((p) => p === name || p.endsWith(`/${name}`));
      if (found) return found;
    }
    return null;
  };

  const sameDirCandidates = paths.filter((p) => {
    if (!manifestDir) return !p.includes("/");
    return p.startsWith(manifestDir) && !p.slice(manifestDir.length).includes("/");
  });
  const nonFixtureCandidates = manifestInFixture ? paths : paths.filter((p) => !isFixturePath(p));
  const lockPath = findMatchingLockfile(sameDirCandidates) || findMatchingLockfile(nonFixtureCandidates) || null;
  const managerEntry = lockPath
    ? LOCKFILE_MANAGERS.find(([name]) => lockPath === name || lockPath.endsWith(`/${name}`))
    : null;
  const manager = managerEntry ? managerEntry[1] : "none";

  let resolvedRows = null;
  let lockParsed = false;
  if (lockPath && typeof files[lockPath] === "string") {
    if (manager === "npm") {
      resolvedRows = readResolved(files[lockPath]);
    } else if (manager === "pnpm") {
      resolvedRows = readPnpmResolved(files[lockPath]);
    } else if (manager === "yarn") {
      resolvedRows = readYarnResolved(files[lockPath]);
    }
    lockParsed = Array.isArray(resolvedRows) && resolvedRows.length > 0;
  }

  const declaredNames = new Map();
  for (const bucket of ["prod", "dev", "peer", "optional"]) {
    for (const dep of scopes[bucket]) {
      if (!declaredNames.has(dep.name)) declaredNames.set(dep.name, { ...dep, scope: bucket });
    }
  }

  const byName = new Map();
  if (lockParsed) {
    for (const row of resolvedRows) {
      const existing = byName.get(row.name);
      // Prefer the production entry when a package appears in both trees.
      if (!existing || (existing.scope !== "prod" && row.scope === "prod")) byName.set(row.name, row);
    }
  }

  const licenceCounts = new Map();
  const flags = [];
  let unknown = 0;

  const record = (licence) => {
    const key = licence || "not declared";
    licenceCounts.set(key, (licenceCounts.get(key) || 0) + 1);
  };

  if (lockParsed && byName.size) {
    for (const row of byName.values()) {
      record(row.licence);
      if (!row.licence) unknown++;
      const kind = licenceKind(row.licence);
      if (kind === LICENCE_KINDS.STRONG_COPYLEFT && row.scope === "prod") {
        flags.push({
          severity: "high",
          name: row.name,
          version: row.version,
          licence: row.licence,
          reason:
            "Strong copyleft licence in a production dependency. If this code is distributed or served to customers, the licence may require you to release your own source. Get legal advice before shipping.",
        });
      } else if (kind === LICENCE_KINDS.WEAK_COPYLEFT && row.scope === "prod") {
        flags.push({
          severity: "low",
          name: row.name,
          version: row.version,
          licence: row.licence,
          reason:
            "Weak copyleft licence. Usually acceptable when the library is used unmodified, but changes to the library itself carry obligations.",
        });
      }
    }
  } else {
    // Manifest only: ranges, not resolved versions. Licence data is genuinely
    // absent here, so it is reported as unknown rather than guessed.
    for (const dep of declaredNames.values()) {
      record(null);
      unknown++;
    }
  }

  for (const dep of declaredNames.values()) {
    if (WILDCARD.test(dep.range)) {
      flags.push({
        severity: "medium",
        name: dep.name,
        version: dep.range,
        licence: null,
        reason: `Declared as "${dep.range}". Any release, including a broken or compromised one, satisfies this range on the next install.`,
      });
    }
  }

  const rootLicence = normaliseLicence(manifest && (manifest.license ?? manifest.licences));
  if (manifest && !rootLicence) {
    flags.push({
      severity: "medium",
      name: "(package.json)",
      version: null,
      licence: null,
      reason:
        "The project's own licence is not declared. A repository without a licence is all-rights-reserved by default, which blocks some customers from using it at all.",
    });
  }

  const licenceRows = [...licenceCounts.entries()]
    .map(([licence, count]) => ({
      licence,
      count,
      kind: licence === "not declared" ? LICENCE_KINDS.UNKNOWN : licenceKind(licence),
    }))
    .sort((a, b) => b.count - a.count || (a.licence < b.licence ? -1 : 1));

  const prodCount = scopes.prod.length;
  const devCount = scopes.dev.length;

  return {
    manager,
    manifestPath,
    manifestParsed: Boolean(manifest),
    lockfilePath: lockPath || null,
    declared: {
      prod: prodCount,
      dev: devCount,
      peer: scopes.peer.length,
      optional: scopes.optional.length,
      total: declaredNames.size,
    },
    resolved: {
      parsed: lockParsed,
      count: lockParsed ? byName.size : 0,
    },
    licences: licenceRows,
    unknownCount: unknown,
    rootLicence,
    flags: flags.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || (a.name < b.name ? -1 : 1)),
    limits: manifestPath === "pyproject.toml"
      ? "Python project metadata is present. This inventory does not enumerate Python package licences. See the dependency advisory evidence for checked versions and development scope."
      : lockParsed
      ? manager === "npm"
        ? "Versions and licences come from the lockfile as committed. Transitive packages are counted once each, and a package with no licence field in the lockfile is reported as not declared."
        : `Resolved package versions come from ${lockPath}. ${manager} lockfiles do not embed SPDX licence metadata, so package licences are reported as not declared.`
      : manager === "none"
      ? "No lockfile was present, so only declared ranges could be read. Installed versions and licences are unknown for this project."
      : `A ${manager} lockfile is present, but no resolved packages could be read from it (this report only parses npm lockfiles with full licence metadata, or populated pnpm/yarn lockfiles).`,
  };
}

function severityRank(severity) {
  return severity === "high" ? 3 : severity === "medium" ? 2 : 1;
}
