import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { classifyRepository } from "../src/engine/classify.js";
import { CLASSIFICATIONS } from "../src/engine/schema.js";
import { runImpeccableScanner } from "../src/engine/scanners/impeccable.js";
import { runUiDesignScanner } from "../src/engine/scanners/ui-design.js";

function loadDirTree(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const rel = full.slice(root.length + 1).replace(/\\/g, "/");
        files[rel] = readFileSync(full, "utf8");
      }
    }
  };
  walk(root);
  return { paths: Object.keys(files), files };
}

test("ui-design scanner flags AI slop UI patterns and accessibility gaps while staying clean on well-designed UI", () => {
  const slopTree = loadDirTree("test/corpus/ai-slop-ui");
  const slopProfile = classifyRepository(slopTree);
  const slopRes = runUiDesignScanner({ tree: slopTree, profile: slopProfile });
  const ruleIds = new Set(slopRes.evidence.map((e) => e.ruleId));

  assert.ok(ruleIds.has("ui-nested-cards"), "must detect nested card containers");
  assert.ok(ruleIds.has("ui-eyebrow-kicker"), "must detect eyebrow/kicker labels");
  assert.ok(ruleIds.has("ui-competing-ctas"), "must detect competing primary CTAs");
  assert.ok(ruleIds.has("ui-heading-hierarchy"), "must detect skipped heading levels");
  assert.ok(ruleIds.has("ui-a11y-missing-alt"), "must detect missing alt text");
  assert.ok(ruleIds.has("ui-a11y-clickable-non-interactive"), "must detect clickable div without role/tabIndex");
  assert.ok(ruleIds.has("ui-undersized-text"), "must detect sub-11px badge text");
  assert.ok(ruleIds.has("ui-a11y-focus-removed"), "must detect removed outline without focus-visible");
  assert.ok(ruleIds.has("ui-hidden-mobile-nav"), "must detect hidden mobile nav");
  assert.ok(slopRes.evidence.every((e) => e.evidence.design?.sourceOnly === true));

  const cleanTree = loadDirTree("test/corpus/well-designed-ui");
  const cleanProfile = classifyRepository(cleanTree);
  const cleanRes = runUiDesignScanner({ tree: cleanTree, profile: cleanProfile });
  assert.equal(cleanRes.evidence.length, 0, `expected 0 findings on well-designed UI, got: ${cleanRes.evidence.map((e) => e.ruleId).join(", ")}`);
});

test("impeccable scanner detects AI visual slop on positive control and preserves clean negative control when binary available", async (t) => {
  // Resolve a real engine binary (not the launcher script, which self-execs):
  // $HOME/.impeccable/bin/<version>/impeccable, newest first.
  if (!process.env.IMPECCABLE_BIN) {
    try {
      const cacheRoot = join(process.env.HOME || "", ".impeccable", "bin");
      const versions = readdirSync(cacheRoot).sort().reverse();
      for (const v of versions) {
        const cand = join(cacheRoot, v, "impeccable");
        if (existsSync(cand)) { process.env.IMPECCABLE_BIN = cand; break; }
      }
    } catch { /* scanner test skips when no binary */ }
  }

  const slopTree = loadDirTree("test/corpus/ai-slop-ui");
  const slopProfile = classifyRepository(slopTree);
  const slopRes = await runImpeccableScanner({ tree: slopTree, profile: slopProfile });
  if (slopRes.scannerRun.status === "unavailable") {
    t.skip("Impeccable binary unavailable in this host environment");
    return;
  }

  assert.equal(slopRes.scannerRun.status, "ok");
  const rules = new Set(slopRes.evidence.map((e) => e.ruleId));
  assert.ok(rules.has("ai-color-palette") || rules.has("dark-glow") || rules.has("low-contrast"));
  assert.equal(slopRes.evidence.some((e) => e.classification === CLASSIFICATIONS.CONFIRMED_DEFECT), false);

  const cleanTree = loadDirTree("test/corpus/well-designed-ui");
  const cleanProfile = classifyRepository(cleanTree);
  const cleanRes = await runImpeccableScanner({ tree: cleanTree, profile: cleanProfile });
  assert.equal(cleanRes.scannerRun.status, "ok");
  const cleanActionable = cleanRes.evidence.filter((e) => e.classification !== CLASSIFICATIONS.OBSERVATION);
  assert.equal(cleanActionable.length, 0, `unexpected Impeccable findings on clean UI: ${JSON.stringify(cleanActionable)}`);
});
