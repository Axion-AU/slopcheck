/* Lizard (MIT) multi-language cyclomatic complexity adapter.
 *
 * Replaces arbitrary line-count file heuristics with actual function-level CCN
 * and NLOC analysis so static data modules do not trigger false refactoring tickets.
 */

import { relative } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, runProcess } from "./exec.js";

function parseCsvLine(line) {
  const cols = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cols.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

async function resolveLizardRunner() {
  const direct = await probeVersion("lizard", ["--version"]);
  if (direct) return { cmd: "lizard", baseArgs: [], version: direct };

  const viaUvx = await probeVersion("uvx", ["lizard", "--version"]);
  if (viaUvx) return { cmd: "uvx", baseArgs: ["lizard"], version: viaUvx };

  return null;
}

export async function runLizardScanner({ workDir, profile, commitSha = "default-branch" }) {
  if (!profile.applicableChecks.lizard.applicable) {
    return {
      scannerRun: {
        tool: "lizard",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: profile.applicableChecks.lizard.reason,
      },
      evidence: [],
    };
  }

  const runner = await resolveLizardRunner();
  if (!runner) {
    return {
      scannerRun: {
        tool: "lizard",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "lizard binary unavailable on PATH or uvx",
      },
      evidence: [],
    };
  }

  const args = [
    ...runner.baseArgs,
    "--csv",
    "-x",
    "*/node_modules/*",
    "-x",
    "*/dist/*",
    "-x",
    "*/build/*",
    "-x",
    "*/.next/*",
    "-x",
    "*/.astro/*",
    "-x",
    "*/fixtures/*",
    "-x",
    "*/__fixtures__/*",
    "-x",
    "*/test/*",
    "-x",
    "*/tests/*",
    workDir,
  ];

  const res = await runProcess(runner.cmd, args, {
    timeoutMs: 45000,
    allowedExitCodes: [0],
  });

  if (!res.ok) {
    return {
      scannerRun: {
        tool: "lizard",
        version: runner.version,
        status: SCANNER_STATUS.FAILED,
        durationMs: res.durationMs,
        findingsCount: 0,
        error: res.errorMessage || res.stderr.slice(0, 200),
      },
      evidence: [],
    };
  }

  const functions = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 11) continue;
    const nloc = Number.parseInt(cols[0], 10);
    const ccn = Number.parseInt(cols[1], 10);
    const params = Number.parseInt(cols[3], 10);
    const absFile = cols[6];
    const fnName = cols[7];
    const startLine = Number.parseInt(cols[9], 10);
    const endLine = Number.parseInt(cols[10], 10);
    if (!Number.isFinite(ccn) || !absFile) continue;

    const rel = normalizeRepoPath(relative(workDir, absFile));
    if (!rel || rel.startsWith("..")) continue;
    const role = profile.fileRoles[rel] || "production";
    if (role !== "production" && role !== "framework-entrypoint") continue;

    functions.push({ path: rel, fnName, nloc, ccn, params, startLine, endLine, role });
  }

  const complex = functions
    .filter((f) => f.ccn >= 15 || (f.nloc >= 140 && f.ccn >= 10))
    .sort((a, b) => b.ccn - a.ccn || b.nloc - a.nloc)
    .slice(0, 25);

  // Cyclomatic complexity indicates refactoring/maintainability pressure,
  // never a confirmed software defect on its own.
  const evidence = complex.map((f) =>
    makeEvidenceItem({
      tool: { name: "lizard", version: runner.version },
      ruleId: f.ccn >= 25 ? "high-cyclomatic-complexity" : "long-complex-function",
      dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      commitSha,
      path: f.path,
      startLine: f.startLine,
      endLine: f.endLine,
      fileRole: f.role,
      classification: f.ccn >= 25 || f.nloc >= 150 ? CLASSIFICATIONS.INFERRED_RISK : CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
      severity: f.ccn >= 40 ? "medium" : "low",
      confidence: "high",
      title: `High cyclomatic complexity in ${f.fnName || "function"} (CCN ${f.ccn})`,
      summary: `${f.fnName} spans lines ${f.startLine}-${f.endLine} (${f.nloc} NLOC, CCN ${f.ccn}, ${f.params} parameters).`,
      evidence: {
        metric: { ccn: f.ccn, nloc: f.nloc, params: f.params },
        detail: `${f.fnName}: CCN=${f.ccn}, NLOC=${f.nloc}`,
      },
    })
  );

  return {
    scannerRun: {
      tool: "lizard",
      version: runner.version,
      status: SCANNER_STATUS.OK,
      durationMs: res.durationMs,
      findingsCount: evidence.length,
      functionsMeasured: functions.length,
    },
    evidence,
  };
}
