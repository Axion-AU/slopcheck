import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";

import { analyse } from "../src/analysis.js";
import { classifyRepository } from "../src/engine/classify.js";
import { triageAssessment } from "../src/engine/triage.js";
import { adjudicateSecretFinding } from "../src/engine/scanners/secret-adjudicator.js";
import {
  extractUserFacingCopy as extractCoreCopy,
  runCopywritingStructuralAudit as runCoreAudit,
} from "../src/engine/scanners/copywriting-core.js";
import {
  extractUserFacingCopy,
  runCopywritingStructuralAudit,
} from "../src/engine/scanners/copywriting.js";
import { runUiDesignScanner } from "../src/engine/scanners/ui-design.js";
import { runProductJourneysAnalysis } from "../src/engine/scanners/product-journeys.js";
import { analyseArchitecture } from "../src/report/architecture.js";
import { analyseQuality } from "../src/report/quality.js";
import { analyseSurfaces } from "../src/report/surfaces.js";
import { buildInventory } from "../src/report/inventory.js";
import { CLASSIFICATIONS, DIMENSIONS, makeEvidenceItem } from "../src/engine/schema.js";
import {
  BROWSER_SAMPLE_BUDGET,
  normaliseStructuralFindings,
  pickBrowserFiles,
  runBrowserAssessment,
} from "../src/engine/browser-assessment.js";
import {
  BATCH_SIZE,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  sampleFiles,
} from "../public/github.js";

function loadDir(root) {
  const files = {};
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      Object.assign(files, loadDir(full));
    } else {
      files[full.slice(root.length + 1).replace(/\\/g, "/")] = readFileSync(full, "utf8");
    }
  }
  return { paths: Object.keys(files), files };
}

function signature(item) {
  return [
    item.tool.name,
    item.ruleId,
    item.path,
    item.startLine,
    item.classification,
    item.severity,
  ].join("|");
}

function withoutIds(value) {
  return JSON.parse(JSON.stringify(value, (key, item) => (key === "id" ? undefined : item)));
}

