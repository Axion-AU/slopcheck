/* Impeccable (Apache-2.0) deterministic UI anti-pattern & quality scanner adapter.
 *
 * Integrates the published Impeccable detector through its own CLI:
 *   - source mode: `impeccable detect --json <staged files>` (all catalogue rules,
 *     advisories included; static parser normalization for CSS clamp() only);
 *   - browser mode: `impeccable detect --json --viewport <WxH> <url>` for rendered
 *     checks (local files are passed as file:// URLs, shipping pages as live URLs).
 *
 * Findings are calibrated against the repository's interfacePurpose without
 * dropping advisory rules or rewriting Impeccable's rule ids.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
  // Design-slop taxonomy v1 (2026-12-14): eyebrow/kicker chips and italic-serif
  // display headlines are recognisable AI conventions (docs/design-slop-taxonomy.md).
  "hero-eyebrow-chip",
  "kicker-above-heading",
  "italic-serif-display",
  "numbered-section-labels",
  "oversized-h1",
]);

const DESIGN_CONVENTION_RULES = new Set([
  "hero-eyebrow-chip",
  "kicker-above-heading",
  "italic-serif-display",
  "numbered-section-labels",
  "oversized-h1",
]);

const STATIC_VIEWPORT = { width: 1280, height: 800 };
const DEFAULT_BROWSER_VIEWPORTS = ["1280x800", "390x844"];

function cssLengthToPx(value) {
  const match = String(value || "").trim().match(/^(-?\d*\.?\d+)(px|rem|em|vw|vh|vmin|vmax)?$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = String(match[2] || "px").toLowerCase();
  if (!Number.isFinite(amount)) return null;
  if (unit === "px") return amount;
  if (unit === "rem" || unit === "em") return amount * 16;
  if (unit === "vw") return (amount * STATIC_VIEWPORT.width) / 100;
  if (unit === "vh") return (amount * STATIC_VIEWPORT.height) / 100;
  if (unit === "vmin") return (amount * Math.min(STATIC_VIEWPORT.width, STATIC_VIEWPORT.height)) / 100;
  if (unit === "vmax") return (amount * Math.max(STATIC_VIEWPORT.width, STATIC_VIEWPORT.height)) / 100;
  return null;
}

/**
 * Impeccable's static parser does not evaluate CSS clamp(), so a hero headline
 * sized through clamp() is invisible to its oversized-h1 rule in source mode.
 * Resolve font-size clamp() values at the default 1280x800 desktop viewport
 * before staging files for the scanner. Only font-size declarations are touched
 * and no newlines are added or removed, so reported line numbers stay exact.
 * Browser mode evaluates the real computed style and does not need this shim.
 */
export function resolveClampFontSizes(text) {
  return String(text).replace(
    /(font-size\s*:\s*)clamp\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*,\s*([^()]+?)\s*\)/gi,
    (whole, prefix, minValue, preferredValue, maxValue) => {
      const min = cssLengthToPx(minValue);
      const preferred = cssLengthToPx(preferredValue);
      const max = cssLengthToPx(maxValue);
      if (min === null || preferred === null || max === null) {
        return max === null ? whole : `${prefix}${maxValue.trim()}`;
      }
      const resolved = Math.min(Math.max(preferred, min), max);
      return `${prefix}${Math.round(resolved * 100) / 100}px`;
    }
  );
}

function isImpeccableLauncher(path) {
  try {
    if (!existsSync(path)) return false;
    const head = readFileSync(path, "utf8").slice(0, 400);
    return head.includes("Impeccable launcher");
  } catch { return false; }
}

function engineSiblingOfLauncher(launcherPath) {
  const dir = dirname(launcherPath);
  const plat = process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const candidates = [
    join(dir, "bin", `${plat}-${arch}`, plat === "windows" ? "impeccable.exe" : "impeccable"),
    join(process.env.HOME || "", ".impeccable", "bin"),
  ];
  for (const c of candidates.slice(0, 1)) if (existsSync(c)) return c;
  try {
    const cacheRoot = candidates[1];
    const versions = readdirSync(cacheRoot).sort().reverse();
    for (const v of versions) {
      const bin = join(cacheRoot, v, plat === "windows" ? "impeccable.exe" : "impeccable");
      if (existsSync(bin)) return bin;
    }
  } catch { /* fall through */ }
  return null;
}

