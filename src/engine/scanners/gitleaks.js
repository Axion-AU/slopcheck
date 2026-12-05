/* Gitleaks (MIT) secret scanner adapter. */

import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath, redactSecret } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

export async function runGitleaksScanner({ workDir, profile, commitSha = "default-branch" }) {
  const bin = resolveBin("gitleaks");
  const version = await probeVersion(bin, ["version"]);
  if (!version) {
    return {
      scannerRun: {
        tool: "gitleaks",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "gitleaks binary not installed on host",
      },
      evidence: [],
    };
  }

  const outDir = await mkdtemp(join(tmpdir(), "slopcheck-gl-"));
  const reportPath = join(outDir, "gitleaks.json");
  try {
    const res = await runProcess(
      bin,
      [
        "detect",
        "--no-git",
        "--source",
        workDir,
        "--report-format",
        "json",
        "--report-path",
        reportPath,
        "--redact",
        "--exit-code",
        "0",
      ],
      { timeoutMs: 45000, allowedExitCodes: [0] }
    );

    if (!res.ok) {
      return {
        scannerRun: {
          tool: "gitleaks",
          version,
          status: SCANNER_STATUS.FAILED,
          durationMs: res.durationMs,
          findingsCount: 0,
          error: res.errorMessage || res.stderr.slice(0, 200),
        },
        evidence: [],
      };
    }

    let rawList = [];
    try {
      const jsonText = await readFile(reportPath, "utf8");
      const parsed = JSON.parse(jsonText);
      if (Array.isArray(parsed)) rawList = parsed;
    } catch {
      rawList = [];
    }

    const baseDir = await realpath(workDir).catch(() => workDir);
    const evidence = [];
    for (const item of rawList) {
      const rawFile = String(item.File || "");
      let rel = normalizeRepoPath(relative(baseDir, rawFile));
      if (!rel || rel.startsWith("..")) {
        rel = normalizeRepoPath(relative(workDir, rawFile));
      }
      if (!rel || rel.startsWith("..")) continue;
      const path = rel;
      const role = profile.fileRoles[path] || "production";
      evidence.push(
        makeEvidenceItem({
          tool: { name: "gitleaks", version },
          ruleId: item.RuleID || "generic-secret",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path,
          startLine: item.StartLine || null,
          endLine: item.EndLine || null,
          fileRole: role,
          classification:
            role === "production" || role === "framework-entrypoint"
              ? CLASSIFICATIONS.INFERRED_RISK
              : CLASSIFICATIONS.OBSERVATION,
          severity: role === "production" || role === "framework-entrypoint" ? "high" : "low",
          confidence: item.Entropy && item.Entropy > 3.5 ? "high" : "medium",
          title: `Secret pattern detected: ${item.Description || item.RuleID || "credential"}`,
          summary: `Gitleaks matched rule ${item.RuleID || "secret"} at ${path}:${item.StartLine || 1}. Snippet redacted.`,
          evidence: {
            snippet: redactSecret(item.Match || "[REDACTED]"),
            detail: item.Description || null,
          },
        })
      );
    }

    return {
      scannerRun: {
        tool: "gitleaks",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
      },
      evidence,
    };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}
