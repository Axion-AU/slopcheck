#!/usr/bin/env node
/* Local design-scan CLI for Axion's pipeline (and humans).
 * Usage: node scripts/design-scan.mjs <file-or-dir...> [--no-impeccable]
 * Prints JSON: { tool, files, findings: [{ruleId, source, path, line,
 * classification, severity, confidence, title}] }
 * Exit 0 always (findings are data); pipeline gate decides. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { classifyRepository } from "../src/engine/classify.js";
import { runUiDesignScanner } from "../src/engine/scanners/ui-design.js";
import { runImpeccableScanner } from "../src/engine/scanners/impeccable.js";

const args = process.argv.slice(2).filter((a) => a !== "--no-impeccable");
const noImp = process.argv.includes("--no-impeccable");
if (!args.length) { console.error("usage: design-scan.mjs <file-or-dir...>"); process.exit(2); }

const files = {};
function walk(p, base) {
  const st = statSync(p);
  if (st.isDirectory()) { for (const e of readdirSync(p)) if (e !== "node_modules" && e !== ".git") walk(join(p, e), base); return; }
  if (!/\.(html?|css|scss|sass|less|astro|jsx|tsx|vue|svelte)$/i.test(p)) return;
  files[relative(base, p).replace(/\\/g, "/")] = readFileSync(p, "utf8");
}
const roots = args.map((a) => join(process.cwd(), a));
for (const r of roots) walk(r, statSync(r).isDirectory() ? r : join(r, ".."));
const tree = { paths: Object.keys(files), files };
const profile = classifyRepository(tree);
const trim = (e, source) => ({
  ruleId: e.ruleId, source, path: e.path, line: e.startLine,
  classification: e.classification, severity: e.severity, confidence: e.confidence, title: e.title,
});
const out = { tool: "slopcheck-design-scan", files: tree.paths, findings: [] };
out.findings.push(...runUiDesignScanner({ tree, profile }).evidence.map((e) => trim(e, "ui-design")));
if (!noImp) {
  const res = await runImpeccableScanner({ tree, profile });
  out.impeccableStatus = res.scannerRun.status;
  out.findings.push(...res.evidence.map((e) => trim(e, "impeccable")));
}
console.log(JSON.stringify(out, null, 1));
