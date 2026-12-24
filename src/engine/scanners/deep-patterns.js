/* Generalisable pure-JS deep pattern scanner (zero native binary requirement).
 *
 * Covers control-flow, subprocess dataflow, credential fallback, manifest path
 * validation, resource lifecycle, async/cache ordering, CLI error propagation,
 * listener/registry safety, and build/test/licence consistency across repositories.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";
import { classifyShellCommandText, extractFirstArgument, findEnclosingFunctionRange, shellInterpolationFindingReason } from "./shell-interpolation.js";

const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|mjs|cjs)$/i;

function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split("\n").length;
}

function maskJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/^\s*\/\/.*$/gm, (m) => m.replace(/[^\n]/g, " "));
}

function isProductionRole(role) {
  return role === "production" || role === "framework-entrypoint";
}

function shellCommandSpec({ path, ln, verdict, snippet, spawnShell = false }) {
  if (verdict.safe) {
    return {
      ruleId: "shell-command-injection",
      dimension: DIMENSIONS.SECRETS_SECURITY,
      path,
      startLine: ln,
      classification: CLASSIFICATIONS.INFERRED_RISK,
      severity: "low",
      confidence: "medium",
      title: spawnShell
        ? "Subprocess `shell: true` interpolation uses program-derived values"
        : "Shell command interpolation uses program-derived values",
      summary: `${path}:${ln} interpolates ${shellInterpolationFindingReason(verdict.reasons)} value(s) into a shell command; no untrusted input path is visible in this file.`,
      evidence: {
        snippet,
        consequence: "The observed values cannot carry shell metacharacters, but the command still passes through a shell parser. If a value's derivation changes to include external input, command injection becomes possible.",
        recommendedAction: "Replace `execSync`/`exec` shell strings with `execFile`/`execFileSync` or `spawn` passing static binary names and an explicit `argv` array with `shell: false` so safety does not depend on value provenance.",
      },
    };
  }
  return spawnShell
    ? {
        ruleId: "shell-command-injection",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "high",
        confidence: "high",
        title: "Subprocess spawned with `shell: true` and interpolated command expression",
        summary: `${path}:${ln} invokes subprocess with \`shell: true\` and a concatenated/interpolated command string.`,
        evidence: {
          snippet,
          consequence: "Shell metacharacters in arguments can execute arbitrary host commands.",
          recommendedAction: "Pass argv elements separately and remove `shell: true`.",
        },
      }
    : {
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
          snippet,
          consequence: "Remote or operator-supplied URLs, branch names, or module names can execute arbitrary shell commands on the host.",
          recommendedAction: "Replace `execSync`/`exec` shell strings with `execFile`/`execFileSync` or `spawn` passing static binary names and an explicit `argv` array with `shell: false`.",
        },
      };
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
 * Inspect repository files for pure-JS deep patterns & manifest checks.
 * When `manifestOnly` is true (Node/container runner alongside `js-ts-semantic-ast`),
 * JS/TS code analysis is delegated to the TypeScript Compiler API semantic layer
 * so regex heuristics never duplicate or override AST findings.
 */
