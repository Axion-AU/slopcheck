import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { classifyRepository } from "../src/engine/classify.js";
import { runProductJourneysAnalysis } from "../src/engine/scanners/product-journeys.js";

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

test("product-journeys identifies intermediate screens, duplicate fields, competing actions, dead ends, and redundant settings", () => {
  const tree = loadDirTree("test/corpus/bloated-journey-app");
  const profile = classifyRepository(tree);
  const res = runProductJourneysAnalysis({ tree, profile });
  const rules = new Set(res.evidence.map((e) => e.ruleId));

  assert.ok(rules.has("journey-unnecessary-intermediate"), "must catch /welcome-step intermediate screen");
  assert.ok(rules.has("journey-repeated-info-request"), "must catch repeated email/fullName across step1 -> step2");
  assert.ok(rules.has("journey-competing-actions"), "must catch 3 links to /step1");
  assert.ok(rules.has("journey-unreachable-feature"), "must catch /orphan-tool");
  assert.ok(rules.has("journey-dead-end"), "must catch /orphan-tool dead end");
  assert.ok(rules.has("journey-redundant-settings"), "must catch 14-toggle settings screen");
  assert.ok(res.productModel.journeyGraph.existingVsProposed, "must build existing vs proposed journey comparison");
  assert.ok(res.productModel.journeyGraph.existingVsProposed.proposed.length < res.productModel.journeyGraph.existingVsProposed.current.length);
});

test("product-journeys preserves necessary login, consent, payment, and destructive confirmation safeguards", () => {
  const tree = loadDirTree("test/corpus/necessary-journey-app");
  const profile = classifyRepository(tree);
  const res = runProductJourneysAnalysis({ tree, profile });

  assert.equal(
    res.evidence.length,
    0,
    `necessary safeguard journey must produce 0 friction findings, got: ${res.evidence.map((e) => `${e.ruleId}:${e.path}`).join(", ")}`
  );
  const safeguardNodes = res.productModel.journeyGraph.nodes.filter((n) => n.isSafeguard);
  assert.ok(safeguardNodes.length >= 4, "must identify login, consent, checkout, and delete confirmation as safeguards");
});
