import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

import { classifyRepository } from "../src/engine/classify.js";
import { evaluateDesignAcceptance } from "../src/engine/design-acceptance.js";
import { CLASSIFICATIONS, SCANNER_STATUS } from "../src/engine/schema.js";
import {
  getImpeccableCatalogue,
  resolveClampFontSizes,
  runImpeccableBrowserScanner,
  runImpeccableScanner,
} from "../src/engine/scanners/impeccable.js";
import { runCopywritingStructuralAudit } from "../src/engine/scanners/copywriting-core.js";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { runUiDesignScanner } from "../src/engine/scanners/ui-design.js";

/* Regression fixtures from Axion-AU/axion-sites commit 62d4ef8 (AX-216).
 * The five previews passed the design scan with zero findings on 2026-12-26. */
const FIXTURE_ROOT = "test/corpus/design-slop/ax216-2026-12-26";

const PREVIEWS = [
  { slug: "215-queens-restaurant-bar", firstLabelLine: 304, labelCount: 3, copyRule: "copy-repeated-messaging" },
  { slug: "billys-central", firstLabelLine: 275, labelCount: 3, copyRule: "copy-repeated-messaging" },
  { slug: "cbdway-mover", firstLabelLine: 283, labelCount: 11, copyRule: "copy-redundant-heading" },
  { slug: "lincoln-property-group", firstLabelLine: null, labelCount: 0, copyRule: null },
  { slug: "melba-mortgage-broker", firstLabelLine: 268, labelCount: 3, copyRule: "copy-redundant-heading" },
];

function loadPreview(slug) {
  const rel = `${slug}/index.html`;
  const text = readFileSync(join(FIXTURE_ROOT, rel), "utf8");
  const tree = { paths: ["index.html"], files: { "index.html": text } };
  const profile = classifyRepository(tree);
  return { slug, text, tree, profile };
}

function impeccableRules(res) {
  return new Set(res.evidence.map((e) => e.ruleId));
}

async function scanFixture(slug, { browser = false } = {}) {
  const { text, tree, profile } = loadPreview(slug);
  const ui = runUiDesignScanner({ tree, profile });
  const copy = runCopywritingStructuralAudit({ tree, profile });
  const imp = await runImpeccableScanner({ tree, profile });
  let browserRes = null;
  if (browser) {
    browserRes = await runImpeccableBrowserScanner({
      targets: [{ path: "index.html", url: pathToFileURL(join(FIXTURE_ROOT, slug, "index.html")).href }],
      profile,
      viewports: ["1280x800", "390x844"],
    });
  }
  const findings = [
    ...ui.evidence.map((e) => ({
      ruleId: e.ruleId,
      source: "ui-design",
      classification: e.classification,
      severity: e.severity,
      path: e.path,
      line: e.startLine,
    })),
    ...copy.evidence.map((e) => ({
      ruleId: e.ruleId,
      source: "copywriting-audit",
      classification: e.classification,
      severity: e.severity,
      path: e.path,
      line: e.startLine,
    })),
    ...imp.evidence.map((e) => ({
      ruleId: e.ruleId,
      source: "impeccable",
      classification: e.classification,
      severity: e.severity,
      path: e.path,
      line: e.startLine,
      category: e.evidence.design.impeccable.category,
      advisory: e.evidence.design.impeccable.advisory,
    })),
    ...(browserRes?.evidence || []).map((e) => ({
      ruleId: e.ruleId,
      source: "impeccable-browser",
      classification: e.classification,
      severity: e.severity,
      path: e.path,
      line: e.startLine,
      category: e.evidence.design.impeccable.category,
      advisory: e.evidence.design.impeccable.advisory,
      mode: "browser",
      viewport: e.evidence.design.impeccable.viewport,
    })),
  ];
  return { text, tree, profile, ui, copy, imp, browserRes, findings, acceptance: evaluateDesignAcceptance(findings) };
}

