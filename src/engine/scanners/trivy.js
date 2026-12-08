/* Trivy (Apache-2.0) offline IaC & workflow misconfiguration scanner adapter.
 *
 * Uses `trivy config --offline-scan --skip-version-check` so Dockerfiles,
 * Docker Compose files, Terraform, Kubernetes manifests, and GitHub Actions
 * workflows are checked without network database downloads.
 */

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

export async function runTrivyConfigScanner({ workDir, profile, commitSha = "default-branch" }) {
  const appCheck = profile && profile.applicableChecks && profile.applicableChecks.trivyConfig;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "trivy-config",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("trivy");
  const versionRaw = await probeVersion(bin, ["--version"]);
  if (!versionRaw) {
    return {
      scannerRun: {
        tool: "trivy-config",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "trivy binary not installed on host",
      },
      evidence: [],
    };
  }
  const version = versionRaw.replace(/^Version:\s*/i, "").trim();

  const cacheDir = await mkdtemp(join(tmpdir(), "slopcheck-trivy-"));
  let res;
  try {
    res = await runProcess(
      bin,
      ["config", "--format", "json", "--cache-dir", cacheDir, "--skip-check-update", "--skip-version-check", workDir],
      { timeoutMs: 45000, allowedExitCodes: [0] }
    );
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }

  if (!res.ok) {
    return {
      scannerRun: {
        tool: "trivy-config",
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

  const baseDir = await realpath(workDir).catch(() => workDir);
  const results = parsed && Array.isArray(parsed.Results) ? parsed.Results : [];
  const evidence = [];

  for (const r of results) {
    const rawTarget = String((r && r.Target) || "");
    let rel = normalizeRepoPath(relative(baseDir, rawTarget));
    if (!rel || rel.startsWith("..")) {
      rel = normalizeRepoPath(rawTarget.replace(workDir, ""));
    }
    rel = normalizeRepoPath(rel);
    if (!rel || rel.startsWith("..")) continue;

    const role = (profile && profile.fileRoles && profile.fileRoles[rel]) || "production";
    if (role === "generated-build" || role === "fixture" || role === "test") continue;

    const misconfigs = Array.isArray(r && r.Misconfigurations) ? r.Misconfigurations : [];
    for (const m of misconfigs) {
      const sevRaw = String(m.Severity || "MEDIUM").toUpperCase();
      const severity =
        sevRaw === "CRITICAL" || sevRaw === "HIGH" ? "high" : sevRaw === "LOW" || sevRaw === "INFO" ? "low" : "medium";
      const classification =
        severity === "high"
          ? CLASSIFICATIONS.CONFIRMED_DEFECT
          : severity === "low"
            ? CLASSIFICATIONS.OPTIONAL_IMPROVEMENT
            : CLASSIFICATIONS.INFERRED_RISK;
      const startLine = m.CauseMetadata && Number.isFinite(m.CauseMetadata.StartLine) ? m.CauseMetadata.StartLine : null;
      const endLine = m.CauseMetadata && Number.isFinite(m.CauseMetadata.EndLine) ? m.CauseMetadata.EndLine : null;
      const dimension = /\.github\/workflows\//i.test(rel) ? DIMENSIONS.TESTING_CI : DIMENSIONS.SECRETS_SECURITY;

      evidence.push(
        makeEvidenceItem({
          tool: { name: "trivy-config", version },
          ruleId: m.ID || m.AVDID || "trivy-misconfig",
          dimension,
          commitSha,
          path: rel,
          startLine,
          endLine,
          fileRole: role,
          classification,
          severity,
          confidence: severity === "high" ? "high" : "medium",
          title: m.Title || m.ID || "Infrastructure misconfiguration",
          summary: `${m.ID || "Trivy"} (${sevRaw}) in ${rel}${startLine ? `:${startLine}` : ""}: ${m.Message || m.Description || ""}`.trim(),
          recommendation: m.Resolution || "Review and harden configuration.",
          evidence: {
            detail: m.Description || null,
            reference: m.PrimaryURL || null,
          },
        })
      );
    }
  }

  return {
    scannerRun: {
      tool: "trivy-config",
      version,
      status: SCANNER_STATUS.OK,
      durationMs: res.durationMs,
      findingsCount: evidence.length,
      attribution: "Trivy built-in misconfiguration policies (Apache-2.0)",
    },
    evidence,
  };
}
