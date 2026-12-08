/* Oxlint (MIT) AST linter adapter.
 *
 * Uses a runner-owned static JSON config (-c) so customer JavaScript configs
 * (.eslintrc.js / eslint.config.mjs) are never loaded or executed.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

const OXLINT_CONFIG = {
  categories: {
    correctness: "error",
    suspicious: "warn",
  },
  plugins: ["typescript", "react", "nextjs", "jsx-a11y", "unicorn"],
  rules: {
    "typescript/no-explicit-any": "warn",
    "typescript/ban-ts-comment": "warn",
    "react/react-in-jsx-scope": "off",
    "react/no-danger": "warn",
    "no-eval": "error",
    "no-implied-eval": "error",
    "no-new-func": "error",
  },
  ignorePatterns: [
    "**/node_modules/**",
    "**/dist/**",
    "**/build/**",
    "**/.next/**",
    "**/.astro/**",
    "**/coverage/**",
    "**/fixtures/**",
    "**/__fixtures__/**",
  ],
};

function dimensionForRule(code) {
  const lower = String(code || "").toLowerCase();
  if (lower.includes("jsx-a11y")) return DIMENSIONS.WEB_SURFACES;
  if (lower.includes("react(no-danger)") || lower.includes("no-eval") || lower.includes("no-new-func")) {
    return DIMENSIONS.SECRETS_SECURITY;
  }
  if (lower.includes("typescript")) return DIMENSIONS.TYPE_CORRECTNESS;
  return DIMENSIONS.ARCHITECTURE_COMPLEXITY;
}

export async function runOxlintScanner({ workDir, profile, commitSha = "default-branch" }) {
  if (!profile.applicableChecks.oxlint.applicable) {
    return {
      scannerRun: {
        tool: "oxlint",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: profile.applicableChecks.oxlint.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("oxlint");
  const version = await probeVersion(bin, ["--version"]);
  if (!version) {
    return {
      scannerRun: {
        tool: "oxlint",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "oxlint binary not installed",
      },
      evidence: [],
    };
  }

  const cfgDir = await mkdtemp(join(tmpdir(), "slopcheck-ox-"));
  const cfgPath = join(cfgDir, "oxlint.json");
  try {
    await writeFile(cfgPath, JSON.stringify(OXLINT_CONFIG), "utf8");
    const res = await runProcess(bin, ["--format", "json", "-c", cfgPath, workDir], {
      timeoutMs: 45000,
      allowedExitCodes: [0, 1],
    });

    if (!res.ok) {
      return {
        scannerRun: {
          tool: "oxlint",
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

    const diagnostics = parsed && Array.isArray(parsed.diagnostics) ? parsed.diagnostics : [];
    const evidence = [];

    for (const d of diagnostics.slice(0, 200)) {
      const rel = normalizeRepoPath(relative(workDir, d.filename || ""));
      if (!rel || rel.startsWith("..")) continue;
      const role = profile.fileRoles[rel] || "production";
      const line = d.labels && d.labels[0] && d.labels[0].span ? d.labels[0].span.line : null;
      const code = String(d.code || "oxlint");
      const lowerCode = code.toLowerCase();
      const isError = d.severity === "error";
      const isProd = role === "production" || role === "framework-entrypoint";

      // Strict defect taxonomy: stylistic / cleanup lint rules are optional improvements,
      // never confirmed software defects.
      const isStylisticCleanup =
        lowerCode.includes("no-unused-vars") ||
        lowerCode.includes("no-useless-fallback-in-spread") ||
        lowerCode.includes("no-new-array") ||
        lowerCode.includes("no-useless-escape") ||
        lowerCode.includes("no-unused-expressions");

      const isRuntimeOrSecurityError =
        isError &&
        !isStylisticCleanup &&
        (lowerCode.includes("no-eval") ||
          lowerCode.includes("no-implied-eval") ||
          lowerCode.includes("no-new-func") ||
          lowerCode.includes("no-danger") ||
          lowerCode.includes("no-const-assign") ||
          lowerCode.includes("no-dupe-keys") ||
          lowerCode.includes("no-undef") ||
          lowerCode.includes("no-unreachable") ||
          lowerCode.includes("no-unsafe-finally") ||
          lowerCode.includes("valid-typeof") ||
          lowerCode.includes("no-loss-of-precision"));

      const classification = !isProd
        ? CLASSIFICATIONS.OBSERVATION
        : isRuntimeOrSecurityError
          ? CLASSIFICATIONS.CONFIRMED_DEFECT
          : isStylisticCleanup || !isError
            ? CLASSIFICATIONS.OPTIONAL_IMPROVEMENT
            : CLASSIFICATIONS.INFERRED_RISK;

      evidence.push(
        makeEvidenceItem({
          tool: { name: "oxlint", version },
          ruleId: code,
          dimension: dimensionForRule(code),
          commitSha,
          path: rel,
          startLine: line,
          fileRole: role,
          classification,
          severity: classification === CLASSIFICATIONS.CONFIRMED_DEFECT ? "medium" : "low",
          confidence: "high",
          title: `${code}: ${d.message || "Static lint diagnostic"}`,
          summary: `${d.message || code}${d.help ? ` Suggestion: ${d.help}` : ""}`,
          evidence: { detail: d.help || null },
        })
      );
    }

    return {
      scannerRun: {
        tool: "oxlint",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
        filesScanned: (parsed && parsed.number_of_files) || null,
      },
      evidence,
    };
  } finally {
    await rm(cfgDir, { recursive: true, force: true });
  }
}
