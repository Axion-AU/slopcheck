import { fileURLToPath } from "node:url";
/* OSV-Scanner (Apache-2.0 engine; CC-BY-4.0 / CC0 OSV advisory data) adapter.
 *
 * Isolates only dependency manifests and lockfiles from non-fixture/non-test paths
 * into a disposable lock-only directory before querying OSV vulnerability feeds.
 */

import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

const LOCKFILE_BASENAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "requirements.txt",
  "poetry.lock",
  "uv.lock",
  "go.mod",
  "go.sum",
  "cargo.lock",
]);

function mapSeverity(vuln) {
  const maxStr = vuln && vuln.max_severity ? Number.parseFloat(String(vuln.max_severity)) : NaN;
  if (Number.isFinite(maxStr)) {
    if (maxStr >= 7.0) return "high";
    if (maxStr >= 4.0) return "medium";
    return "low";
  }
  return "medium";
}

/** Use the uv lock graph to distinguish development tools from shipped packages. */
export async function readUvTooling(lockPath) {
  const script = fileURLToPath(new URL("./uv-dependency-scopes.py", import.meta.url));
  const result = await runProcess("python3", ["-I", "-S", script, lockPath], { timeoutMs: 4000 });
  return new Set(result.ok ? JSON.parse(result.stdout) : []);
}

function normNpmName(name) {
  return String(name || "").toLowerCase();
}

/**
 * Determine whether npm/pnpm packages are reachable only through development
 * dependencies using the root package.json + package-lock.json / pnpm-lock.yaml.
 */
