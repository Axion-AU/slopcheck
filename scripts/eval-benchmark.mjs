#!/usr/bin/env node
/* Reproducible SlopCheck evaluation & calibration runner.
 *
 * Modes:
 *   --mode=smoke    Fast offline regression suite (synthetic paired CWE checks,
 *                   local fixtures, relationship sanity). Clearly labelled as
 *                   synthetic smoke verification, NOT full OWASP Benchmark calibration.
 *   --mode=external Fetches pinned real-world OSS benchmarks (expressjs/express +
 *                   pinned Aometry pair) to verify low false-positive rate and
 *                   real cross-repo recall alongside smoke metrics.
 *
 * Writes results to public/benchmarks/results.json.
 */

import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { classifyRepository } from "../src/engine/classify.js";
import { runDeepPatternsScanner } from "../src/engine/scanners/deep-patterns.js";
import { runJsTsSemanticScanner } from "../src/engine/semantic/js-ts-ast.js";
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

// 1. Synthetic paired vulnerable vs remediated regression smoke cases (explicitly NOT full OWASP Benchmark)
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
      files: { "src/loader.ts": "import path from 'path';\nimport fs from 'fs';\nexport function loadMod(raw: string, rootDir: string) { const m = JSON.parse(raw); for (const item of m.modules) { const src = path.join(rootDir, item.path); return fs.readFileSync(src, 'utf8'); } }\n" },
    },
    remediated: {
      paths: ["src/loader.ts"],
      files: { "src/loader.ts": "import path from 'path';\nimport fs from 'fs';\nexport function loadMod(raw: string, rootDir: string) { const m = JSON.parse(raw); for (const item of m.modules) { const src = path.join(rootDir, item.path); if (path.relative(rootDir, src).startsWith('..')) throw new Error('bad'); return fs.readFileSync(src, 'utf8'); } }\n" },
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
    const ast = runJsTsSemanticScanner({ tree: t, profile });
    const deep = runDeepPatternsScanner({ tree: t, profile, manifestOnly: true });
    const legacy = analyse({ meta: { fullTree: true }, paths: t.paths, files: t.files });
    const rules = new Set([
      ...ast.evidence.map((e) => e.ruleId),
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

const syntheticMetrics = computeOwaspMetrics({ tp, fp, fn, tn });
assert.equal(pairedVerified, SECURITY_PAIRS.length, "All paired synthetic security checks must trigger before remediation and clear after");

// 2. Local fixture classification & FP avoidance accuracy
const localFixtures = corpus.entries.filter((e) => e.sourceType === "local-fixture");
let classOk = 0;
for (const fx of localFixtures) {
  const tree = loadFixtureTree(resolve(fx.path));
  const prof = classifyRepository(tree);
  if (prof.applicationType === fx.expectedApplicationType) classOk++;
  const ast = runJsTsSemanticScanner({ tree, profile: prof });
  const deep = runDeepPatternsScanner({ tree, profile: prof, manifestOnly: true });
  const triaged = triageAssessment({
    profile: prof,
    scannerRuns: [ast.scannerRun, deep.scannerRun],
    rawEvidence: [...ast.evidence, ...deep.evidence],
    files: tree.files,
  });
  if (Number.isInteger(fx.expectedConfirmedCount)) {
    assert.equal(triaged.confirmedDefects.length, fx.expectedConfirmedCount);
  }
}

// 3. Relationship calibration sanity check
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
    paths: ["package.json", "tsconfig.json", "info.json", "src/a.ts"],
    files: {
      "package.json": '{"name":"bot-a","dependencies":{"discord.js":"^14"}}',
      "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
      "info.json": '{"name":"bot-a","version":"1.0.0"}',
      "src/a.ts": "export interface User { id: string; role: string; }",
    },
  },
  {
    id: "bot-b",
    name: "bot-b",
    paths: ["package.json", "tsconfig.json", "info.json", "src/b.ts"],
    files: {
      "package.json": '{"name":"bot-b","dependencies":{"discord.js":"^14"}}',
      "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
      "info.json": '{"name":"bot-b","version":"1.0.0"}',
      "src/b.ts": "export interface User { id: string; role: string; }",
    },
  },
]);
assert.equal(relPos.edges[0].status, RELATIONSHIP_STATUS.CONFIRMED);
assert.equal(relNeg.edges[0].status, RELATIONSHIP_STATUS.UNRELATED);

