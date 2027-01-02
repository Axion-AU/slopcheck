#!/usr/bin/env node
/* Local design acceptance CLI for Axion's pipeline (and humans).
 * Usage: node scripts/design-scan.mjs <file-or-dir...> [--no-impeccable]
 *        [--no-browser] [--no-copywriting] [--viewports 1280x800,390x844] [--gate]
 *
 * Runs the same design and copy scanners as SlopCheck's commercial assessment
 * plus Impeccable's source and rendered browser checks, then evaluates Axion's
 * design acceptance policy.
 * Prints JSON: { tool, files, findings, scanners, impeccableStatus, acceptance }.
 * Exit 0 by default (findings are data); --gate exits 1 when acceptance fails. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { classifyRepository } from "../src/engine/classify.js";
import { evaluateDesignAcceptance } from "../src/engine/design-acceptance.js";
import { runCopywritingStructuralAudit } from "../src/engine/scanners/copywriting-core.js";
import { runUiDesignScanner } from "../src/engine/scanners/ui-design.js";
import { runImpeccableBrowserScanner, runImpeccableScanner } from "../src/engine/scanners/impeccable.js";

const rawArgs = process.argv.slice(2);
const noImp = rawArgs.includes("--no-impeccable");
const noBrowser = rawArgs.includes("--no-browser");
const noCopy = rawArgs.includes("--no-copywriting");
const gate = rawArgs.includes("--gate");
const viewportsArg = rawArgs.includes("--viewports") ? rawArgs[rawArgs.indexOf("--viewports") + 1] : "1280x800,390x844";
const args = rawArgs.filter((a, i) => !a.startsWith("--") && rawArgs[i - 1] !== "--viewports");
if (!args.length) {
  console.error("usage: design-scan.mjs <file-or-dir...> [--no-impeccable] [--no-browser] [--no-copywriting] [--viewports WxH,...] [--gate]");
  process.exit(2);
}

const files = {};
const absByRel = {};
function walk(p, base) {
  const st = statSync(p);
  if (st.isDirectory()) {
    for (const e of readdirSync(p)) {
      if (e === "node_modules" || e === ".git") continue;
      walk(join(p, e), base);
    }
    return;
  }
  if (!/\.(html?|css|scss|sass|less|astro|jsx|tsx|vue|svelte)$/i.test(p)) return;
  const rel = relative(base, p).replace(/\\/g, "/");
  files[rel] = readFileSync(p, "utf8");
  absByRel[rel] = resolve(p);
}
const roots = args.map((a) => resolve(a));
for (const r of roots) walk(r, statSync(r).isDirectory() ? r : join(r, ".."));
const tree = { paths: Object.keys(files), files };
const profile = classifyRepository(tree);

const trimBase = (e, source) => ({
  ruleId: e.ruleId,
  source,
  path: e.path,
  line: e.startLine,
  classification: e.classification,
  severity: e.severity,
  confidence: e.confidence,
  title: e.title,
});
const trimUi = (e) => trimBase(e, "ui-design");
const trimCopy = (e) => trimBase(e, "copywriting-audit");
const trimImp = (e) => {
  const imp = e.evidence?.design?.impeccable || {};
  return {
    ...trimBase(e, "impeccable"),
    mode: imp.mode || "source",
    viewport: imp.viewport || null,
    category: imp.category || null,
    advisory: Boolean(imp.advisory),
    selector: imp.selector || null,
    snippet: e.evidence?.snippet || null,
  };
};

const out = { tool: "slopcheck-design-scan", files: tree.paths, findings: [] };
const uiRes = runUiDesignScanner({ tree, profile });
out.findings.push(...uiRes.evidence.map(trimUi));

let copyRes = null;
if (!noCopy) {
  copyRes = runCopywritingStructuralAudit({ tree, profile });
  out.findings.push(...copyRes.evidence.map(trimCopy));
}

let impRes = null;
let impBrowserRes = null;
if (!noImp) {
  impRes = await runImpeccableScanner({ tree, profile });
  out.findings.push(...impRes.evidence.map(trimImp));

  if (!noBrowser) {
    const targets = tree.paths
      .filter((p) => /\.(?:html?|astro|jsx|tsx|vue|svelte)$/i.test(p) && absByRel[p])
      .map((p) => ({ path: p, url: pathToFileURL(absByRel[p]).href }));
    impBrowserRes = await runImpeccableBrowserScanner({
      targets,
      profile,
      viewports: String(viewportsArg || "").split(",").map((v) => v.trim()).filter(Boolean),
    });
    out.findings.push(...impBrowserRes.evidence.map(trimImp));
  }

  const sourceStatus = impRes.scannerRun.status;
  const browserStatus = impBrowserRes?.scannerRun.status;
  const statuses = [sourceStatus, ...(impBrowserRes ? [browserStatus] : [])];
  out.impeccableStatus = statuses.every((s) => s === "ok")
    ? "ok"
    : statuses.includes("failed")
      ? "failed"
      : statuses.includes("unavailable")
        ? "unavailable"
        : statuses.includes("partial")
          ? "partial"
          : statuses[0];
}
out.scanners = {
  uiDesign: uiRes.scannerRun,
  copywritingAudit: copyRes ? copyRes.scannerRun : null,
  impeccable: impRes ? impRes.scannerRun : null,
  impeccableBrowser: impBrowserRes ? impBrowserRes.scannerRun : null,
};

const requestedScanners = [
  { id: "uiDesign", ...uiRes.scannerRun },
  ...(copyRes ? [{ id: "copywritingAudit", ...copyRes.scannerRun }] : []),
  ...(impRes ? [{ id: "impeccable", ...impRes.scannerRun }] : []),
  ...(impBrowserRes ? [{ id: "impeccableBrowser", ...impBrowserRes.scannerRun }] : []),
];
const acceptance = evaluateDesignAcceptance(out.findings, { scanners: requestedScanners });
for (const { finding, reason } of acceptance.failures) {
  finding.hardFailure = true;
  finding.failureReason = reason;
}
out.acceptance = {
  verdict: acceptance.verdict,
  hardFailureCount: acceptance.hardFailureCount,
  findingFailureCount: acceptance.findingFailureCount,
  scannerFailureCount: acceptance.scannerFailureCount,
  reasons: acceptance.reasons,
  failedRules: acceptance.failedRules,
  scannerFailures: acceptance.scannerFailures,
};

console.log(JSON.stringify(out, null, 1));
if (gate && acceptance.verdict !== "pass") process.exit(1);
