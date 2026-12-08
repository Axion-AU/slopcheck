/* Ruff (MIT) isolated Python AST correctness & Bandit security scanner adapter.
 *
 * Uses `--isolated --no-cache --select F,E,S,B` so customer pyproject.toml /
 * ruff.toml files cannot alter rules or load arbitrary plugins.
 */

import { realpath } from "node:fs/promises";
import { relative } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

export async function runRuffScanner({ workDir, profile, commitSha = "default-branch" }) {
  const appCheck = profile && profile.applicableChecks && profile.applicableChecks.ruff;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "ruff",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("ruff");
  const versionRaw = await probeVersion(bin, ["--version"]);
  if (!versionRaw) {
    return {
      scannerRun: {
        tool: "ruff",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "ruff binary not installed on host",
      },
      evidence: [],
    };
  }
  const version = versionRaw.replace(/^ruff\s+/i, "").trim();

  const res = await runProcess(
    bin,
    [
      "check",
      "--select",
      "F,E,S,B",
      "--ignore",
      "E501",
      "--no-cache",
      "--isolated",
      "--output-format",
      "json",
      "--exit-zero",
      workDir,
    ],
    { timeoutMs: 45000, allowedExitCodes: [0] }
  );

  if (!res.ok) {
    return {
      scannerRun: {
        tool: "ruff",
        version,
        status: SCANNER_STATUS.FAILED,
        durationMs: res.durationMs,
        findingsCount: 0,
        error: res.errorMessage || res.stderr.slice(0, 200),
      },
      evidence: [],
    };
  }

  let diagnostics = [];
  try {
    const parsed = JSON.parse(res.stdout);
    if (Array.isArray(parsed)) diagnostics = parsed;
  } catch {
    diagnostics = [];
  }

  const baseDir = await realpath(workDir).catch(() => workDir);
  const evidence = [];

  for (const d of diagnostics.slice(0, 200)) {
    const rawFile = String(d.filename || "");
    let rel = normalizeRepoPath(relative(baseDir, rawFile));
    if (!rel || rel.startsWith("..")) {
      rel = normalizeRepoPath(relative(workDir, rawFile));
    }
    if (!rel || rel.startsWith("..")) continue;

    const role = (profile && profile.fileRoles && profile.fileRoles[rel]) || "production";
    if (role === "generated-build" || role === "fixture") continue;

    const code = String(d.code || "ruff");
    const isSecurity = code.startsWith("S");
    const isProd = role === "production" || role === "framework-entrypoint";
    const isRealBug = code === "F821" || code === "F823" || code === "E999" || code === "B012";

    const classification =
      isProd && isRealBug
        ? CLASSIFICATIONS.CONFIRMED_DEFECT
        : isProd && isSecurity
          ? CLASSIFICATIONS.INFERRED_RISK
          : isProd
            ? CLASSIFICATIONS.OPTIONAL_IMPROVEMENT
            : CLASSIFICATIONS.OBSERVATION;

    const severity = code === "F821" || code === "E999" ? "high" : isSecurity ? "medium" : "low";
    const line = d.location && Number.isFinite(d.location.row) ? d.location.row : null;
    const endLine = d.end_location && Number.isFinite(d.end_location.row) ? d.end_location.row : null;

    evidence.push(
      makeEvidenceItem({
        tool: { name: "ruff", version },
        ruleId: code,
        dimension: isSecurity ? DIMENSIONS.SECRETS_SECURITY : DIMENSIONS.TYPE_CORRECTNESS,
        commitSha,
        path: rel,
        startLine: line,
        endLine,
        fileRole: role,
        classification,
        severity,
        confidence: isRealBug ? "high" : "medium",
        title: `Ruff ${code}: ${d.message || "Python diagnostic"}`,
        summary: `${rel}:${line || 1} triggered ${code}: ${d.message || ""}`.trim(),
        recommendation: (d.fix && d.fix.message) || undefined,
      })
    );
  }

  return {
    scannerRun: {
      tool: "ruff",
      version,
      status: SCANNER_STATUS.OK,
      durationMs: res.durationMs,
      findingsCount: evidence.length,
    },
    evidence,
  };
}