export function resolveImpeccableBin() {
  const fromEnv = process.env.IMPECCABLE_BIN;
  if (fromEnv) {
    if (isImpeccableLauncher(fromEnv)) {
      const engine = engineSiblingOfLauncher(fromEnv);
      if (engine) return engine;
    }
    return fromEnv;
  }
  const onPath = resolveBin("impeccable");
  if (isImpeccableLauncher(onPath)) {
    const engine = engineSiblingOfLauncher(onPath);
    if (engine) return engine;
  }
  // Home cache: ~/.impeccable/bin/<version>/impeccable (newest first). This is
  // where the launcher caches verified engines; scanning it keeps the adapter
  // working when neither env nor PATH provides a binary (local pipeline use).
  try {
    const cacheRoot = join(process.env.HOME || "", ".impeccable", "bin");
    for (const v of readdirSync(cacheRoot).sort().reverse()) {
      const bin = join(cacheRoot, v, process.platform === "win32" ? "impeccable.exe" : "impeccable");
      if (existsSync(bin)) return bin;
    }
  } catch { /* fall through to bare name */ }
  return onPath;
}

/** Read Impeccable's own published rule catalogue (rule id, category, severity, advisory, scopes). */
export async function getImpeccableCatalogue(bin = resolveImpeccableBin()) {
  const res = await runProcess(bin, ["detect", "--json", "--list-rules"], {
    timeoutMs: 10000,
    allowedExitCodes: [0],
  });
  if (!res.ok) return { status: SCANNER_STATUS.UNAVAILABLE, error: res.errorMessage || res.stderr.slice(0, 200), rules: [] };
  try {
    const rules = JSON.parse(res.stdout);
    return { status: SCANNER_STATUS.OK, rules: Array.isArray(rules) ? rules : [] };
  } catch {
    return { status: SCANNER_STATUS.UNAVAILABLE, error: "impeccable rule catalogue was not valid JSON", rules: [] };
  }
}

