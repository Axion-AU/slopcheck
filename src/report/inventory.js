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
];

function findManifest(files, paths) {
  if (typeof files["package.json"] === "string") return "package.json";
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
  const manifest = manifestText ? safeJSON(manifestText) : null;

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

  const lockPath = paths.find((path) => LOCKFILE_MANAGERS.some(([name]) => path === name || path.endsWith(`/${name}`)));
  const managerEntry = lockPath
    ? LOCKFILE_MANAGERS.find(([name]) => lockPath === name || lockPath.endsWith(`/${name}`))
    : null;
  const manager = managerEntry ? managerEntry[1] : "none";

  let resolvedRows = null;
  let lockParsed = false;
  if (lockPath && manager === "npm" && typeof files[lockPath] === "string") {
    resolvedRows = readResolved(files[lockPath]);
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
    limits: lockParsed
      ? "Versions and licences come from the lockfile as committed. Transitive packages are counted once each, and a package with no licence field in the lockfile is reported as not declared."
      : manager === "none"
      ? "No lockfile was present, so only declared ranges could be read. Installed versions and licences are unknown for this project."
      : `A ${manager} lockfile is present but this report only parses npm lockfiles, so versions and licences are limited to what package.json declares.`,
  };
}

function severityRank(severity) {
  return severity === "high" ? 3 : severity === "medium" ? 2 : 1;
}