export function runDeepPatternsScanner({ tree, profile, commitSha = "default-branch", manifestOnly = false }) {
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

  if (manifestOnly) {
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

  for (const [path, rawText] of Object.entries(files)) {
    if (!SOURCE_EXT_RE.test(path) || typeof rawText !== "string" || rawText.length === 0) continue;
    const role = fileRoles[path] || "production";
    if (!isProductionRole(role)) continue;
    const text = maskJsComments(rawText);

    // 1. Unsafe shell command construction (execSync / exec with template interpolation or string concat, or spawn with shell: true)
    for (const m of text.matchAll(/\b(?:execSync|exec)\s*\(\s*(?:`([^`]*\$\{[^}]+\}[^`]*)`|(['"][^'"]*['"]\s*\+\s*[A-Za-z_]))/g)) {
      const ln = lineOf(text, m.index);
      const commandText = extractFirstArgument(text, m.index);
      const scopeRange = findEnclosingFunctionRange(text, m.index);
      const scopeText = scopeRange ? text.slice(scopeRange.start, scopeRange.end) : text;
      const verdict = classifyShellCommandText(commandText, text, scopeText, {
        useOffset: scopeRange ? m.index - scopeRange.start : m.index,
      });
      record(`shell-command-injection:${path}:${verdict.safe ? "program-derived" : "untrusted"}`, role, shellCommandSpec({
        path,
        ln,
        verdict,
        snippet: m[0].slice(0, 180),
      }));
    }
    for (const m of text.matchAll(/\b(?:spawn|execFile|execFileSync)\s*\(\s*(?:`[^`]*\$\{[^}]+\}[^`]*`|['"][^'"]*['"]\s*\+\s*[A-Za-z_])[^)\n]*\{[^}\n]*\bshell\s*:\s*true\b/g)) {
      const ln = lineOf(text, m.index);
      const commandText = extractFirstArgument(text, m.index);
      const scopeRange = findEnclosingFunctionRange(text, m.index);
      const scopeText = scopeRange ? text.slice(scopeRange.start, scopeRange.end) : text;
      const verdict = classifyShellCommandText(commandText, text, scopeText, {
        useOffset: scopeRange ? m.index - scopeRange.start : m.index,
      });
      record(`shell-command-injection:${path}:${verdict.safe ? "program-derived" : "untrusted"}`, role, shellCommandSpec({
        path,
        ln,
        verdict,
        snippet: m[0].slice(0, 180),
        spawnShell: true,
      }));
    }

    // 2. Hardcoded fallback credentials on env reads (`process.env.API_KEY || 'fallback'`)
    for (const m of text.matchAll(/\b(?:process\.env|import\.meta\.env)\.([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|SIGNING_KEY)[A-Z0-9_]*)\s*(?:\|\||\?\?)\s*(['"])([^'"\n]{6,})\2/g)) {
      const envKey = m[1];
      const literal = m[3];
      if (/^(?:test|mock|example)/i.test(literal)) continue;
      const ln = lineOf(text, m.index);
      const guardRe = new RegExp(`\\bif\\s*\\([^)\\n;]{0,240}\\b(?:process\\.env|import\\.meta\\.env)\\.${envKey}\\b`);
      const varAssignRe = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_]\\w*)\\s*=\\s*([^;\\n]{1,300}\\b(?:process\\.env|import\\.meta\\.env)\\.${envKey}\\b[^;\\n]*)`, "g");
      let guard = null;
      for (const [gp, gsrc] of Object.entries(files)) {
        if (gp === path || !SOURCE_EXT_RE.test(gp) || typeof gsrc !== "string") continue;
        if (!isProductionRole(fileRoles[gp] || "production")) continue;
        const gm = gsrc.match(guardRe);
        if (gm) {
          guard = { path: gp, line: lineOf(gsrc, gm.index) };
          break;
        }
        const flagNames = [];
        for (const vm of gsrc.matchAll(varAssignRe)) {
          if (!/(?:\|\||\?\?)\s*['"]/.test(vm[2])) flagNames.push(vm[1]);
        }
        if (flagNames.length > 0) {
          const flagIfRe = new RegExp(`\\bif\\s*\\([^)\\n;]{0,200}\\b(?:${flagNames.join("|")})\\b`);
          const fm = gsrc.match(flagIfRe);
          if (fm) {
            guard = { path: gp, line: lineOf(gsrc, fm.index) };
            break;
          }
        }
      }
      record(`hardcoded-fallback-credential:${path}:${ln}`, role, guard ? {
        ruleId: "hardcoded-fallback-credential",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        confidence: "medium",
        title: "Hardcoded fallback credential on environment variable read (gated by entrypoint check)",
        summary: `At ${path}:${ln}, \`${envKey}\` falls back to a hardcoded literal when missing. Entrypoint \`${guard.path}:${guard.line}\` checks \`${envKey}\` before starting normal services.`,
        evidence: {
          snippet: m[0].slice(0, 160),
          related: [{ path: guard.path, line: guard.line }],
          consequence: "Bypassing the entrypoint guard lets the module authenticate with a publicly readable fallback string.",
          recommendedAction: `Remove the literal fallback in \`${path}\` and fail closed when \`${envKey}\` is unset.`,
        },
      } : {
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

    // 3. Unvalidated manifest path (`path.join(..., entry.path)` without containment guard — heuristic when AST unavailable)
    if (/(?:manifest|module|plugin|extension)\.json|JSON\.parse/i.test(text)) {
      for (const m of text.matchAll(/\bpath\.(?:join|resolve)\s*\([^)\n]*\b(?:item|module|mod|entry|manifest|plugin|ext)\.(?:path|dir|src|entry)\b[^)\n]*\)/g)) {
        const surrounding = text.slice(Math.max(0, m.index - 200), Math.min(text.length, m.index + 500));
        const hasTraversalCheck = /startsWith\s*\(|relative\s*\(|\.\./.test(surrounding);
        if (!hasTraversalCheck) {
          const ln = lineOf(text, m.index);
          record(`unvalidated-manifest-path:${path}`, role, {
            ruleId: "unvalidated-manifest-path",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "high",
            confidence: "medium",
            title: "External manifest path joined without visible local containment check",
            summary: `${path}:${ln} joins \`${m[0].slice(0, 70)}\` without an adjacent root-containment check (heuristic scan; verify upstream validation).`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "If manifest entries are not validated upstream, `..` or absolute segments can access unintended host paths.",
              recommendedAction: "Resolve both root and target paths and assert `!path.relative(root, target).startsWith('..') && !path.isAbsolute(rel)`.",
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
        confidence: "medium",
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
          confidence: "medium",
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

    // 7. CLI promises calling `.then(() => process.exit(0))` without inspecting resolved result (heuristic in browser mode)
    for (const m of text.matchAll(/\.\s*then\s*\(\s*\(\s*\)\s*=>\s*process\.exit\s*\(\s*0\s*\)\s*\)/g)) {
      const ln = lineOf(text, m.index);
      record(`cli-unconditional-zero-exit:${path}:${ln}`, role, {
        ruleId: "cli-unconditional-zero-exit",
        dimension: DIMENSIONS.TYPE_CORRECTNESS,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        confidence: "medium",
        title: "CLI promise chain exits 0 without checking resolved status",
        summary: `${path}:${ln} discards the resolved result (\`.then(() => process.exit(0))\`); verify whether failed runs reject cleanly rather than resolving falsy.`,
        evidence: {
          snippet: m[0],
          consequence: "Automation scripts may treat failed operations that resolve `false` as successful (`exit 0`).",
          recommendedAction: "Check the returned success boolean or reject on failure: `.then((ok) => process.exit(ok === false ? 1 : 0))`.",
        },
      });
    }

    // 8. Generic dynamic collection `.set(k, v)` inside readdir/import loader without `.has()` (identifier-agnostic heuristic)
    if (/\b(?:readdir|readdirSync|import\s*\(|require\s*\()/i.test(text)) {
      for (const m of text.matchAll(/\b([A-Za-z_]\w*)\.set\s*\(\s*([^,\n]+),/g)) {
        const collName = m[1];
        if (/^(?:headers|searchParams|env|cookies)$/i.test(collName)) continue;
        const windowSlice = text.slice(Math.max(0, m.index - 220), m.index);
        if (!new RegExp(`\\b${collName}\\.has\\s*\\(`).test(windowSlice)) {
          const ln = lineOf(text, m.index);
          record(`silent-registry-collision:${path}:${collName}`, role, {
            ruleId: "silent-registry-collision",
            dimension: DIMENSIONS.TYPE_CORRECTNESS,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: `Dynamic loader \`${collName}.set(...)\` overwrites duplicate keys silently`,
            summary: `${path}:${ln} inserts items into \`${collName}\` during dynamic loading without checking \`.has(...)\` for duplicate names.`,
            evidence: {
              consequence: "Two dynamically discovered modules registering the same key overwrite one another depending on scan order.",
              recommendedAction: "Check `if (collection.has(key))` before `.set(...)` and warn or fail explicitly on duplicate keys.",
            },
          });
        }
      }
    }

    // 9. Event listener attached inside reloadable handler without observed cleanup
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

    // 10. Request-derived path join without containment guard (CWE-22)
    if (!/\bpath\.relative\s*\(|\bstartsWith\s*\(/.test(text)) {
      for (const m of text.matchAll(/\bpath\.(?:join|resolve)\s*\([^)\n]*\b(?:req|request)\.(?:query|params|body)\b[^)\n]*\)/g)) {
        if (!/\b(?:readFile|readFileSync|writeFile|writeFileSync|createReadStream|sendFile)\b/.test(text)) continue;
        const ln = lineOf(text, m.index);
        record(`path-traversal:${path}:${ln}`, role, {
          ruleId: "path-traversal",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "Request-derived path joined without containment guard",
          summary: `${path}:${ln} joins request input into a filesystem path without \`path.relative\` or prefix containment.`,
          evidence: {
            snippet: m[0].slice(0, 150),
            consequence: "Traversal sequences (`../`) can read or serve arbitrary files outside the root directory.",
            recommendedAction: "Verify `!path.relative(root, target).startsWith('..') && !path.isAbsolute(rel)` before reading or sending the file.",
          },
        });
      }
    }

    // 11. SQL Injection (CWE-89)
    const dynSqlVarNames = new Set();
    for (const vm of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:`[^`]*\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b[^`]*\$\{[^}]+\}[^`]*`|['"][^'"]*\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b[^'"]*['"]\s*\+)/gi)) {
      dynSqlVarNames.add(vm[1]);
    }
    for (const m of text.matchAll(/\.\s*(?:query|execute|all|get|run|raw)\s*\(\s*(?:(`[^`\n]+`)|((?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')\s*\+\s*[^,\n)]+)|([A-Za-z_]\w*)\s*([,)]))/g)) {
      const tpl = m[1];
      const concat = m[2];
      const varName = m[3];
      const afterVar = m[4];
      const directDyn =
        (tpl && /\$\{[^}]+\}/.test(tpl) && /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i.test(tpl)) ||
        (concat && /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i.test(concat));
      const varDyn = varName && dynSqlVarNames.has(varName) && afterVar === ")";
      if (directDyn || varDyn) {
        const ln = lineOf(text, m.index);
        record(`sql-injection:${path}:${ln}`, role, {
          ruleId: "sql-injection",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "Dynamic SQL string passed without parameterisation",
          summary: `${path}:${ln} interpolates or concatenates values into a SQL query.`,
          evidence: {
            snippet: m[0].slice(0, 150),
            consequence: "Untrusted input can modify SQL query semantics.",
            recommendedAction: "Use parameterised placeholders (`$1` or `?`) with bound arguments.",
          },
        });
      }
    }

    // 12. Code Injection (CWE-94): dynamic `eval` / `new Function`
    for (const m of text.matchAll(/(?<![A-Za-z0-9_.])eval\s*\(\s*([^)\n]+)\)|\bnew\s+Function\s*\(([^)\n]+)\)/g)) {
      const arg = (m[1] || m[2] || "").trim();
      if (!arg || /^(['"`])[^'"`]*\1$/.test(arg)) continue;
      const ln = lineOf(text, m.index);
      record(`code-injection:${path}:${ln}`, role, {
        ruleId: "code-injection",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "high",
        confidence: "high",
        title: "Dynamic code execution via eval() or new Function()",
        summary: `${path}:${ln} executes a dynamic runtime string.`,
        evidence: {
          snippet: m[0].slice(0, 150),
          consequence: "External input reaching dynamic code evaluation executes arbitrary JavaScript.",
          recommendedAction: "Use `JSON.parse()` or an explicit expression parser.",
        },
      });
    }

    // 13. Weak Hash (CWE-328): `createHash('md5'|'sha1')`
    for (const m of text.matchAll(/\bcreateHash\s*\(\s*['"](md5|sha1)['"]\s*\)/gi)) {
      const ln = lineOf(text, m.index);
      record(`weak-hash:${path}:${ln}`, role, {
        ruleId: "weak-hash",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "medium",
        confidence: "high",
        title: `Weak cryptographic hash (${m[1].toUpperCase()}) used via createHash()`,
        summary: `${path}:${ln} uses collision-vulnerable \`${m[1]}\`.`,
        evidence: {
          snippet: m[0],
          consequence: "MD5 and SHA-1 are vulnerable to collision attacks.",
          recommendedAction: "Use `sha256` / `sha512` for digests or `scryptSync` / `argon2` for passwords.",
        },
      });
    }

    // 14. Open Redirect (CWE-601)
    const reqRedirectVars = new Set();
    for (const vm of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*[^;\n]*\b(?:req|request)\.(?:query|body|params)\b[^\n;]*/g)) {
      reqRedirectVars.add(vm[1]);
    }
    if (!/\.(?:has|includes)\s*\(|\bnew\s+URL\b|\bALLOWED|\bROUTE_MAP\s*\[|startsWith\s*\(\s*['"]\/['"]\s*\)/.test(text)) {
      for (const m of text.matchAll(/\b(?:res|reply)\.redirect\s*\(\s*([^)\n]+)\)/g)) {
        const target = m[1].trim();
        if (/^['"]/.test(target) || /^`\/[^/]/.test(target)) continue;
        if (/\b(?:req|request)\.(?:query|body|params)\b/.test(target) || reqRedirectVars.has(target)) {
          const ln = lineOf(text, m.index);
          record(`open-redirect:${path}:${ln}`, role, {
            ruleId: "open-redirect",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "medium",
            confidence: "high",
            title: "Unvalidated request-controlled redirect target",
            summary: `${path}:${ln} redirects to a request-derived URL without an allowlist check.`,
            evidence: {
              snippet: m[0].slice(0, 150),
              consequence: "Attackers can redirect users to external phishing domains.",
              recommendedAction: "Validate redirect targets against an allowlist of local routes or trusted hosts.",
            },
          });
        }
      }
    }

    // 15. SSRF (CWE-918)
    if (!/\bnew\s+URL\b[\s\S]{0,220}?\b(?:hostname|host|origin|ALLOWED_HOSTS)\b/.test(text)) {
      for (const m of text.matchAll(/\bfetch\s*\(\s*([^,\n)]+)/g)) {
        const arg = m[1].trim();
        if (/^['"`]https?:\/\//i.test(arg)) continue;
        if (/\b(?:req|request)\.(?:query|body|params)\b/.test(arg) || reqRedirectVars.has(arg)) {
          const ln = lineOf(text, m.index);
          record(`ssrf:${path}:${ln}`, role, {
            ruleId: "ssrf",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Server-side fetch uses unvalidated request-controlled URL",
            summary: `${path}:${ln} fetches a request-supplied URL without host allowlisting.`,
            evidence: {
              snippet: m[0].slice(0, 150),
              consequence: "Attackers can induce the server to request internal services or metadata endpoints.",
              recommendedAction: "Parse the URL and validate scheme and hostname against an explicit allowlist.",
            },
          });
        }
      }
    }

    // 16. Split concatenated provider secret literals (`"sk_live_" + "..."`)
    for (const m of text.matchAll(/(['"])(sk_(?:live|test)_|whsec_|AKIA|ghp_)\1\s*\+\s*(['"])([A-Za-z0-9]{10,})\3/g)) {
      const ln = lineOf(text, m.index);
      record(`secret-pattern:${path}:${ln}`, role, {
        ruleId: "secret-pattern",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "high",
        confidence: "high",
        title: "Concatenated provider-shaped secret literal detected in source",
        summary: `${path}:${ln} constructs a hardcoded provider secret literal via string concatenation.`,
        evidence: {
          snippet: m[0].slice(0, 140),
          consequence: "Hardcoded credentials in source expose sensitive API keys.",
          recommendedAction: "Move the secret to an environment variable and rotate the exposed key.",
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