function classifyImpeccableFinding(raw, interfacePurpose, coOccurringSlopCount) {
  const rule = String(raw.antipattern || "unknown");
  const category = String(raw.category || "");
  const isQuality = category === "quality" || QUALITY_RULES.has(rule);
  if (isQuality) {
    const severity = raw.severity === "error" ? "high" : raw.advisory ? "low" : "medium";
    return {
      classification: CLASSIFICATIONS.INFERRED_RISK,
      severity,
      consequence: "Visitors with low vision, keyboard navigation, or mobile devices may struggle to read or operate this interface.",
      action: "Inspect the rendered component in a browser and adjust contrast, text sizing, spacing, or semantic labels.",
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

  const isSlop = category === "slop" || AI_SLOP_RULES.has(rule);
  const isDesignConvention = DESIGN_CONVENTION_RULES.has(rule);
  if (isSlop && (coOccurringSlopCount >= 2 || interfacePurpose === "marketing-landing" || isDesignConvention)) {
    return {
      classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
      severity: "low",
      consequence: "Generic visual patterns make the product look templated and distract from primary user tasks.",
      action: "Remove the anti-pattern and let hierarchy, spacing, and typography carry the design.",
    };
  }

  return {
    classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
    severity: "low",
    consequence: "Visual polish could feel templated compared with purposeful typography and colour choices.",
    action: "Review whether this visual treatment serves the user or can be simplified.",
  };
}

function parseDetectJson(stdout) {
  try {
    const json = JSON.parse(stdout);
    return Array.isArray(json) ? json : [];
  } catch {
    return [];
  }
}

function processFailureReason(res, fallback) {
  const stderr = String(res?.stderr || "").trim();
  const stdout = String(res?.stdout || "").trim();
  const message = String(res?.errorMessage || "").trim();
  const detail = stderr || message || stdout || fallback || `impeccable exited with code ${res?.exitCode ?? "unknown"}`;
  return detail.slice(0, 4000);
}

function buildImpeccableEvidence({
  parsed,
  pathFor,
  profile,
  version,
  commitSha,
  mode,
  viewport = null,
  targetUrl = null,
  scannerVersionAttribution = null,
}) {
  const unique = [];
  const seen = new Set();
  for (const raw of parsed) {
    const realPath = pathFor(raw);
    if (!realPath || String(realPath).startsWith("..")) continue;
    const key = `${raw.antipattern}|${realPath}|${raw.snippet || ""}|${mode}|${viewport || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ ...raw, __path: realPath });
  }

  const slopRulesPresent = new Set(
    unique
      .filter((r) => String(r.category || "") === "slop" || AI_SLOP_RULES.has(r.antipattern) || r.antipattern === "overused-font")
      .map((r) => r.antipattern)
  );
  const interfacePurpose = profile?.interfacePurpose || "web-app-workspace";
  const evidence = [];

  for (const raw of unique.slice(0, 100)) {
    const calibrated = classifyImpeccableFinding(raw, interfacePurpose, slopRulesPresent.size);
    const lineNum = Number.isFinite(raw.line) && raw.line > 0 ? raw.line : 1;
    const fileRole = profile?.fileRoles?.[raw.__path] || "production";
    const snippet = raw.snippet || null;
    const location = mode === "browser" && raw.selector ? ` (selector: ${raw.selector})` : "";
    evidence.push(
      makeEvidenceItem({
        tool: { name: "impeccable", version },
        ruleId: raw.antipattern || "impeccable-pattern",
        dimension: DIMENSIONS.INTERFACE_DESIGN,
        commitSha,
        path: raw.__path,
        startLine: lineNum,
        fileRole,
        classification: calibrated.classification,
        severity: calibrated.severity,
        confidence: "medium",
        title: `${raw.name || raw.antipattern}`,
        summary: `${raw.description || raw.name}${snippet ? ` (Observed: ${snippet})` : ""}${location} Detected by Impeccable ${mode === "browser" ? `browser check at ${viewport}` : "static source check"}.`,
        evidence: {
          snippet,
          detail: raw.description || null,
          design: {
            interfacePurpose,
            sourceOnly: mode !== "browser",
            patternKind: raw.category || "design",
            impeccable: {
              mode,
              viewport,
              targetUrl,
              category: raw.category || null,
              severity: raw.severity || null,
              advisory: Boolean(raw.advisory),
              selector: raw.selector || null,
              attribution: scannerVersionAttribution,
            },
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
  return evidence;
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
      await writeFile(dest, resolveClampFontSizes(text), "utf8");
    }

    const res = await runProcess(
      bin,
      ["detect", "--json", "--no-config", "--no-design-system", filesDir],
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
          exitCode: res.exitCode,
          error: processFailureReason(res),
        },
        evidence: [],
      };
    }

    const parsed = parseDetectJson(res.stdout);
    const evidence = buildImpeccableEvidence({
      parsed,
      pathFor: (raw) => {
        const rel = normalizeRepoPath(relative(filesDir, String(raw.file || "")));
        return !rel || rel.startsWith("..") ? null : rel;
      },
      profile,
      version,
      commitSha,
      mode: "source",
    });

    return {
      scannerRun: {
        tool: "impeccable",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
        ruleCatalogue: "all published rules (advisories included)",
        attribution: "Impeccable static UI detector (Apache-2.0)",
      },
      evidence,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

/**
 * Run Impeccable's rendered browser checks at explicit viewports.
 * targets: [{ path, url }] where url is http(s):// or file://.
 */
export async function runImpeccableBrowserScanner({
  targets = [],
  profile,
  commitSha = "default-branch",
  viewports = DEFAULT_BROWSER_VIEWPORTS,
  timeoutMs = 120000,
  retries = 1,
}) {
  const appCheck = profile?.applicableChecks?.impeccable;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "impeccable-browser",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
      runs: [],
    };
  }

  const bin = resolveImpeccableBin();
  const version = await probeVersion(bin, ["--version"]);
  if (!version) {
    return {
      scannerRun: {
        tool: "impeccable-browser",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "impeccable binary not installed on host",
      },
      evidence: [],
      runs: [],
    };
  }

  const normalizedTargets = [];
  for (const target of targets) {
    if (typeof target === "string" && target.trim()) {
      const value = target.trim();
      normalizedTargets.push({
        path: value,
        url: /^[a-z]+:\/\//i.test(value) ? value : pathToFileURL(resolve(value)).href,
      });
    } else if (target && target.url) {
      normalizedTargets.push({ path: target.path || target.url, url: target.url });
    }
  }
  const cleanViewports = (Array.isArray(viewports) ? viewports : String(viewports).split(","))
    .map((v) => String(v).trim())
    .filter((v) => /^\d+x\d+$/.test(v));

  if (normalizedTargets.length === 0 || cleanViewports.length === 0) {
    return {
      scannerRun: {
        tool: "impeccable-browser",
        version,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No browser targets or viewports supplied",
      },
      evidence: [],
      runs: [],
    };
  }

  const evidence = [];
  const runs = [];
  let totalDuration = 0;
  let findingsCount = 0;
  // Chrome's Unix sockets and Playwright's profile live under TMPDIR; paths
  // beyond the Unix socket limit (~108 bytes) make Chrome fail to launch even
  // when the Chrome binary itself works. Keep browser scratch paths short.
  const shortTempBase = existsSync("/tmp") ? "/tmp" : tmpdir();
  const stageDir = await mkdtemp(join(shortTempBase, "scb-"));
  const homeDir = join(stageDir, ".home");
  const chromeTmpDir = join(stageDir, "tmp");
  await mkdir(homeDir, { recursive: true });
  await mkdir(chromeTmpDir, { recursive: true });
  // The Linux Chrome launcher (/usr/bin/google-chrome) is a bash wrapper that
  // needs coreutils on PATH (readlink, dirname, mkdir, touch, cat). A clean
  // daemon shell can have a minimal PATH even though the browser is installed,
  // so ensure the standard system directories are present without dropping any
  // caller-provided entries.
  const browserPath = String(process.env.PATH || "").split(":").filter(Boolean);
  for (const dir of ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"]) {
    if (!browserPath.includes(dir)) browserPath.push(dir);
  }
  const browserEnv = {
    ...process.env,
    PATH: browserPath.join(":"),
    HOME: homeDir,
    IMPECCABLE_HOME: join(homeDir, ".impeccable"),
    TMPDIR: chromeTmpDir,
    TMP: chromeTmpDir,
    TEMP: chromeTmpDir,
  };

  try {
    for (const target of normalizedTargets) {
      for (const viewport of cleanViewports) {
        let res = null;
        let attempts = 0;
        const maxAttempts = Math.max(1, 1 + Math.max(0, Number(retries) || 0));
        while (attempts < maxAttempts) {
          attempts += 1;
          res = await runProcess(
            bin,
            ["detect", "--json", "--no-config", "--no-design-system", "--viewport", viewport, target.url],
            { timeoutMs, allowedExitCodes: [0, 2], env: browserEnv }
          );
          totalDuration += res.durationMs;
          if (res.ok) break;
          if (attempts < maxAttempts) await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
        }
        const parsed = res.ok ? parseDetectJson(res.stdout) : [];
        const runEvidence = res.ok
          ? buildImpeccableEvidence({
              parsed,
              pathFor: () => target.path,
              profile,
              version,
              commitSha,
              mode: "browser",
              viewport,
              targetUrl: target.url,
            })
          : [];
        const runError = res.ok ? null : processFailureReason(res);
        runs.push({
          path: target.path,
          url: target.url,
          viewport,
          status: res.ok ? "ok" : "failed",
          attempts,
          exitCode: res.exitCode,
          durationMs: res.durationMs,
          findingsCount: runEvidence.length,
          error: runError,
        });
        evidence.push(...runEvidence);
        findingsCount += runEvidence.length;
      }
    }
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }

  const failed = runs.filter((r) => r.status !== "ok");
  const status = failed.length === 0
    ? SCANNER_STATUS.OK
    : failed.length === runs.length
      ? SCANNER_STATUS.FAILED
      : SCANNER_STATUS.PARTIAL;
  const failures = failed.map((r) => ({
    path: r.path,
    viewport: r.viewport,
    exitCode: r.exitCode,
    error: r.error,
  }));

  return {
    scannerRun: {
      tool: "impeccable-browser",
      version,
      status,
      durationMs: totalDuration,
      findingsCount,
      viewports: cleanViewports,
      targets: normalizedTargets.length,
      attribution: "Impeccable browser UI detector (Apache-2.0)",
      ...(failures.length > 0
        ? {
            error: failures.map((f) => `${f.path}@${f.viewport}: ${f.error}`).join("; ").slice(0, 1200),
            failures,
          }
        : {}),
    },
    evidence,
    runs,
  };
}
