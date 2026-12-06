/* Generalisable pure-JS deep pattern scanner (zero native binary requirement).
 *
 * Covers control-flow, subprocess dataflow, credential fallback, manifest path
 * validation, resource lifecycle, async/cache ordering, CLI error propagation,
 * listener/registry safety, and build/test/licence consistency across repositories.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";

const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|mjs|cjs)$/i;

function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split("\n").length;
}

function isProductionRole(role) {
  return role === "production" || role === "framework-entrypoint";
}

function pushItem(items, commitSha, role, spec) {
  items.push(
    makeEvidenceItem({
      tool: { name: "deep-patterns", version: "4.1.0" },
      commitSha,
      fileRole: role,
      ...spec,
    })
  );
}

/**
 * Inspect repository files for generalisable deep engineering defects.
 */
export function runDeepPatternsScanner({ tree, profile, commitSha = "default-branch" }) {
  const start = Date.now();
  const files = (tree && tree.files) || {};
  const fileRoles = (profile && profile.fileRoles) || {};
  const items = [];
  const seen = new Set();

  const record = (dedupeKey, role, spec) => {
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    pushItem(items, commitSha, role, spec);
  };

  // Package & README checks (licence consistency, placeholder test script, mutating build)
  const pkgText = files["package.json"];
  if (pkgText && typeof pkgText === "string") {
    let pkg = null;
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      pkg = null;
    }
    if (pkg) {
      const scripts = pkg.scripts || {};
      if (typeof scripts.test === "string" && /no test specified/i.test(scripts.test) && /exit\s+1/i.test(scripts.test)) {
        record("placeholder-test-script:package.json", "config", {
          ruleId: "placeholder-test-script",
          dimension: DIMENSIONS.TESTING_CI,
          path: "package.json",
          startLine: 1,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "medium",
          confidence: "high",
          title: "package.json test script is an unimplemented placeholder that always fails",
          summary: 'scripts.test in package.json is set to the default npm placeholder (`echo "Error: no test specified" && exit 1`), leaving automated verification non-functional.',
          evidence: {
            consequence: "Automated CI or contributor runs of `npm test` immediately fail without exercising any behaviour.",
            recommendedAction: "Replace the placeholder `test` script with an automated test runner covering core workflows.",
          },
        });
      }

      if (typeof scripts.build === "string" && (/\beslint\b[^&\n]*--fix\b/.test(scripts.build) || /\bprettier\b[^&\n]*--write\b/.test(scripts.build) || /\bnpm\s+run\s+lint\b/.test(scripts.build) && typeof scripts.lint === "string" && /--fix/.test(scripts.lint))) {
        record("mutating-build-script:package.json", "config", {
          ruleId: "mutating-build-script",
          dimension: DIMENSIONS.TESTING_CI,
          path: "package.json",
          startLine: 1,
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "high",
          title: "Build script invokes mutating auto-fix linting before compiling",
          summary: "`scripts.build` invokes auto-modifying `--fix`/`--write` formatting rules, which can mutate tracked source files unexpectedly during CI or local builds.",
          evidence: {
            consequence: "Running a build leaves uncommitted file edits in clean working trees or masks lint failures in CI.",
            recommendedAction: "Use read-only `--check` / non-mutating lint in `scripts.build` and keep `--fix` in an explicit developer script.",
          },
        });
      }

      const declaredPkgLicence = typeof pkg.license === "string" ? pkg.license.trim() : null;
      const readme = files["README.md"] || files["readme.md"] || "";
      const licenseDoc = files["LICENSE"] || files["LICENCE"] || "";
      if (declaredPkgLicence) {
        const readmeLicMatch = readme.match(/##?\s*Licen[cs]e\s+([^\n#]{2,60})/i);
        const docText = `${readmeLicMatch ? readmeLicMatch[1] : ""} ${licenseDoc.slice(0, 400)}`;
        const mentionsMit = /\bMIT\b/.test(docText);
        const mentionsIsc = /\bISC\b/.test(docText);
        const mentionsApache = /\bApache(?:\s+License)?\s*2\.0\b/i.test(docText);
        const mentionsGpl = /\b(?:AGPL|GPL)-?3\.0\b/i.test(docText);
        const mismatch =
          (/MIT/i.test(declaredPkgLicence) && (mentionsIsc || mentionsGpl || mentionsApache) && !mentionsMit) ||
          (/ISC/i.test(declaredPkgLicence) && (mentionsMit || mentionsGpl) && !mentionsIsc) ||
          (/Apache/i.test(declaredPkgLicence) && (mentionsMit || mentionsIsc) && !mentionsApache);
        if (mismatch) {
          record("licence-declaration-mismatch:package.json", "config", {
            ruleId: "licence-declaration-mismatch",
            dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
            path: "package.json",
            startLine: 1,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "low",
            confidence: "high",
            title: `Licence declaration mismatch between package.json (${declaredPkgLicence}) and documentation`,
            summary: `package.json declares \`${declaredPkgLicence}\`, which conflicts with the licence text documented in README.md or LICENSE.`,
            evidence: {
              consequence: "Downstream consumers and compliance tooling receive conflicting legal permissions.",
              recommendedAction: "Align `package.json` `license` with README.md and include a matching canonical LICENSE file.",
            },
          });
        }
      }
    }
  }

  for (const [path, text] of Object.entries(files)) {
    if (!SOURCE_EXT_RE.test(path) || typeof text !== "string" || text.length === 0) continue;
    const role = fileRoles[path] || "production";
    if (!isProductionRole(role)) continue;

    // 1. Unsafe shell command construction (execSync / exec with template interpolation or string concat)
    for (const m of text.matchAll(/\b(?:execSync|exec)\s*\(\s*(?:`([^`]*\$\{[^}]+\}[^`]*)`|(['"][^'"]*['"]\s*\+\s*[A-Za-z_]))/g)) {
      const ln = lineOf(text, m.index);
      record(`shell-command-injection:${path}`, role, {
        ruleId: "shell-command-injection",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "high",
        confidence: "high",
        title: "Shell command constructed by string interpolation passed to exec/execSync",
        summary: `Constructing shell commands with interpolated variables at ${path}:${ln} allows command injection if arguments contain shell metacharacters, spaces, or untrusted URLs/branches.`,
        evidence: {
          snippet: m[0].slice(0, 180),
          consequence: "Remote or operator-supplied URLs, branch names, or module names can execute arbitrary shell commands on the host.",
          recommendedAction: "Replace `execSync`/`exec` shell strings with `execFile`/`execFileSync` or `spawn` passing static binary names and an explicit `argv` array with `shell: false`.",
        },
      });
    }

    // 2. Hardcoded fallback credentials on env reads (`process.env.API_KEY || 'fallback'`)
    for (const m of text.matchAll(/\b(?:process\.env|import\.meta\.env)\.(?:[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|SIGNING_KEY)[A-Z0-9_]*)\s*(?:\|\||\?\?)\s*(['"])([^'"\n]{6,})\1/g)) {
      const literal = m[2];
      if (/^(?:test|mock|example)/i.test(literal)) continue;
      const ln = lineOf(text, m.index);
      record(`hardcoded-fallback-credential:${path}:${ln}`, role, {
        ruleId: "hardcoded-fallback-credential",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "high",
        confidence: "high",
        title: "Predictable hardcoded fallback credential on environment variable read",
        summary: `At ${path}:${ln}, an authentication/API secret falls back to a known literal string (\`|| '${literal.slice(0, 12)}...'\`) whenever configuration is missing.`,
        evidence: {
          snippet: m[0].slice(0, 160),
          consequence: "If the environment variable is unset in production, the service silently accepts requests signed or authenticated with a publicly readable fallback string.",
          recommendedAction: "Fail fast at startup or reject requests cleanly when required secrets are missing instead of substituting a default literal.",
        },
      });
    }

    // 3. Unvalidated manifest module path (`path.join(..., item.path)` / `cpSync` without traversal guard)
    if (/(?:info|plugin|manifest|module)\.json|JSON\.parse/i.test(text)) {
      for (const m of text.matchAll(/\bpath\.(?:join|resolve)\s*\([^)\n]*\b(?:item|module|mod|entry|manifest|plugin)\.(?:path|dir|src|entry)\b[^)\n]*\)/g)) {
        const surrounding = text.slice(Math.max(0, m.index - 200), Math.min(text.length, m.index + 500));
        const hasTraversalCheck = /startsWith\s*\(|relative\s*\(|\.\./.test(surrounding);
        if (!hasTraversalCheck) {
          const ln = lineOf(text, m.index);
          record(`unvalidated-manifest-path:${path}`, role, {
            ruleId: "unvalidated-manifest-path",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Remotely or externally supplied manifest path joined without containment check",
            summary: `${path}:${ln} joins \`${m[0].slice(0, 70)}\` from a parsed manifest without verifying the resolved path remains inside the source or destination root.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "A malicious manifest entry using `..` or absolute segments can copy files out of unintended host directories or overwrite sibling destinations.",
              recommendedAction: "Resolve both root and target paths and assert `path.relative(root, target)` does not traverse outside (`!rel.startsWith('..') && !path.isAbsolute(rel)`), rejecting symlinks.",
            },
          });
        }
      }
    }

    // 4. Synchronous subprocess execution inside async functions
    for (const m of text.matchAll(/\basync\s+(?:function\s+)?[A-Za-z0-9_]*\s*\([^)]*\)[^{]*\{[\s\S]{0,1800}?\b(execSync|spawnSync)\s*\(/g)) {
      const ln = lineOf(text, m.index + m[0].lastIndexOf(m[1]));
      record(`sync-subprocess-in-async:${path}`, role, {
        ruleId: "sync-subprocess-in-async",
        dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        confidence: "high",
        title: `Synchronous \`${m[1]}\` called inside an async service operation`,
        summary: `${path}:${ln} blocks the Node.js event loop using \`${m[1]}\` inside an asynchronous method.`,
        evidence: {
          consequence: "While git or shell subprocesses run, heartbeats, HTTP endpoints, timers, and concurrent bot interactions stall.",
          recommendedAction: "Switch to asynchronous `execFile` / `spawn` wrapped in a Promise with bounded timeout.",
        },
      });
    }

    // 5. Shared fixed temp directory wiped in async workflow without lock/mkdtemp
    const fixedTempMatch = text.match(/(?:this\.|private\s+|readonly\s+|public\s+|protected\s+|const\s+|let\s+|var\s+)(\w*[tT]emp\w*)\s*=\s*path\.join\s*\([\s\S]{0,120}?['"`](?:temp|tmp)[^'"`]*['"`]\s*\)/);
    if (fixedTempMatch) {
      const varName = fixedTempMatch[1];
      const rmFixedRe = new RegExp(`\\b(?:rimraf|rmSync|fs\\.rm|fsp\\.rm)\\s*\\(\\s*(?:this\\.)?${varName}\\b`);
      if (rmFixedRe.test(text)) {
        const ln = lineOf(text, fixedTempMatch.index);
        record(`shared-temp-dir-race:${path}`, role, {
          ruleId: "shared-temp-dir-race",
          dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          confidence: "high",
          title: "Shared fixed temporary directory modified without concurrency isolation",
          summary: `${path}:${ln} assigns a single shared directory (\`${fixedTempMatch[0].slice(0, 70)}\`) deleted via \`rimraf\`/\`rmSync\` rather than per-operation \`mkdtemp\` directories.`,
          evidence: {
            consequence: "Concurrent installs, heartbeats, or web requests wipe or corrupt each other's temporary clones mid-operation.",
            recommendedAction: "Allocate an isolated per-operation directory via `fsp.mkdtemp` and clean up inside a `try/finally` block.",
          },
        });
      }
    }

    // 6. Non-transactional replacement (`rimraf(dest)` / `rmSync(dest)` followed by `cpSync` / `writeFileSync`)
    for (const m of text.matchAll(/\b(?:rimraf|rmSync|fsp\.rm)\s*\(\s*([A-Za-z0-9_.]+)\b[\s\S]{1,400}?\b(?:cpSync|fsp\.cp|mkdirSync)\s*\([^,\n]+,\s*\1\b/g)) {
      const ln = lineOf(text, m.index);
      record(`non-transactional-module-replace:${path}`, role, {
        ruleId: "non-transactional-module-replace",
        dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        confidence: "medium",
        title: "Non-transactional directory replacement deletes live files before replacement succeeds",
        summary: `${path}:${ln} removes \`${m[1]}\` before copying the replacement files into place.`,
        evidence: {
          consequence: "If copying or verification fails mid-update, the previously working module/directory is permanently lost.",
          recommendedAction: "Stage updates into a sibling temporary directory first, validate integrity, and swap atomically with backup rollback on failure.",
        },
      });
    }

    // 7. CLI promises calling `.then(() => process.exit(0))` without inspecting return boolean/status
    for (const m of text.matchAll(/\.\s*then\s*\(\s*\(\s*\)\s*=>\s*process\.exit\s*\(\s*0\s*\)\s*\)/g)) {
      const ln = lineOf(text, m.index);
      record(`cli-unconditional-zero-exit:${path}:${ln}`, role, {
        ruleId: "cli-unconditional-zero-exit",
        dimension: DIMENSIONS.TYPE_CORRECTNESS,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "medium",
        confidence: "high",
        title: "CLI entrypoint exits with status 0 regardless of operation boolean result",
        summary: `${path}:${ln} discards the resolved result (\`.then(() => process.exit(0))\`), so failed installs or operations still exit cleanly as success.`,
        evidence: {
          snippet: m[0],
          consequence: "Automation, CI scripts, and operators treat failed CLI invocations as successful (`exit 0`).",
          recommendedAction: "Check the returned success boolean or throw on failure: `.then((ok) => process.exit(ok ? 0 : 1))`.",
        },
      });
    }

    // 8. Cache persisted before remote registration/sync succeeds (`saveCache()` prior to `await rest.put` / `fetch`)
    for (const m of text.matchAll(/\b(saveCache|writeCache|persistCache)\s*\(\s*\)[\s\S]{1,1200}?\bawait\s+(?:rest\.(?:put|post)|fetch)\s*\(/g)) {
      const ln = lineOf(text, m.index);
      record(`cache-persisted-before-remote-sync:${path}`, role, {
        ruleId: "cache-persisted-before-remote-sync",
        dimension: DIMENSIONS.TYPE_CORRECTNESS,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        confidence: "high",
        title: "Local command/sync cache saved before external API registration succeeds",
        summary: `${path}:${ln} persists local state via \`${m[1]}()\` before awaiting remote API registration.`,
        evidence: {
          consequence: "If remote registration fails or the client is not ready yet, later restarts skip re-registration because the local cache claims everything is already up to date.",
          recommendedAction: "Persist the local cache hash only after remote registration succeeds (or separate file-parse cache from remote-sync state).",
        },
      });
    }

    // 9. Silent map/collection `.set(name, ...)` collisions in loaders without `.has(...)` guard
    for (const m of text.matchAll(/\b(?:newCommands|commands|handlers|subCommands)\.set\s*\(\s*([^,\n]+),/g)) {
      const collMatch = m[0].match(/^([A-Za-z0-9_]+)\.set/)[1];
      const windowSlice = text.slice(Math.max(0, m.index - 220), m.index);
      if (!new RegExp(`\\b${collMatch}\\.has\\s*\\(`).test(windowSlice)) {
        const ln = lineOf(text, m.index);
        record(`silent-registry-collision:${path}:${collMatch}`, role, {
          ruleId: "silent-registry-collision",
          dimension: DIMENSIONS.TYPE_CORRECTNESS,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          confidence: "medium",
          title: `Registry collection \`${collMatch}.set(...)\` overwrites duplicate keys silently`,
          summary: `${path}:${ln} registers items into \`${collMatch}\` without checking \`.has(...)\` for duplicate names.`,
          evidence: {
            consequence: "Two modules defining the same command or handler name silently overwrite each other depending on filesystem scan order.",
            recommendedAction: "Check `if (collection.has(key))` before `.set(...)` and log a warning or reject duplicate registrations deterministically.",
          },
        });
      }
    }

    // 10. Event listener attached inside reloadable handler (`rest.on` / `client.on` without `once`/cleanup inside async reload fn)
    for (const m of text.matchAll(/\basync\s+function\s+\w*(?:load|reload)\w*[\s\S]{1,1500}?\b(?:rest|client|emitter)\.on\s*\(/gi)) {
      const ln = lineOf(text, m.index + m[0].length - 10);
      record(`listener-accumulation-on-reload:${path}`, role, {
        ruleId: "listener-accumulation-on-reload",
        dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "low",
        confidence: "medium",
        title: "Event listener attached inside reloadable loader without cleanup or deduplication",
        summary: `${path}:${ln} attaches \`.on(...)\` inside a reloadable function without removing prior listeners or constructing a dedicated instance guard.`,
        evidence: {
          consequence: "Repeated hot-reloads or runtime module reloads can accumulate duplicate listeners and double-fire handlers.",
          recommendedAction: "Register long-lived listeners once at client startup or detach prior listeners cleanly on reload.",
        },
      });
    }
  }

  return {
    scannerRun: {
      tool: "deep-patterns",
      version: "4.1.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - start,
      findingsCount: items.length,
    },
    evidence: items,
  };
}