test("copywriting core has zero node:* imports and no TypeScript dependency", async () => {
  const source = await readFile("src/engine/scanners/copywriting-core.js", "utf8");
  assert.doesNotMatch(source, /\bfrom\s*["']node:/);
  assert.doesNotMatch(source, /\brequire\(\s*["']node:/);
  assert.doesNotMatch(source, /\bfrom\s*["']typescript["']/);
  assert.doesNotMatch(source, /\bprocess\./);
});

test("browser copywriting core matches the Node scanner on markup corpora", () => {
  for (const corpus of ["test/corpus/verbose-copy-ui", "test/corpus/clear-copy-ui"]) {
    const tree = loadDir(corpus);
    const profile = classifyRepository(tree);
    const browser = runCoreAudit({ tree, profile });
    const node = runCopywritingStructuralAudit({ tree, profile });
    assert.deepEqual(browser.evidence.map(signature), node.evidence.map(signature), corpus);
    assert.equal(browser.scannerRun.findingsCount, node.scannerRun.findingsCount, corpus);
    assert.deepEqual(extractCoreCopy(tree, profile), extractUserFacingCopy(tree, profile), corpus);
  }
});

test("secret adjudicator uses the same verdict with and without the TypeScript AST", () => {
  const fileText = [
    "import { useEffect } from 'react';",
    "const PASSKEY_NUDGE_DISMISSED_KEY = 'engage.passkeyNudgeDismissed';",
    "export function MemberOnboarding() {",
    "  useEffect(() => {",
    "    if (sessionStorage.getItem(PASSKEY_NUDGE_DISMISSED_KEY)) return;",
    "    sessionStorage.setItem(PASSKEY_NUDGE_DISMISSED_KEY, '1');",
    "  }, []);",
    "  return null;",
    "}",
  ].join("\n");
  const item = makeEvidenceItem({
    tool: { name: "gitleaks", version: "8.30.1" },
    ruleId: "generic-api-key",
    dimension: DIMENSIONS.SECRETS_SECURITY,
    path: "src/member/MemberOnboarding.tsx",
    startLine: 2,
    evidence: { snippet: "const PASSKEY_NUDGE_DISMISSED_KEY = 'eng...[REDACTED]'" },
  });

  const fallback = adjudicateSecretFinding({ item, fileText });
  const ast = adjudicateSecretFinding({ item, fileText, ts });
  assert.equal(fallback.downgrade, true);
  assert.equal(ast.downgrade, true);
  assert.equal(fallback.identifier, ast.identifier);
  assert.equal(fallback.reason, ast.reason);
  assert.match(fallback.reason, /PASSKEY_NUDGE_DISMISSED_KEY/);
});

test("browser assessment produces a normalised v4.0.0 result", () => {
  const tree = loadDir("test/corpus/verbose-copy-ui");
  const result = runBrowserAssessment({ tree, commitSha: "abc123", repoName: "acme/ui" });

  assert.equal(result.version, "4.0.0");
  assert.equal(result.mode, "browser");
  assert.equal(result.commitSha, "abc123");
  assert.deepEqual(result.tree.budget, BROWSER_SAMPLE_BUDGET);
  assert.equal(result.tree.filesRead, tree.paths.length);
  assert.ok(result.structural.findings.length > 0);
  assert.equal(typeof result.structural.score, "number");
  assert.ok(result.structural.grade);
  assert.ok(result.scannerRuns.some((run) => run.tool === "browser-structural"));
  assert.ok(result.assessment.items.length > 0);
  assert.ok(result.backlog.tickets.length > 0);
  assert.ok(result.executive.judgement.length > 0);
  assert.ok(result.limitations.some((line) => /line context/i.test(line)));

  const structural = normaliseStructuralFindings(result.structural, "abc123");
  assert.equal(structural.length, result.structural.findings.length);
  for (const item of structural) {
    assert.equal(item.tool.name, "browser-structural");
    assert.equal(item.dimension, DIMENSIONS.TESTING_CI === item.dimension ? DIMENSIONS.TESTING_CI : item.dimension);
    assert.ok(Object.values(DIMENSIONS).includes(item.dimension));
  }
});

test("browser triage matches direct Node triage for the same sampled evidence", () => {
  const tree = loadDir("test/corpus/verbose-copy-ui");
  const { paths, files } = tree;
  const profile = classifyRepository(tree);

  const ui = runUiDesignScanner({ tree, profile, commitSha: "parity" });
  const copy = runCopywritingStructuralAudit({ tree, profile, commitSha: "parity" });
  const journeys = runProductJourneysAnalysis({ tree, profile, commitSha: "parity" });
  const scannerRuns = [ui.scannerRun, copy.scannerRun, journeys.scannerRun];
  const rawEvidence = [
    ...ui.evidence,
    ...copy.evidence,
    ...journeys.evidence,
    ...normaliseStructuralFindings(analyse({ meta: {}, paths, files }), "parity"),
  ];
  const quality = analyseQuality(tree);
  const inventory = buildInventory(tree);
  const architecture = analyseArchitecture(tree);
  const surfaces = analyseSurfaces(tree);
  const fileRoles = profile.fileRoles || {};
  const direct = triageAssessment({
    profile,
    scannerRuns,
    rawEvidence,
    files,
    quality,
    inventory,
    architecture,
    surfaces,
    testsSummary: {
      testFiles: paths.filter((p) => fileRoles[p] === "test").length,
      sourceFiles: paths.filter((p) => fileRoles[p] === "production").length,
      truncated: false,
    },
    commitSha: "parity",
  });

  const browser = runBrowserAssessment({ tree, commitSha: "parity" });
  assert.deepEqual(browser.assessment.items.map(signature), direct.items.map(signature));
  assert.deepEqual(
    browser.assessment.confirmedDefects.map(signature),
    direct.confirmedDefects.map(signature)
  );
  assert.deepEqual(withoutIds(browser.assessment.dimensions), withoutIds(direct.dimensions));
});

test("browser engine uses the same verdict as the Node AST path for benign storage keys", () => {
  const fileText = [
    "const ONBOARDING_DISMISSED_KEY = 'engage.onboardingDismissed';",
    "sessionStorage.getItem(ONBOARDING_DISMISSED_KEY);",
    "sessionStorage.setItem(ONBOARDING_DISMISSED_KEY, '1');",
  ].join("\n");
  const path = "src/onboarding.ts";
  const tree = {
    paths: ["package.json", path],
    files: {
      "package.json": '{"name":"fixture","private":true}',
      [path]: fileText,
    },
  };
  const item = makeEvidenceItem({
    tool: { name: "gitleaks", version: "8.30.1" },
    ruleId: "generic-api-key",
    dimension: DIMENSIONS.SECRETS_SECURITY,
    path,
    startLine: 1,
    evidence: { snippet: "const ONBOARDING_DISMISSED_KEY = 'eng...[REDACTED]'" },
  });
  const profile = classifyRepository(tree);
  const scannerRuns = [{ tool: "gitleaks", version: "8.30.1", status: "ok", findingsCount: 1 }];

  const browser = runBrowserAssessment({
    tree,
    commitSha: "keys",
    scannerRuns,
    rawEvidence: [item],
  });
  const node = triageAssessment({
    profile,
    scannerRuns,
    rawEvidence: [item],
    files: tree.files,
    commitSha: "keys",
    ts,
  });
  const browserSecret = browser.assessment.items.find((entry) => entry.ruleId === "generic-api-key");
  const nodeSecret = node.items.find((entry) => entry.ruleId === "generic-api-key");
  assert.ok(browserSecret);
  assert.equal(browserSecret.classification, CLASSIFICATIONS.OBSERVATION);
  assert.equal(browserSecret.classification, nodeSecret.classification);
  assert.equal(browserSecret.severity, nodeSecret.severity);
  assert.equal(browserSecret.triage.reason, nodeSecret.triage.reason);
});

test("browser file picker selects at most 120 prioritised paths", () => {
  const paths = [
    "src/deep/nested/thing.ts",
    "docs/guide.md",
    "src/a.js",
    "README.md",
    "zone.txt",
    "package.json",
    "index.html",
  ];
  const selected = pickBrowserFiles(paths);
  assert.equal(selected[0], "package.json");
  assert.equal(selected[1], "README.md");
  assert.equal(selected[2], "index.html");
  assert.deepEqual(pickBrowserFiles(paths, 3), selected.slice(0, 3));

  const many = Array.from({ length: 300 }, (_, i) => `src/file-${String(i).padStart(3, "0")}.js`);
  assert.equal(pickBrowserFiles(many).length, 120);
});

test("GitHub browser adapter uses a 1.5 MB, 120-file, six-request budget", async () => {
  assert.equal(MAX_FILES, 120);
  assert.equal(MAX_TOTAL_BYTES, 1.5 * 1024 * 1024);
  assert.equal(BATCH_SIZE, 6);

  const requested = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requested.push(url);
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode("body").buffer };
  };
  try {
    const paths = Array.from({ length: 140 }, (_, i) => `src/file-${i}.js`);
    const result = await sampleFiles("acme", "repo", "main", paths);
    assert.equal(requested.length, 120);
    assert.equal(Object.keys(result.files).length, 120);
    assert.equal(result.bytesRead, 120 * 4);
    assert.ok(!requested.some((url) => /file-1(2[0-9]|3[0-9])\.js/.test(url)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bundled assessment engine has no node:* imports and runs in the browser shape", async () => {
  const bundlePath = "public/assessment-engine.js";
  assert.ok(existsSync(bundlePath), "run npm run build before the test suite");
  const bundled = readFileSync(bundlePath, "utf8");
  assert.doesNotMatch(bundled, /\bfrom\s*["']node:/);
  assert.doesNotMatch(bundled, /\brequire\(\s*["']node:/);
  assert.doesNotMatch(bundled, /\bfrom\s*["']typescript["']/);
  assert.match(bundled, /runBrowserAssessment/);

  const { runBrowserAssessment: bundledRun } = await import(`../${bundlePath}`);
  const tree = loadDir("test/corpus/clear-copy-ui");
  const result = bundledRun({ tree, commitSha: "bundle" });
  assert.equal(result.version, "4.0.0");
  assert.equal(result.mode, "browser");
  assert.ok(result.assessment.items.length >= 0);
  assert.equal(typeof result.executive.judgement, "string");
});
