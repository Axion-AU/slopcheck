/* Opengrep (LGPL-2.1 unmodified standalone CLI) adapter.
 *
 * Only runs when both the Opengrep binary AND a verified MIT-licensed rule pack
 * (such as GitLab sast-rules MIT subset) are present on the runner host.
 * Reports `unavailable` explicitly when absent so failed/missing runs are never
 * mistaken for clean results.
 */

import { existsSync, readdirSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, relative } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, runProcess } from "./exec.js";

function countYamlRules(dir, depth = 0) {
  if (depth > 4) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) count += countYamlRules(join(dir, entry.name), depth + 1);
    else if (/\.ya?ml$/i.test(entry.name)) count++;
  }
  return count;
}

export async function runOpengrepScanner({ workDir, profile, rulesDir = process.env.OPENGREP_RULES_DIR || "/opt/slopcheck-rules", commitSha = "default-branch" }) {
  const version = await probeVersion("opengrep", ["--version"]);
  const hasRulesDir = Boolean(version && existsSync(rulesDir));
  const ruleFileCount = hasRulesDir ? countYamlRules(rulesDir) : 0;
  if (!version || ruleFileCount === 0) {
    return {
      scannerRun: {
        tool: "opengrep",
        version: version || null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        rulePack: null,
        error: !version
          ? "opengrep binary not installed on host"
          : `MIT rule pack missing or empty (${rulesDir})`,
      },
      evidence: [],
    };
  }

  const langSubdirs = [];
  const langs = new Set((profile && profile.languages ? profile.languages : []).map((l) => l.toLowerCase()));
  const wantMap = [
    ["javascript", langs.has("javascript") || langs.has("typescript") || langs.has("astro")],
    ["python", langs.has("python")],
    ["go", langs.has("go")],
    ["java", langs.has("java")],
    ["c", langs.has("c") || langs.has("c++")],
    ["csharp", langs.has("c#") || langs.has("csharp")],
    ["scala", langs.has("scala")],
  ];
  for (const [sub, wanted] of wantMap) {
    if (wanted && existsSync(join(rulesDir, sub))) {
      langSubdirs.push(join(rulesDir, sub));
    }
  }
  const configTargets = langSubdirs.length > 0 ? langSubdirs : [rulesDir];
  const args = ["scan", "--json", "--no-git-ignore", ...configTargets.flatMap((c) => ["--config", c]), workDir];

  const res = await runProcess("opengrep", args, {
    timeoutMs: 60000,
    allowedExitCodes: [0, 1],
  });

  if (!res.ok) {
    return {
      scannerRun: {
        tool: "opengrep",
        version,
        status: SCANNER_STATUS.FAILED,
        durationMs: res.durationMs,
        findingsCount: 0,
        rulePack: `gitlab-sast-rules-mit (${ruleFileCount} rule files)`,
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

function summarizeRuleMessage(message, checkId) {
  let text = String(message || "");
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  text = text.replace(/https?:\/\/\S+/g, "");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return checkId || "SAST pattern match";
  const firstSentence = text.split(/(?<=[.!?])\s+/)[0] || text;
  const trimmed = firstSentence.length > 140 ? `${firstSentence.slice(0, 137).trimEnd()}...` : firstSentence;
  return trimmed;
}

  const baseDir = await realpath(workDir).catch(() => workDir);
  const results = parsed && Array.isArray(parsed.results) ? parsed.results : [];
  const evidence = [];
  for (const r of results.slice(0, 150)) {
    const rawPath = String(r.path || "");
    let rel = normalizeRepoPath(relative(baseDir, rawPath));
    if (!rel || rel.startsWith("..")) {
      rel = normalizeRepoPath(relative(workDir, rawPath));
    }
    if (!rel || rel.startsWith("..")) continue;
    const role = (profile && profile.fileRoles && profile.fileRoles[rel]) || "production";
    if (role === "generated-build" || role === "fixture") continue;

    const rawSev = String((r.extra && r.extra.severity) || "WARNING").toUpperCase();
    const severity = rawSev === "ERROR" ? "high" : rawSev === "WARNING" ? "medium" : "low";
    const isProd = role === "production" || role === "framework-entrypoint";
    const classification =
      isProd && severity === "high"
        ? CLASSIFICATIONS.CONFIRMED_DEFECT
        : isProd
          ? CLASSIFICATIONS.INFERRED_RISK
          : CLASSIFICATIONS.OBSERVATION;
    const shortTitle = summarizeRuleMessage(r.extra && r.extra.message, r.check_id);
    evidence.push(
      makeEvidenceItem({
        tool: { name: "opengrep", version },
        ruleId: r.check_id || "opengrep-rule",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        commitSha,
        path: rel,
        startLine: (r.start && r.start.line) || null,
        endLine: (r.end && r.end.line) || null,
        fileRole: role,
        classification,
        severity: isProd ? severity : "low",
        confidence: severity === "high" ? "high" : "medium",
        title: shortTitle,
        summary: `${shortTitle} (${rel}:${(r.start && r.start.line) || 1})`,
        evidence: { detail: (r.extra && r.extra.metadata && r.extra.metadata.cwe) || null },
      })
    );
  }

  return {
    scannerRun: {
      tool: "opengrep",
      version,
      status: SCANNER_STATUS.OK,
      durationMs: res.durationMs,
      findingsCount: evidence.length,
      rulePack: `gitlab-sast-rules-mit@v2.10.2 (${ruleFileCount} rule files)`,
    },
    evidence,
  };
}
