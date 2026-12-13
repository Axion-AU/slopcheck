import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { classifyRepository } from "../src/engine/classify.js";
import { runUiDesignScanner } from "../src/engine/scanners/ui-design.js";
import { runImpeccableScanner } from "../src/engine/scanners/impeccable.js";

/* Permanent fixtures for Ethan's 2026-12-14 benchmark criticisms.
 * Corpus: test/corpus/design-slop/ (manifest.json is the label source).
 * Every manual SlopCheck finding becomes a case here before a rule is
 * considered fixed — see docs/continuous-learning.md. */
const manifest = JSON.parse(readFileSync("test/corpus/design-slop/manifest.json", "utf8"));

function scan(file) {
  const text = readFileSync(join("test/corpus/design-slop", file), "utf8");
  const name = file.split("/").pop();
  const tree = { paths: [name], files: { [name]: text } };
  const profile = classifyRepository(tree);
  return runUiDesignScanner({ tree, profile });
}

for (const c of manifest.cases.filter((x) => !x.kind.startsWith("held-out"))) {
  test(`design-slop corpus ${c.id}: ${c.kind}`, () => {
    const res = scan(c.file);
    const rules = new Set(res.evidence.map((e) => e.ruleId));
    for (const r of c.expectRules) assert.ok(rules.has(r), `${c.id}: expected ${r}, got [${[...rules].join(", ")}]`);
    for (const r of c.expectAbsent) assert.ok(!rules.has(r), `${c.id}: unexpected ${r} (false positive)`);
  });
}

for (const c of manifest.cases.filter((x) => x.kind.startsWith("held-out"))) {
  test(`design-slop held-out ${c.id}`, () => {
    const res = scan(c.file);
    const rules = new Set(res.evidence.map((e) => e.ruleId));
    for (const r of c.expectRules) assert.ok(rules.has(r), `held-out ${c.id}: expected ${r}`);
    for (const r of c.expectAbsent) assert.ok(!rules.has(r), `held-out ${c.id}: unexpected ${r}`);
  });
}

test("impeccable wrapper: eyebrow rules classify as recommended simplification on brand pages (skips when binary unavailable)", async (t) => {
  if (!process.env.IMPECCABLE_BIN) {
    try {
      const { readdirSync, existsSync } = await import("node:fs");
      const cacheRoot = join(process.env.HOME || "", ".impeccable", "bin");
      for (const v of readdirSync(cacheRoot).sort().reverse()) {
        const cand = join(cacheRoot, v, "impeccable");
        if (existsSync(cand)) { process.env.IMPECCABLE_BIN = cand; break; }
      }
    } catch { /* skip below */ }
  }
  const text = readFileSync("test/corpus/design-slop/ethan-2026-12-14/lou-lous-florist.html", "utf8");
  const tree = { paths: ["index.html"], files: { "index.html": text } };
  const profile = classifyRepository(tree);
  profile.interfacePurpose = "marketing-landing";
  const res = await runImpeccableScanner({ tree, profile });
  if (res.scannerRun.status === "unavailable") { t.skip("impeccable binary unavailable on this host"); return; }
  assert.equal(res.scannerRun.status, "ok");
  const eyebrow = res.evidence.filter((e) => e.ruleId === "hero-eyebrow-chip" || e.ruleId === "kicker-above-heading");
  assert.ok(eyebrow.length > 0, "expected eyebrow findings from impeccable detect");
  assert.ok(eyebrow.every((e) => e.classification === "recommended_simplification"),
    `eyebrow findings should be recommended_simplification, got ${eyebrow.map((e) => e.classification).join(",")}`);
});
