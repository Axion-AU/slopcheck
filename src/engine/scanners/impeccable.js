/* Impeccable (Apache-2.0) deterministic UI anti-pattern & quality scanner adapter.
 *
 * Stages only eligible production UI files (.html, .css, .scss, .astro, .jsx,
 * .tsx, .vue, .svelte) into an isolated /tmp workspace, runs `impeccable detect`
 * in static JSON mode without customer config or browser execution, and calibrates
 * findings against the repository's interfacePurpose.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

const UI_EXT_RE = /\.(?:html?|css|scss|sass|less|astro|jsx|tsx|vue|svelte)$/i;

const QUALITY_RULES = new Set([
  "low-contrast",
  "text-contrast",
  "tiny-text",
  "missing-alt",
  "missing-label",
  "touch-target",
  "focus-outline",
]);

const AI_SLOP_RULES = new Set([
  "ai-color-palette",
  "dark-glow",
  "gradient-text",
  "glassmorphism",
  "nested-cards",
  "bounce-easing",
  "hero-metric-grid",
  "side-stripe-card",
]);

function resolveImpeccableBin() {
  if (process.env.IMPECCABLE_BIN) return process.env.IMPECCABLE_BIN;
  return resolveBin("impeccable");
}

function classifyImpeccableFinding(raw, interfacePurpose, coOccurringSlopCount) {
  const rule = String(raw.antipattern || "unknown");
  const isQuality = raw.category === "quality" || QUALITY_RULES.has(rule);
  if (isQuality) {
    return {
      classification: CLASSIFICATIONS.INFERRED_RISK,
      severity: "medium",
      consequence: "Visitors with low vision, keyboard navigation, or mobile devices may struggle to read or operate this interface.",
      action: "Inspect the rendered component in a browser and adjust contrast, text sizing, or semantic labels.",
    };
  }

  // Standard UI fonts (e.g. Inter) are legitimate on functional dashboards/workspaces when alone
  if (rule === "overused-font" && (interfacePurpose === "dashboard-admin" || interfacePurpose === "web-app-workspace" || coOccurringSlopCount < 2)) {
    return {
      classification: CLASSIFICATIONS.OBSERVATION,
      severity: "low",
      consequence: "A common default typeface is used without accompanying template chrome.",
      action: "Optional: keep a readable UI font on functional tools, or choose a more distinctive typeface on brand pages.",
    };
  }

  if (AI_SLOP_RULES.has(rule) && (coOccurringSlopCount >= 2 || interfacePurpose === "marketing-landing")) {
    return {
      classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
      severity: "low",
      consequence: "Generic visual patterns make the product look templated and distract from primary user tasks.",
      action: "Remove decorative gradients, glows, or nested boxes and rely on clean spacing and hierarchy.",
    };
  }

  return {
    classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
    severity: "low",
    consequence: "Visual polish could feel templated compared with purposeful typography and colour choices.",
    action: "Review whether this visual treatment serves the user or can be simplified.",
  };
}

export async function runImpeccableScanner({ tree, profile, commitSha = "default-branch" }) {
  const appCheck = profile?.applicableChecks?.impeccable;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "impeccable",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveImpeccableBin();
  const version = await probeVersion(bin, ["--version"]);
  if (!version) {
    return {
      scannerRun: {
        tool: "impeccable",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "impeccable binary not installed on host",
      },
      evidence: [],
    };
  }

  const files = (tree && tree.files) || {};
  const uiPaths = Object.keys(files).filter((p) => {
    if (!UI_EXT_RE.test(p)) return false;
    const role = profile?.fileRoles?.[p] || "production";
    return role === "production" || role === "framework-entrypoint";
  });

  if (uiPaths.length === 0) {
    return {
      scannerRun: {
        tool: "impeccable",
        version,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No production UI files to inspect",
      },
      evidence: [],
    };
  }

  const stageDir = await mkdtemp(join(tmpdir(), "slopcheck-imp-"));
  const homeDir = join(stageDir, ".home");
  const filesDir = join(stageDir, "src");
  await mkdir(homeDir, { recursive: true });
  await mkdir(filesDir, { recursive: true });

  try {
    for (const rel of uiPaths) {
      const text = files[rel];
      if (typeof text !== "string") continue;
      const dest = join(filesDir, rel);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, text, "utf8");
    }

    const res = await runProcess(
      bin,
      ["detect", "--json", "--no-config", "--no-design-system", "--no-advisory", filesDir],
      {
        timeoutMs: 30000,
        allowedExitCodes: [0, 2],
        env: { ...process.env, HOME: homeDir, IMPECCABLE_HOME: join(homeDir, ".impeccable") },
      }
    );

    if (!res.ok) {
      return {
        scannerRun: {
          tool: "impeccable",
          version,
          status: SCANNER_STATUS.FAILED,
          durationMs: res.durationMs,
          findingsCount: 0,
          error: res.errorMessage || res.stderr.slice(0, 200),
        },
        evidence: [],
      };
    }

    let parsed = [];
    try {
      const json = JSON.parse(res.stdout);
      if (Array.isArray(json)) parsed = json;
    } catch {
      parsed = [];
    }

    // Deduplicate identical (antipattern, relPath, snippet)
    const unique = [];
    const seen = new Set();
    for (const raw of parsed) {
      const rel = normalizeRepoPath(relative(filesDir, String(raw.file || "")));
      if (!rel || rel.startsWith("..")) continue;
      const key = `${raw.antipattern}|${rel}|${raw.snippet || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push({ ...raw, rel });
    }

    const slopRulesPresent = new Set(
      unique.filter((r) => AI_SLOP_RULES.has(r.antipattern) || r.antipattern === "overused-font").map((r) => r.antipattern)
    );
    const interfacePurpose = profile?.interfacePurpose || "web-app-workspace";
    const evidence = [];

    for (const raw of unique.slice(0, 100)) {
      const calibrated = classifyImpeccableFinding(raw, interfacePurpose, slopRulesPresent.size);
      const lineNum = Number.isFinite(raw.line) && raw.line > 0 ? raw.line : 1;
      evidence.push(
        makeEvidenceItem({
          tool: { name: "impeccable", version },
          ruleId: raw.antipattern || "impeccable-pattern",
          dimension: DIMENSIONS.INTERFACE_DESIGN,
          commitSha,
          path: raw.rel,
          startLine: lineNum,
          fileRole: profile?.fileRoles?.[raw.rel] || "production",
          classification: calibrated.classification,
          severity: calibrated.severity,
          confidence: "medium",
          title: `${raw.name || raw.antipattern}`,
          summary: `${raw.description || raw.name}${raw.snippet ? ` (Observed in source: ${raw.snippet})` : ""} Detected by static source inspection.`,
          evidence: {
            snippet: raw.snippet || null,
            detail: raw.description || null,
            design: {
              interfacePurpose,
              sourceOnly: true,
              patternKind: raw.category || "design",
            },
            consequence: calibrated.consequence,
            recommendedAction: calibrated.action,
            verificationCriteria: [
              "Inspect the rendered interface at desktop (1280px) and mobile (390px) widths.",
              "Verify contrast, hierarchy, and visual clarity without breaking functional controls.",
            ],
          },
          triage:
            calibrated.classification === CLASSIFICATIONS.OBSERVATION
              ? { status: "downgraded", reason: "Standard UI typeface on a functional workspace without compounding template patterns." }
              : undefined,
        })
      );
    }

    return {
      scannerRun: {
        tool: "impeccable",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
        attribution: "Impeccable static UI detector (Apache-2.0)",
      },
      evidence,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}
