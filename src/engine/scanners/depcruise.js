/* dependency-cruiser (MIT) runtime dependency graph adapter.
 *
 * Strictly ignores type-only imports (`tsPreCompilationDeps: false`) so
 * `import type` chains never create false runtime circular dependency tickets.
 */

import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

function configSource() {
  return `module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      from: { pathNot: "^(?:node_modules|dist|build|.next|.astro|coverage|test|tests|__tests__|scripts)" },
      to: { circular: true }
    }
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^(?:node_modules|dist|build|\\\\.next|\\\\.astro|coverage|test|tests|__tests__|fixtures)" },
    tsPreCompilationDeps: false
  }
};\n`;
}

export async function runDepcruiseScanner({ workDir, profile, commitSha = "default-branch" }) {
  if (!profile.applicableChecks.depcruise.applicable) {
    return {
      scannerRun: {
        tool: "dependency-cruiser",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: profile.applicableChecks.depcruise.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("depcruise");
  const version = await probeVersion(bin, ["--version"]);
  if (!version) {
    return {
      scannerRun: {
        tool: "dependency-cruiser",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "depcruise binary not installed",
      },
      evidence: [],
    };
  }

  const targetDir = existsSync(join(workDir, "src")) ? "src" : ".";
  const cfgDir = await mkdtemp(join(tmpdir(), "slopcheck-dc-"));
  const cfgPath = join(cfgDir, "depcruise.cjs");
  try {
    await writeFile(cfgPath, configSource(), "utf8");
    const args = ["--output-type", "json", "--no-config", "--config", cfgPath];
    if (existsSync(join(workDir, "tsconfig.json"))) {
      args.push("--ts-config", join(workDir, "tsconfig.json"));
    }
    args.push(targetDir);

    const res = await runProcess(bin, args, {
      cwd: workDir,
      timeoutMs: 45000,
      allowedExitCodes: [0, 1],
    });

    if (!res.ok) {
      return {
        scannerRun: {
          tool: "dependency-cruiser",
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

    const violations = parsed && parsed.summary && Array.isArray(parsed.summary.violations)
      ? parsed.summary.violations
      : [];

    const seenCycles = new Set();
    const evidence = [];

    for (const v of violations) {
      if (!v.rule || v.rule.name !== "no-circular") continue;
      const chain = [v.from, ...(Array.isArray(v.cycle) ? v.cycle.map((c) => c.name || c) : [v.to])].map(normalizeRepoPath);
      const sortedKey = [...new Set(chain)].sort().join("|");
      if (seenCycles.has(sortedKey)) continue;
      seenCycles.add(sortedKey);

      evidence.push(
        makeEvidenceItem({
          tool: { name: "dependency-cruiser", version },
          ruleId: "no-circular",
          dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
          commitSha,
          path: chain[0],
          startLine: 1,
          fileRole: profile.fileRoles[chain[0]] || "production",
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "medium",
          confidence: "high",
          title: "Runtime circular dependency detected by dependency-cruiser",
          summary: `Cycle verified with tsPreCompilationDeps=false: ${chain.join(" -> ")}.`,
          evidence: { cycle: chain, detail: chain.join(" -> ") },
        })
      );
    }

    return {
      scannerRun: {
        tool: "dependency-cruiser",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
        modulesAnalysed: (parsed && Array.isArray(parsed.modules) && parsed.modules.length) || null,
      },
      evidence,
    };
  } finally {
    await rm(cfgDir, { recursive: true, force: true });
  }
}
