#!/usr/bin/env node
/* Design-slop corpus evaluator: precision/recall per rule on the labelled
 * corpus in test/corpus/design-slop/manifest.json. Held-out cases are
 * reported separately and never tuned against. Exit 1 if train-set
 * precision or recall for a tracked rule falls below 0.80. */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyRepository } from "../src/engine/classify.js";
import { runUiDesignScanner } from "../src/engine/scanners/ui-design.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "test/corpus/design-slop/manifest.json"), "utf8"));

function scanCase(c) {
  const text = readFileSync(join(root, "test/corpus/design-slop", c.file), "utf8");
  const tree = { paths: [c.file.split("/").pop()], files: { [c.file.split("/").pop()]: text } };
  const profile = classifyRepository(tree);
  const res = runUiDesignScanner({ tree, profile });
  return new Set(res.evidence.map((e) => e.ruleId));
}

const TRACKED = ["ui-eyebrow-kicker", "ui-accent-border", "ui-redundant-label", "ui-hero-headline-construction", "ui-heading-emphasis-fragment", "ui-fake-affordance", "ui-floating-caption", "ui-tracked-label"];
const stats = new Map(TRACKED.map((r) => [r, { tp: 0, fp: 0, fn: 0 }]));
let failures = 0;

function evaluate(cases, label) {
  console.log(`\n== ${label} ==`);
  for (const c of cases) {
    const got = scanCase(c);
    const missed = c.expectRules.filter((r) => !got.has(r));
    const cried = c.expectAbsent.filter((r) => got.has(r));
    const heldOut = c.kind.startsWith("held-out");
    if (!heldOut) {
      for (const r of TRACKED) {
        const s = stats.get(r);
        if (c.expectRules.includes(r) && got.has(r)) s.tp++;
        else if (c.expectRules.includes(r)) s.fn++;
        else if (got.has(r) && (c.kind.startsWith("negative") || c.expectAbsent.includes(r))) s.fp++;
      }
    }
    const status = missed.length || cried.length ? "MISMATCH" : "ok";
    if (status === "MISMATCH") { failures++; console.log(`  ${status} ${c.id}: missed=[${missed}] falsePositive=[${cried}] got=[${[...got].join(",")}]`); }
    else console.log(`  ok ${c.id}`);
  }
}

evaluate(manifest.cases.filter((c) => !c.kind.startsWith("held-out")), "train (ethan + adversarial + exceptions)");
evaluate(manifest.cases.filter((c) => c.kind.startsWith("held-out")), "held-out (reported, not tuned)");

console.log("\n== per-rule train metrics ==");
let below = false;
for (const [rule, s] of stats) {
  const precision = s.tp + s.fp ? s.tp / (s.tp + s.fp) : 1;
  const recall = s.tp + s.fn ? s.tp / (s.tp + s.fn) : 1;
  console.log(`  ${rule}: TP=${s.tp} FP=${s.fp} FN=${s.fn} precision=${precision.toFixed(2)} recall=${recall.toFixed(2)}`);
  if ((s.tp + s.fp + s.fn > 0) && (precision < 0.8 || recall < 0.8)) below = true;
}
if (failures || below) { console.log("\nEVAL FAILED"); process.exit(1); }
console.log("\nEVAL PASSED");
