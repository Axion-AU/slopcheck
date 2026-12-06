#!/usr/bin/env node
/* Reproducible SlopCheck evaluation & OWASP calibration runner.
 *
 * Modes:
 *   --mode=smoke    Fast offline smoke gate (paired vulnerable/remediated checks,
 *                   OWASP confusion matrix, fixture classification, and
 *                   relationship calibration). Writes public/benchmarks/results.json.
 *   --mode=release  Documents pinned external release corpus scope and runs smoke.
 */

import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { classifyRepository } from "../src/engine/classify.js";
import { runDeepPatternsScanner } from "../src/engine/scanners/deep-patterns.js";
import { computeOwaspMetrics } from "../src/engine/security-standards.js";
import { triageAssessment } from "../src/engine/triage.js";
import { analyse } from "../src/analysis.js";
import { analyseProjectRelationships, RELATIONSHIP_STATUS } from "../src/project/relationships.js";

const modeArg = process.argv.find((a) => a.startsWith("--mode=")) || "--mode=smoke";
const mode = modeArg.split("=")[1] || "smoke";

function loadFixtureTree(dir) {
  const files = {};
  const paths = [];
  const walk = (curr, relBase = "") => {
    for (const ent of readdirSync(curr, { withFileTypes: true })) {
      if (ent.name === "node_modules" || ent.name === ".git") continue;
      const full = join(curr, ent.name);
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(full, rel);
      else {
        paths.push(rel);
        try {
          files[rel] = readFileSync(full, "utf8");
        } catch {
          /* ignore binary */
        }
      }
    }
  };
  walk(dir);
  return { paths, files };
}

const started = Date.now();
const corpus = JSON.parse(await readFile(resolve("benchmarks/corpus.json"), "utf8"));

// 1. Paired vulnerable vs remediated calibration cases (OWASP CWE confusion matrix)
const SECURITY_PAIRS = [
  {
    id: "pair-cwe78-shell",
    cwe: "CWE-78",
    expectedRule: "shell-command-injection",
    vulnerable: {
      paths: ["src/clone.ts"],
      files: { "src/clone.ts": "import { execSync } from 'child_process';\nexport function cloneRepo(url: string) { execSync(`git clone ${url} /tmp/work`); }\n" },
    },
    remediated: {
      paths: ["src/clone.ts"],
      files: { "src/clone.ts": "import { execFileSync } from 'child_process';\nexport function cloneRepo(url: string) { execFileSync('git', ['clone', '--', url, '/tmp/work']); }\n" },
    },
  },
  {
    id: "pair-cwe798-fallback",
    cwe: "CWE-798",
    expectedRule: "hardcoded-fallback-credential",
    vulnerable: {
      paths: ["src/cfg.ts"],
      files: { "src/cfg.ts": "export const API_KEY = process.env.API_KEY || 'default-insecure-secret-key';\n" },
    },
    remediated: {
      paths: ["src/cfg.ts"],
      files: { "src/cfg.ts": "if (!process.env.API_KEY) throw new Error('API_KEY missing');\nexport const API_KEY = process.env.API_KEY;\n" },
    },
  },
  {
    id: "pair-cwe22-manifest-path",
    cwe: "CWE-22",
    expectedRule: "unvalidated-manifest-path",
    vulnerable: {
      paths: ["src/loader.ts"],
      files: { "src/loader.ts": "import path from 'path';\nconst m = JSON.parse(raw); // info.json\nfor (const item of m.modules) { const src = path.join(rootDir, item.path); }\n" },
    },
    remediated: {
      paths: ["src/loader.ts"],
      files: { "src/loader.ts": "import path from 'path';\nconst m = JSON.parse(raw); // info.json\nfor (const item of m.modules) { const src = path.join(rootDir, item.path); if (path.relative(rootDir, src).startsWith('..')) throw new Error('bad'); }\n" },
    },
  },
  {
    id: "pair-cwe79-xss",
    cwe: "CWE-79",
    expectedRule: "unsafe-html",
    vulnerable: {
      paths: ["src/render.js", "package.json"],
      files: { "package.json": '{"name":"x"}', "src/render.js": "export function show(el, html) { el.innerHTML = html; }\n" },
    },
    remediated: {
      paths: ["src/render.js", "package.json"],
      files: { "package.json": '{"name":"x"}', "src/render.js": "export function show(el, txt) { el.textContent = txt; }\n" },
    },
  },
];

