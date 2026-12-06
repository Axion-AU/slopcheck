/* Node Vale copywriting scanner.
 *
 * The pure-JS extraction and structural audit live in ./copywriting-core.js so
 * the browser bundle can reuse them without node:* imports. This module keeps
 * the host-only Vale integration (temp files, environment and child process).
 */

import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

import { SCANNER_STATUS } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";
import {
  extractUserFacingCopy as extractCoreCopy,
  makeCopyEvidence,
  mapValeCheckToRule,
  runCopywritingStructuralAudit as runCoreStructuralAudit,
} from "./copywriting-core.js";

export function extractUserFacingCopy(tree, profile, options = {}) {
  return extractCoreCopy(tree, profile, { ...options, ts });
}

export function runCopywritingStructuralAudit({ tree, profile, commitSha = "default-branch", ts: parser = ts }) {
  return runCoreStructuralAudit({ tree, profile, commitSha, ts: parser });
}

export async function runValeCopywritingScanner({ tree, profile, commitSha = "default-branch" }) {
  const appCheck = profile?.applicableChecks?.copywriting;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("vale");
  const versionRaw = await probeVersion(bin, ["--version"]);
  if (!versionRaw) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "vale binary not installed on host",
      },
      evidence: [],
    };
  }
  const version = versionRaw.replace(/^vale\s+version\s+/i, "").trim();

  const segments = extractUserFacingCopy(tree, profile).filter((s) => !s.isNavChrome && !s.isLegal);
  if (segments.length === 0) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No non-navigation user-facing copy extracted",
      },
      evidence: [],
    };
  }

  const configPath = process.env.SLOPCHECK_VALE_CONFIG || join(process.cwd(), "src/engine/vale-styles/.vale.ini");
  if (!existsSync(configPath)) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: `Vale config missing at ${configPath}`,
      },
      evidence: [],
    };
  }

  const stageDir = await mkdtemp(join(tmpdir(), "slopcheck-vale-"));
  const txtPath = join(stageDir, "copy.txt");
  try {
    await writeFile(txtPath, segments.map((s) => s.text.replace(/\r?\n/g, " ")).join("\n"), "utf8");
    const res = await runProcess(
      bin,
      ["--config", configPath, "--no-global", "--output=JSON", txtPath],
      {
        timeoutMs: 25000,
        allowedExitCodes: [0, 1],
        env: { ...process.env, HOME: stageDir },
      }
    );

    if (!res.ok) {
      return {
        scannerRun: {
          tool: "vale-copywriting",
          version,
          status: SCANNER_STATUS.FAILED,
          durationMs: res.durationMs,
          findingsCount: 0,
          error: res.errorMessage || res.stderr.slice(0, 200),
        },
        evidence: [],
      };
    }

    let parsed = {};
    try {
      parsed = JSON.parse(res.stdout || "{}");
    } catch {
      parsed = {};
    }

    const alerts = Object.values(parsed).flat();
    const seen = new Set();
    const evidence = [];

    for (const alert of alerts) {
      const idx = (alert.Line || 1) - 1;
      const seg = segments[idx];
      if (!seg) continue;
      const rule = mapValeCheckToRule(String(alert.Check || ""));
      const dedupeKey = `${rule.ruleId}:${seg.path}:${seg.startLine}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      evidence.push(
        makeCopyEvidence({
          toolName: "vale-copywriting",
          toolVersion: version,
          ruleId: rule.ruleId,
          commitSha,
          seg,
          classification: rule.classification,
          severity: rule.severity,
          title: rule.title,
          why: rule.why,
          suggestion: `${rule.suggestion} (Matched "${alert.Match || ""}")`,
          mustPreserve: rule.mustPreserve,
          certainty: rule.certainty,
        })
      );
    }

    return {
      scannerRun: {
        tool: "vale-copywriting",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
        attribution: "Vale prose linter (MIT) + SlopCheck plain-language rules",
      },
      evidence,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}