test("AX-216 previews: structural pre-heading labels are detected without class-name or uppercase signature", async () => {
  for (const expected of PREVIEWS) {
    const { text, tree, profile } = loadPreview(expected.slug);
    assert.match(text, /<style>/, `${expected.slug}: fixture still inlines its CSS`);
    const res = runUiDesignScanner({ tree, profile });
    assert.equal(res.scannerRun.status, SCANNER_STATUS.OK);
    const eyebrow = res.evidence.find((e) => e.ruleId === "ui-eyebrow-kicker");
    if (expected.labelCount === 0) {
      assert.equal(eyebrow, undefined, `${expected.slug}: has no pre-heading label, so no eyebrow finding`);
      continue;
    }
    assert.ok(eyebrow, `${expected.slug}: expected ui-eyebrow-kicker from structural pre-heading labels`);
    assert.equal(eyebrow.startLine, expected.firstLabelLine, `${expected.slug}: cites the first offending label line`);
    assert.match(eyebrow.summary, new RegExp(`^${expected.labelCount} pre-heading label\\(s\\)`));
    assert.equal(eyebrow.classification, CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION);
    assert.equal(eyebrow.severity, "low");
  }
});

test("AX-216 previews: ui-hero-headline-construction executes but the pins stay inside the published thresholds", () => {
  for (const expected of PREVIEWS) {
    const { text, tree, profile } = loadPreview(expected.slug);
    const h1 = text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    assert.ok(h1, `${expected.slug}: has an h1`);
    const h1Text = h1[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const words = h1Text.split(/\s+/).filter(Boolean);
    const commas = h1Text.split(",").map((s) => s.trim()).filter(Boolean);
    // These are the published ui-hero-headline-construction conditions in ui-design.js.
    assert.ok(words.length <= 14, `${expected.slug}: ${words.length} words must not exceed 14`);
    assert.ok(h1Text.length <= 110, `${expected.slug}: ${h1Text.length} chars must not exceed 110`);
    assert.ok(commas.length < 3, `${expected.slug}: not a three-segment comma list`);
    const res = runUiDesignScanner({ tree, profile });
    assert.equal(res.scannerRun.status, SCANNER_STATUS.OK);
    assert.equal(
      res.evidence.some((e) => e.ruleId === "ui-hero-headline-construction"),
      false,
      `${expected.slug}: existing ui-hero-headline-construction thresholds were not met`
    );
  }
});

test("AX-216 previews: all five fail design acceptance with their actual violations", async () => {
  for (const expected of PREVIEWS) {
    const result = await scanFixture(expected.slug);
    assert.equal(result.acceptance.verdict, "fail", `${expected.slug}: must fail design acceptance`);
    const rules = new Set(result.findings.map((f) => f.ruleId));
    assert.ok(rules.has("oversized-h1"), `${expected.slug}: Impeccable oversized-h1 is a real finding`);
    if (expected.labelCount > 0) {
      assert.ok(rules.has("ui-eyebrow-kicker"), `${expected.slug}: eyebrow is a hard failure`);
      assert.ok(result.acceptance.reasons.eyebrow >= 1, `${expected.slug}: eyebrow reason recorded`);
    } else {
      assert.equal(rules.has("ui-eyebrow-kicker"), false, `${expected.slug}: no pre-heading label exists`);
      assert.ok(
        rules.has("shape-assembled-illustration"),
        `${expected.slug}: Impeccable slop advisory is part of its failure evidence`
      );
    }
    if (expected.copyRule) {
      assert.ok(rules.has(expected.copyRule), `${expected.slug}: tautological copy rule ${expected.copyRule}`);
      assert.ok(result.acceptance.reasons["tautological-copy"] >= 1, `${expected.slug}: tautological copy is a hard failure`);
    }
  }
});

test("AX-216 previews: Impeccable oversized-h1 and advisories are integrated in source mode", async (t) => {
  const catalogue = await getImpeccableCatalogue();
  if (catalogue.status !== SCANNER_STATUS.OK || catalogue.rules.length === 0) {
    t.skip("Impeccable binary unavailable in this host environment");
    return;
  }
  assert.equal(catalogue.rules.length, 62, "Impeccable 0.1.46 publishes 62 rules");
  assert.ok(catalogue.rules.some((r) => r.id === "shape-assembled-illustration" && r.advisory === true));
  assert.ok(catalogue.rules.some((r) => r.id === "oversized-h1" && r.category === "slop"));

  for (const expected of PREVIEWS) {
    const { text, tree, profile } = loadPreview(expected.slug);
    const res = await runImpeccableScanner({ tree, profile });
    assert.equal(res.scannerRun.status, "ok", `${expected.slug}: Impeccable ran`);
    assert.equal(res.scannerRun.version, "0.1.46+engine");
    assert.ok(impeccableRules(res).has("oversized-h1"), `${expected.slug}: oversized-h1 after clamp() resolution`);
    const oversized = res.evidence.find((e) => e.ruleId === "oversized-h1");
    assert.equal(oversized.classification, CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION);
    const h1 = text.match(/<h1\b[^>]*>/i);
    const expectedLine = text.slice(0, h1.index).split("\n").length;
    assert.equal(oversized.startLine, expectedLine, `${expected.slug}: cites the h1 line`);
  }

  const billy = await scanFixture("billys-central");
  const stripes = billy.imp.evidence.find((e) => e.ruleId === "repeating-stripes-gradient");
  assert.ok(stripes, "Billy's Impeccable advisory repeating-stripes-gradient is retained");
  assert.equal(stripes.evidence.design.impeccable.advisory, true);

  const lincoln = await scanFixture("lincoln-property-group");
  const shape = lincoln.imp.evidence.find((e) => e.ruleId === "shape-assembled-illustration");
  assert.ok(shape, "Lincoln's Impeccable advisory shape-assembled-illustration is retained");
  assert.equal(shape.evidence.design.impeccable.advisory, true);
});

test("AX-216 previews: Impeccable browser mode reports rendered findings at desktop and mobile", async (t) => {
  const { profile } = loadPreview("215-queens-restaurant-bar");
  const res = await runImpeccableBrowserScanner({
    targets: [{ path: "index.html", url: pathToFileURL(join(FIXTURE_ROOT, "215-queens-restaurant-bar", "index.html")).href }],
    profile,
    viewports: ["1280x800", "390x844"],
  });
  if (res.scannerRun.status === SCANNER_STATUS.UNAVAILABLE) {
    t.skip("Impeccable binary unavailable in this host environment");
    return;
  }
  assert.equal(res.scannerRun.status, SCANNER_STATUS.OK, `browser check ran: ${JSON.stringify(res.runs.filter((r) => r.status !== "ok"))}`);
  assert.equal(res.scannerRun.version, "0.1.46+engine");
  assert.equal(res.scannerRun.viewports.length, 2);
  const desktop = res.evidence.filter((e) => e.evidence.design.impeccable.viewport === "1280x800").map((e) => e.ruleId);
  assert.ok(desktop.includes("oversized-h1"), "desktop browser check reports oversized-h1 from computed style");
  assert.ok(desktop.includes("line-length"), "desktop browser check reports rendered line-length");
  const mobile = res.evidence.filter((e) => e.evidence.design.impeccable.viewport === "390x844").map((e) => e.ruleId);
  assert.ok(mobile.length > 0, "mobile browser check reports rendered findings");
});

test("A compliant design continues to pass source, browser and acceptance checks", async (t) => {
  const text = readFileSync("test/corpus/compliant-design/index.html", "utf8");
  const tree = { paths: ["index.html"], files: { "index.html": text } };
  const profile = classifyRepository(tree);
  const ui = runUiDesignScanner({ tree, profile });
  const copy = runCopywritingStructuralAudit({ tree, profile });
  const imp = await runImpeccableScanner({ tree, profile });
  assert.equal(ui.evidence.length, 0);
  assert.equal(copy.evidence.length, 0);
  assert.equal(imp.evidence.length, 0);

  const browser = await runImpeccableBrowserScanner({
    targets: [{ path: "index.html", url: pathToFileURL(join(process.cwd(), "test/corpus/compliant-design/index.html")).href }],
    profile,
    viewports: ["1280x800", "390x844"],
  });
  if (browser.scannerRun.status === SCANNER_STATUS.UNAVAILABLE) {
    t.skip("Impeccable binary unavailable in this host environment");
    return;
  }
  assert.equal(browser.scannerRun.status, SCANNER_STATUS.OK);
  assert.equal(browser.evidence.length, 0, "compliant design has no browser findings");

  const findings = [
    ...ui.evidence.map((e) => ({ ruleId: e.ruleId, source: "ui-design", classification: e.classification })),
    ...copy.evidence.map((e) => ({ ruleId: e.ruleId, source: "copywriting-audit", classification: e.classification })),
    ...imp.evidence.map((e) => ({ ruleId: e.ruleId, source: "impeccable", classification: e.classification, category: e.evidence.design.impeccable.category, advisory: e.evidence.design.impeccable.advisory })),
    ...browser.evidence.map((e) => ({ ruleId: e.ruleId, source: "impeccable-browser", classification: e.classification, category: e.evidence.design.impeccable.category, advisory: e.evidence.design.impeccable.advisory })),
  ];
  const acceptance = evaluateDesignAcceptance(findings);
  assert.equal(acceptance.verdict, "pass");
  assert.equal(acceptance.hardFailureCount, 0);
});

test("Internal design scan has parity with commercial SlopCheck assessment for design and copy rules", async () => {
  const files = {};
  for (const expected of PREVIEWS) {
    files[`public/previews/${expected.slug}/index.html`] = loadPreview(expected.slug).text;
  }
  const tree = { paths: Object.keys(files), files };
  const profile = classifyRepository(tree);

  const commercial = await runEngineAssessment({ tree });
  const commercialDesignCopy = new Set(
    [
      ...(commercial.triaged?.confirmedDefects || []),
      ...(commercial.triaged?.inferredRisks || []),
      ...(commercial.triaged?.recommendedSimplifications || []),
      ...(commercial.triaged?.optionalImprovements || []),
    ]
      .filter((f) => f.tool?.name !== "ai-governance" && f.tool?.name !== "surface-audit")
      .map((f) => f.ruleId)
  );

  const ui = runUiDesignScanner({ tree, profile });
  const copy = runCopywritingStructuralAudit({ tree, profile });
  const imp = await runImpeccableScanner({ tree, profile });
  const internalDesignCopy = new Set([
    ...ui.evidence.map((e) => e.ruleId),
    ...copy.evidence.map((e) => e.ruleId),
    ...imp.evidence.map((e) => e.ruleId),
  ]);

  for (const ruleId of commercialDesignCopy) {
    assert.ok(internalDesignCopy.has(ruleId), `internal design scan must cover commercial rule ${ruleId}`);
  }
  for (const ruleId of internalDesignCopy) {
    assert.ok(commercialDesignCopy.has(ruleId), `internal design rule ${ruleId} should also be in commercial assessment`);
  }
});

test("resolveClampFontSizes resolves clamp() at the 1280x800 static viewport and preserves lines", () => {
  assert.equal(
    resolveClampFontSizes("  .hero h1 { font-size: clamp(2.5rem, 6vw, 4.75rem); font-weight: 600; }"),
    "  .hero h1 { font-size: 76px; font-weight: 600; }"
  );
  assert.equal(
    resolveClampFontSizes("h1 { font-size: clamp(1rem, 4vw, 8rem); }"),
    "h1 { font-size: 51.2px; }"
  );
  assert.equal(
    resolveClampFontSizes("<style>\n.a { font-size: clamp(3rem, 7vw, 5.5rem);\n}\n</style>"),
    "<style>\n.a { font-size: 88px;\n}\n</style>"
  );
  const untouched = ".a { padding: clamp(1rem, 2vw, 2rem); }";
  assert.equal(resolveClampFontSizes(untouched), untouched);
});

test("design-scan --gate exits 1 for an AX-216 preview and 0 for the compliant control", () => {
  const failRun = spawnSync(
    process.execPath,
    ["scripts/design-scan.mjs", `${FIXTURE_ROOT}/215-queens-restaurant-bar/index.html`, "--viewports", "1280x800", "--gate"],
    { encoding: "utf8", timeout: 120000 }
  );
  assert.equal(failRun.status, 1, failRun.stderr);
  const failOut = JSON.parse(failRun.stdout);
  assert.equal(failOut.acceptance.verdict, "fail");
  assert.equal(failOut.impeccableStatus, "ok");
  assert.ok(failOut.findings.some((f) => f.ruleId === "oversized-h1" && f.mode === "browser"));
  assert.ok(failOut.findings.some((f) => f.ruleId === "line-length" && f.mode === "browser"));

  const passRun = spawnSync(
    process.execPath,
    ["scripts/design-scan.mjs", "test/corpus/compliant-design/index.html", "--viewports", "1280x800", "--gate"],
    { encoding: "utf8", timeout: 120000 }
  );
  assert.equal(passRun.status, 0, passRun.stderr || passRun.stdout);
  const passOut = JSON.parse(passRun.stdout);
  assert.equal(passOut.acceptance.verdict, "pass");
  assert.equal(passOut.findings.length, 0);
});

test("Design acceptance fails closed when a requested scanner is failed or unavailable", () => {
  const failed = evaluateDesignAcceptance([], {
    scanners: [
      { id: "uiDesign", tool: "ui-design", status: "ok" },
      { id: "impeccableBrowser", tool: "impeccable-browser", status: "failed", error: "Browser was not found" },
    ],
  });
  assert.equal(failed.verdict, "fail");
  assert.equal(failed.hardFailureCount, 1);
  assert.equal(failed.findingFailureCount, 0);
  assert.equal(failed.scannerFailureCount, 1);
  assert.equal(failed.scannerFailures[0].id, "impeccableBrowser");
  assert.match(failed.scannerFailures[0].reason, /Browser was not found/);

  const unavailable = evaluateDesignAcceptance([], {
    scanners: [{ id: "impeccable", tool: "impeccable", status: "unavailable", error: "impeccable binary not installed on host" }],
  });
  assert.equal(unavailable.verdict, "fail");
  assert.equal(unavailable.scannerFailures[0].status, "unavailable");

  const partial = evaluateDesignAcceptance([], {
    scanners: [{ id: "impeccableBrowser", tool: "impeccable-browser", status: "partial", error: "one viewport failed" }],
  });
  assert.equal(partial.verdict, "fail");

  const skipped = evaluateDesignAcceptance([], {
    scanners: [{ id: "impeccableBrowser", tool: "impeccable-browser", status: "skipped", reason: "disabled" }],
  });
  assert.equal(skipped.verdict, "fail");
  assert.equal(skipped.scannerFailures[0].reason, "disabled");

  const ok = evaluateDesignAcceptance([], {
    scanners: [{ id: "impeccableBrowser", tool: "impeccable-browser", status: "ok" }],
  });
  assert.equal(ok.verdict, "pass");
});

test("browser checks work with a minimal PATH where the Chrome wrapper cannot find coreutils", () => {
  const run = spawnSync(
    process.execPath,
    ["scripts/design-scan.mjs", "test/corpus/compliant-design/index.html", "--viewports", "1280x800", "--gate"],
    {
      encoding: "utf8",
      timeout: 120000,
      env: { HOME: process.env.HOME || "", PATH: dirname(process.execPath) },
    }
  );
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const out = JSON.parse(run.stdout);
  assert.equal(out.impeccableStatus, "ok");
  assert.equal(out.scanners.impeccableBrowser.status, "ok");
  assert.equal(out.scanners.impeccableBrowser.findingsCount, 0);
  assert.equal(out.acceptance.verdict, "pass");
});

test("browser checks survive a long TMPDIR that exceeds Chrome's Unix socket path limit", () => {
  const base = mkdtempSync(join(tmpdir(), "ax223-long-tmp-"));
  const longDir = join(base, "a".repeat(80), "b".repeat(80));
  mkdirSync(longDir, { recursive: true });
  try {
    const run = spawnSync(
      process.execPath,
      ["scripts/design-scan.mjs", "test/corpus/compliant-design/index.html", "--viewports", "1280x800", "--gate"],
      { encoding: "utf8", timeout: 120000, env: { ...process.env, TMPDIR: longDir } }
    );
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const out = JSON.parse(run.stdout);
    assert.equal(out.impeccableStatus, "ok");
    assert.equal(out.scanners.impeccableBrowser.status, "ok");
    assert.equal(out.acceptance.verdict, "pass");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("browser launch failures preserve raw multi-line Chrome stderr in scannerRun.error", () => {
  const base = mkdtempSync(join(tmpdir(), "ax223-fake-chrome-"));
  const script = join(base, "chrome.sh");
  writeFileSync(
    script,
    "#!/bin/bash\necho 'FAKE-CHROME-LINE-1: cannot open display' >&2\necho 'FAKE-CHROME-LINE-2: sandbox failure' >&2\nexit 1\n"
  );
  chmodSync(script, 0o755);
  try {
    const run = spawnSync(
      process.execPath,
      ["scripts/design-scan.mjs", "test/corpus/compliant-design/index.html", "--viewports", "1280x800", "--gate"],
      { encoding: "utf8", timeout: 120000, env: { ...process.env, CHROME_PATH: script } }
    );
    assert.equal(run.status, 1);
    const out = JSON.parse(run.stdout);
    assert.equal(out.scanners.impeccableBrowser.status, "failed");
    const error = out.scanners.impeccableBrowser.error;
    assert.match(error, /FAKE-CHROME-LINE-1: cannot open display/);
    assert.match(error, /FAKE-CHROME-LINE-2: sandbox failure/);
    assert.ok(error.includes("\n"), "raw stderr newlines are preserved in scannerRun.error");
    assert.match(out.acceptance.scannerFailures[0].reason, /FAKE-CHROME-LINE-1/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("design-scan --gate fails closed and surfaces the browser failure reason when Impeccable cannot launch", () => {
  const run = spawnSync(
    process.execPath,
    ["scripts/design-scan.mjs", "test/corpus/compliant-design/index.html", "--viewports", "1280x800", "--gate"],
    {
      encoding: "utf8",
      timeout: 120000,
      env: { ...process.env, CHROME_PATH: "/nonexistent-chrome-for-ax223-test" },
    }
  );
  assert.equal(run.status, 1, "fail-closed gate must exit 1 even with zero ui/copy findings");
  const out = JSON.parse(run.stdout);
  assert.equal(out.impeccableStatus, "failed");
  assert.equal(out.acceptance.verdict, "fail");
  assert.equal(out.acceptance.scannerFailureCount, 1);
  assert.equal(out.acceptance.scannerFailures[0].id, "impeccableBrowser");
  assert.match(out.acceptance.scannerFailures[0].reason, /Browser was not found/);
  assert.equal(out.scanners.impeccableBrowser.status, "failed");
  assert.match(out.scanners.impeccableBrowser.error, /Browser was not found/);
  assert.ok(out.scanners.impeccableBrowser.failures.length >= 1);
});

test("Design acceptance hard-fails eyebrows and tautological copy at any severity", () => {
  const eyebrow = evaluateDesignAcceptance([
    { ruleId: "hero-eyebrow-chip", source: "impeccable", classification: "observation", severity: "low" },
  ]);
  assert.equal(eyebrow.verdict, "fail");
  assert.equal(eyebrow.reasons.eyebrow, 1);

  const tautology = evaluateDesignAcceptance([
    { ruleId: "copy-redundant-heading", source: "copywriting-audit", classification: "recommended_simplification", severity: "low" },
  ]);
  assert.equal(tautology.verdict, "fail");
  assert.equal(tautology.reasons["tautological-copy"], 1);

  const advisoryQuality = evaluateDesignAcceptance([
    { ruleId: "straggler", source: "impeccable", classification: "inferred_risk", severity: "low", category: "quality", advisory: true },
  ]);
  assert.equal(advisoryQuality.verdict, "pass");

  const slopAdvisory = evaluateDesignAcceptance([
    { ruleId: "shape-assembled-illustration", source: "impeccable", classification: "optional_improvement", severity: "low", category: "slop", advisory: true },
  ]);
  assert.equal(slopAdvisory.verdict, "fail");
  assert.equal(slopAdvisory.reasons["impeccable-slop"], 1);
});