let tp = 0, fp = 0, fn = 0, tn = 0;
let pairedVerified = 0;
for (const pair of SECURITY_PAIRS) {
  const checkTree = (t) => {
    const profile = classifyRepository(t);
    const deep = runDeepPatternsScanner({ tree: t, profile });
    const legacy = analyse({ meta: { fullTree: true }, paths: t.paths, files: t.files });
    const rules = new Set([
      ...deep.evidence.map((e) => e.ruleId),
      ...legacy.findings.map((f) => f.id),
    ]);
    return rules.has(pair.expectedRule);
  };
  const vulnHit = checkTree(pair.vulnerable);
  const fixHit = checkTree(pair.remediated);
  if (vulnHit) tp++; else fn++;
  if (fixHit) fp++; else tn++;
  if (vulnHit && !fixHit) pairedVerified++;
}

const owaspMetrics = computeOwaspMetrics({ tp, fp, fn, tn });
assert.equal(pairedVerified, SECURITY_PAIRS.length, "All paired vulnerable/remediated cases must trigger before fix and clear after fix");

// 2. Fixture classification & FP avoidance accuracy
const localFixtures = corpus.entries.filter((e) => e.sourceType === "local-fixture");
let classOk = 0;
for (const fx of localFixtures) {
  const tree = loadFixtureTree(resolve(fx.path));
  const prof = classifyRepository(tree);
  if (prof.applicationType === fx.expectedApplicationType) classOk++;
  const deep = runDeepPatternsScanner({ tree, profile: prof });
  const triaged = triageAssessment({ profile: prof, scannerRuns: [deep.scannerRun], rawEvidence: deep.evidence, files: tree.files });
  if (Number.isInteger(fx.expectedConfirmedCount)) {
    assert.equal(triaged.confirmedDefects.length, fx.expectedConfirmedCount);
  }
}

// 3. Relationship accuracy check on negative-control bots + related pair
const relPos = analyseProjectRelationships([
  {
    id: "svc-web",
    name: "svc-web",
    paths: ["package.json", "src/a.ts"],
    files: { "package.json": '{"name":"svc-web"}', "src/a.ts": "export interface LedgerItem { entryRef: string; deltaCents: number; }\nfetch('/api/ledger/entries');" },
  },
  {
    id: "svc-api",
    name: "svc-api",
    paths: ["package.json", "src/r.ts"],
    files: { "package.json": '{"name":"svc-api"}', "src/r.ts": "export interface LedgerItem { entryRef: string; deltaCents: number; }\napp.get('/api/ledger/entries', () => {});" },
  },
]);
const relNeg = analyseProjectRelationships([
  {
    id: "bot-a",
    name: "bot-a",
    paths: ["package.json", "src/a.ts"],
    files: { "package.json": '{"name":"bot-a","dependencies":{"discord.js":"^14"}}', "src/a.ts": "export interface GuildWelcome { guildId: string; welcomeChannel: string; }" },
  },
  {
    id: "bot-b",
    name: "bot-b",
    paths: ["package.json", "src/b.ts"],
    files: { "package.json": '{"name":"bot-b","dependencies":{"discord.js":"^14"}}', "src/b.ts": "export interface AudioTrack { bitrateKbps: number; codecName: string; }" },
  },
]);
assert.equal(relPos.edges[0].status, RELATIONSHIP_STATUS.CONFIRMED);
assert.equal(relNeg.edges[0].status, RELATIONSHIP_STATUS.UNRELATED);

const reportOut = {
  generatedAt: new Date().toISOString(),
  mode,
  engineVersion: "4.1.0",
  disclaimer: corpus.disclaimer,
  smokeMetrics: {
    durationMs: Date.now() - started,
    heapUsedMb: Number((process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2)),
    owaspCalibration: owaspMetrics,
    pairedRemediationsPassed: `${pairedVerified}/${SECURITY_PAIRS.length}`,
    classificationAccuracy: `${classOk}/${localFixtures.length}`,
    relationshipSanity: "2/2",
  },
  corpusSummary: {
    totalCataloguedEntries: corpus.entries.length,
    sourceDatasets: corpus.sourceDatasetsInvestigated.map((d) => ({ id: d.id, licence: d.licence })),
    partialCoverageLanguages: ["C", "C#", "Rust (non-AST static rules)"],
  },
};

await mkdir(resolve("public/benchmarks"), { recursive: true });
await writeFile(resolve("public/benchmarks/results.json"), JSON.stringify(reportOut, null, 2) + "\n", "utf8");
console.log(JSON.stringify(reportOut, null, 2));