export async function readJsDevTooling({ workDir, lockRel }) {
  const devOnly = new Set();
  const base = lockRel.split("/").pop()?.toLowerCase();
  const lockDir = dirname(lockRel);
  const pkgPath = join(workDir, lockDir === "." ? "package.json" : join(lockDir, "package.json"));
  const lockPath = join(workDir, lockRel);

  let prodDeclared = new Set();
  let devDeclared = new Set();
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    prodDeclared = new Set(Object.keys(pkg.dependencies || {}).map(normNpmName));
    devDeclared = new Set(Object.keys(pkg.devDependencies || {}).map(normNpmName));
  } catch {
    // ignore missing or unparseable package.json
  }

  if (base === "package-lock.json" || base === "npm-shrinkwrap.json") {
    try {
      const lock = JSON.parse(await readFile(lockPath, "utf8"));
      if (lock && lock.packages && typeof lock.packages === "object") {
        const pkgFlags = new Map();
        for (const [key, entry] of Object.entries(lock.packages)) {
          if (!key || !key.includes("node_modules/")) continue;
          const idx = key.lastIndexOf("node_modules/");
          const name = normNpmName(key.slice(idx + "node_modules/".length));
          if (!name) continue;
          const isDev = Boolean(entry && entry.dev === true && !entry.devOptional === false ? entry.dev : entry?.dev);
          const prev = pkgFlags.get(name) || { hasProd: false, hasDev: false };
          if (entry && entry.dev === true) prev.hasDev = true;
          else prev.hasProd = true;
          pkgFlags.set(name, prev);
        }
        for (const [name, flags] of pkgFlags) {
          if (flags.hasDev && !flags.hasProd && !prodDeclared.has(name)) {
            devOnly.add(name);
          }
        }
      }
    } catch {
      // ignore unparseable lockfile
    }
  } else if (base === "pnpm-lock.yaml") {
    try {
      const text = await readFile(lockPath, "utf8");
      const devPackageKeys = new Set();
      const prodPackageKeys = new Set();
      let inSnapshots = false;
      let currentBlock = null;
      for (const line of text.split(/\r?\n/)) {
        if (/^packages:\s*$/.test(line) || /^snapshots:\s*$/.test(line)) {
          inSnapshots = true;
          currentBlock = null;
          continue;
        }
        if (/^[a-zA-Z0-9_-]+:\s*$/.test(line) && !/^\s/.test(line)) {
          inSnapshots = false;
          currentBlock = null;
          continue;
        }
        if (inSnapshots) {
          const pkgHeader = line.match(/^  ['"]?((?:@[^/'"]+\/)?[^@'"\s:]+)(?:@[^'"\s:]+)?['"]?:\s*$/);
          if (pkgHeader) {
            currentBlock = normNpmName(pkgHeader[1]);
            continue;
          }
          if (currentBlock && /^\s+dev:\s*true\b/.test(line)) {
            devPackageKeys.add(currentBlock);
          } else if (currentBlock && /^\s+dev:\s*false\b/.test(line)) {
            prodPackageKeys.add(currentBlock);
          }
        }
      }
      for (const name of devPackageKeys) {
        if (!prodPackageKeys.has(name) && !prodDeclared.has(name)) {
          devOnly.add(name);
        }
      }
    } catch {
      // ignore unparseable lockfile
    }
  }

  for (const name of devDeclared) {
    if (!prodDeclared.has(name) && prodDeclared.size > 0) {
      // Only add direct devDependency if not already seen as prod in lockfile
      devOnly.add(name);
    }
  }
  return devOnly;
}

export async function runOsvScanner({ workDir, profile, paths, commitSha = "default-branch" }) {
  if (!profile.applicableChecks.osv.applicable) {
    return {
      scannerRun: {
        tool: "osv-scanner",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: profile.applicableChecks.osv.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("osv-scanner");
  const versionRaw = await probeVersion(bin, ["--version"]);
  if (!versionRaw) {
    return {
      scannerRun: {
        tool: "osv-scanner",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "osv-scanner binary not installed on host",
      },
      evidence: [],
    };
  }
  const version = versionRaw.replace(/^osv-scanner version:\s*/i, "").trim();

  const lockPaths = (paths || [])
    .map(normalizeRepoPath)
    .filter((p) => {
      const role = profile.fileRoles[p];
      if (role === "generated-build" || role === "fixture" || role === "test") return false;
      const base = (p.split("/").pop() || "").toLowerCase();
      return LOCKFILE_BASENAMES.has(base);
    });

  if (lockPaths.length === 0) {
    return {
      scannerRun: {
        tool: "osv-scanner",
        version,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No production lockfiles present",
      },
      evidence: [],
    };
  }

  const lockDir = await mkdtemp(join(tmpdir(), "slopcheck-osv-"));
  try {
    for (const rel of lockPaths) {
      const src = join(workDir, rel);
      const dst = join(lockDir, rel);
      await mkdir(dirname(dst), { recursive: true });
      await copyFile(src, dst).catch(() => {});
    }

    const res = await runProcess(bin, ["scan", "--format", "json", "-r", lockDir], {
      timeoutMs: 60000,
      allowedExitCodes: [0, 1, 128],
    });

    if (res.exitCode === 128 && /no package sources found/i.test(`${res.stderr}\n${res.stdout}`)) {
      return {
        scannerRun: {
          tool: "osv-scanner",
          version,
          status: SCANNER_STATUS.PARTIAL,
          reason: "The advisory scanner found no supported package versions.",
          durationMs: res.durationMs,
          findingsCount: 0,
          attribution: "Vulnerability data via OSV.dev (CC-BY-4.0 / CC0)",
        },
        evidence: [],
      };
    }

    if (!res.ok || res.exitCode === 128) {
      return {
        scannerRun: {
          tool: "osv-scanner",
          version,
          status: SCANNER_STATUS.FAILED,
          durationMs: res.durationMs,
          findingsCount: 0,
          error: res.errorMessage || res.stderr.slice(0, 200),
        },
        evidence: [],
      };
    }

    let parsed = null;
    try {
      parsed = JSON.parse(res.stdout);
    } catch {
      parsed = null;
    }

    if (!parsed || !Array.isArray(parsed.results)) {
      return {
        scannerRun: {
          tool: "osv-scanner",
          version,
          status: SCANNER_STATUS.PARTIAL,
          reason: "The advisory scanner did not return a readable package result.",
          durationMs: res.durationMs,
          findingsCount: 0,
          attribution: "Vulnerability data via OSV.dev (CC-BY-4.0 / CC0)",
        },
        evidence: [],
      };
    }

    const evidence = [];
    const uvScopes = new Map();
    const jsDevScopes = new Map();
    for (const sourceResult of parsed.results) {
      const relSource = normalizeRepoPath(
        String(sourceResult && sourceResult.source && sourceResult.source.path || "").replace(lockDir, "")
      );
      const sourceBase = relSource.split("/").at(-1)?.toLowerCase();
      if (sourceBase === "uv.lock" && lockPaths.includes(relSource) && !uvScopes.has(relSource)) {
        uvScopes.set(relSource, await readUvTooling(join(lockDir, relSource)));
      }
      if (
        (sourceBase === "package-lock.json" || sourceBase === "npm-shrinkwrap.json" || sourceBase === "pnpm-lock.yaml") &&
        lockPaths.includes(relSource) &&
        !jsDevScopes.has(relSource)
      ) {
        jsDevScopes.set(relSource, await readJsDevTooling({ workDir, lockRel: relSource }));
      }
      for (const pkgEntry of sourceResult.packages || []) {
        const pkgInfo = pkgEntry.package || {};
        const packageName = String(pkgInfo.name || "").toLowerCase().replace(/[-_.]+/g, "-");
        const rawPkgLower = normNpmName(pkgInfo.name || "");
        const uvTooling = uvScopes.get(relSource)?.has(packageName) || false;
        const jsTooling = jsDevScopes.get(relSource)?.has(rawPkgLower) || false;
        const tooling = uvTooling || jsTooling;
        const groups = Array.isArray(pkgEntry.groups) ? pkgEntry.groups : [];
        const vulns = Array.isArray(pkgEntry.vulnerabilities) ? pkgEntry.vulnerabilities : [];
        const byId = new Map(vulns.map((v) => [v.id, v]));

        for (const group of groups) {
          const primaryId = (group.ids && group.ids[0]) || "OSV-UNKNOWN";
          const aliases = Array.isArray(group.aliases) ? group.aliases : [primaryId];
          const vulnObj = byId.get(primaryId) || vulns[0] || {};
          const fixedVersions = [];
          for (const aff of vulnObj.affected || []) {
            for (const r of aff.ranges || []) {
              for (const evt of r.events || []) {
                if (evt.fixed) fixedVersions.push(evt.fixed);
              }
            }
          }

          const sev = mapSeverity(group);
          evidence.push(
            makeEvidenceItem({
              tool: { name: "osv-scanner", version },
              ruleId: primaryId,
              dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
              commitSha,
              path: relSource,
              startLine: null,
              fileRole: "production",
              classification: tooling ? CLASSIFICATIONS.OBSERVATION : CLASSIFICATIONS.CONFIRMED_DEFECT,
              severity: sev,
              confidence: "high",
              title: `${tooling ? "Development tool advisory" : "Vulnerable dependency"} ${pkgInfo.name}@${pkgInfo.version} (${primaryId})`,
              ...(tooling
                ? {
                    triage: {
                      reason: uvTooling
                        ? "The uv lock graph reaches this package only through development groups."
                        : "The lockfile marks this package as development-only (not shipped in runtime dependencies).",
                    },
                  }
                : {}),
              summary: `${vulnObj.summary || aliases.join(", ")}. ${
                fixedVersions.length ? `Fixed in version ${[...new Set(fixedVersions)].slice(0, 3).join(", ")}.` : "Check upstream advisory for mitigation."
              }`,
              evidence: {
                advisory: {
                  id: primaryId,
                  aliases,
                  packageName: pkgInfo.name,
                  installedVersion: pkgInfo.version,
                  ecosystem: pkgInfo.ecosystem,
                  scope: tooling ? "development-only" : "locked-version",
                  fixedVersions: [...new Set(fixedVersions)].slice(0, 4),
                  maxSeverity: group.max_severity || null,
                },
                detail: vulnObj.details ? vulnObj.details.slice(0, 260) : aliases.join(", "),
              },
            })
          );
        }
      }
    }

    return {
      scannerRun: {
        tool: "osv-scanner",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
        attribution: "Vulnerability data sourced from OSV.dev / GitHub Advisory Database (CC-BY-4.0 / CC0)",
      },
      evidence,
    };
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}