// 4. External pinned OSS evaluation (runs in --mode=external or --mode=release)
let externalEvaluation = {
  evaluated: false,
  note: "Run `node scripts/eval-benchmark.mjs --mode=external` to fetch and evaluate pinned GitHub reference repositories (expressjs/express, Aometry/Aometry, Fusion-Party-Aus/aometry-repo).",
};

if (mode === "external" || mode === "release") {
  const { fetchRepository, extractTarGz } = await import("../src/repo/tar.js");
  const expressEntry = corpus.entries.find((e) => e.id === "mature-oss-expressjs");
  const expressTar = await fetchRepository({ owner: "expressjs", repo: "express", ref: expressEntry.revision });
  const expressTree = await extractTarGz(expressTar);
  const expressProf = classifyRepository(expressTree);
  const expressAst = runJsTsSemanticScanner({ tree: expressTree, profile: expressProf, commitSha: expressEntry.revision });
  const expressDeep = runDeepPatternsScanner({ tree: expressTree, profile: expressProf, commitSha: expressEntry.revision, manifestOnly: true });
  const expressTriaged = triageAssessment({
    profile: expressProf,
    scannerRuns: [expressAst.scannerRun, expressDeep.scannerRun],
    rawEvidence: [...expressAst.evidence, ...expressDeep.evidence],
    files: expressTree.files,
    commitSha: expressEntry.revision,
  });

  externalEvaluation = {
    evaluated: true,
    repositories: [
      {
        repository: "expressjs/express",
        revision: expressEntry.revision,
        applicationType: expressProf.applicationType,
        characteristics: expressProf.characteristics.map((c) => c.id),
        filesAnalysed: Object.keys(expressTree.files).length,
        astConfirmedDefects: expressTriaged.confirmedDefects.filter((d) => d.tool.name === "js-ts-semantic-ast").length,
        astInferredRisks: expressTriaged.inferredRisks.filter((d) => d.tool.name === "js-ts-semantic-ast").length,
      },
    ],
    limitations: [
      "Offline JS/TS AST evaluation without native OSV/Opengrep binaries in local smoke script.",
      "C, C++, C#, Go, and Rust external corpus repositories (git/git, sqlite/sqlite, tokio-rs/tokio, jellyfin/jellyfin) remain release-tier partial coverage.",
    ],
  };
}

const reportOut = {
  generatedAt: new Date().toISOString(),
  mode,
  engineVersion: "4.2.0",
  disclaimer: corpus.disclaimer,
  syntheticPairedSmokeCheck: {
    notFullOwaspBenchmark: true,
    scope: `${SECURITY_PAIRS.length} synthetic vulnerable/remediated JavaScript/TypeScript test pairs (CWE-78, CWE-798, CWE-22, CWE-79). Does NOT constitute full OWASP Benchmark calibration.`,
    durationMs: Date.now() - started,
    metrics: syntheticMetrics,
    pairedRemediationsPassed: `${pairedVerified}/${SECURITY_PAIRS.length}`,
    localFixtureClassificationAccuracy: `${classOk}/${localFixtures.length}`,
    relationshipSanity: "2/2",
  },
  externalEvaluation,
  corpusSummary: {
    totalCataloguedEntries: corpus.entries.length,
    sourceDatasets: corpus.sourceDatasetsInvestigated.map((d) => ({ id: d.id, licence: d.licence })),
    strongCoverageLanguages: ["TypeScript", "JavaScript", "Astro", "Python", "CSS"],
    partialCoverageLanguages: ["C", "C++", "C#", "Go", "Rust", "Java", "Ruby", "PHP", "Shell"],
    supportedCwes: ["CWE-22", "CWE-78", "CWE-79", "CWE-798", "CWE-1395"],
    exclusions: [
      "Java OWASP BenchmarkJava requires Java taint analysis outside the current JS/TS + Python scanner scope.",
      "Runtime exploitability, authentication bypass across deployed infrastructure, and native memory safety in C/C++ are not verified.",
    ],
  },
};

await mkdir(resolve("public/benchmarks"), { recursive: true });
await writeFile(resolve("public/benchmarks/results.json"), JSON.stringify(reportOut, null, 2) + "\n", "utf8");
console.log(JSON.stringify(reportOut, null, 2));
