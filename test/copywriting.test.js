import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { classifyRepository } from "../src/engine/classify.js";
import { CLASSIFICATIONS } from "../src/engine/schema.js";
import { extractUserFacingCopy, runCopywritingStructuralAudit } from "../src/engine/scanners/copywriting.js";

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

test("copywriting audit detects placeholders, hype, manufactured contrasts, repetition, weak CTAs, and verbose prose", () => {
  const tree = loadDirTree("test/corpus/verbose-copy-ui");
  const profile = classifyRepository(tree);
  const res = runCopywritingStructuralAudit({ tree, profile });
  const rules = new Set(res.evidence.map((e) => e.ruleId));

  assert.ok(rules.has("copy-placeholder"), "must catch Coming soon / TBD placeholder");
  assert.ok(rules.has("copy-empty-claims") || rules.has("copy-ai-phrases"), "must catch hype/AI phrasing");
  assert.ok(rules.has("copy-manufactured-contrast"), "must catch not-just-X-but-Y framing");
  assert.ok(rules.has("copy-redundant-heading"), "must catch heading repeated in opening sentence");
  assert.ok(rules.has("copy-repeated-messaging"), "must catch repeated promotional sentence");
  assert.ok(rules.has("copy-weak-cta"), "must catch generic Learn more / Click here CTA");
  assert.ok(rules.has("copy-verbose-wording"), "must catch wordy phrasing");
  assert.ok(rules.has("copy-difficult-language"), "must catch >40-word run-on sentence");

  for (const item of res.evidence) {
    assert.ok(item.evidence.copy.originalWording, "every copy finding includes original wording");
    assert.ok(item.evidence.copy.location, "every copy finding includes location");
    assert.ok(item.evidence.copy.whyUnnecessary, "every copy finding explains why");
    assert.ok(item.evidence.copy.suggestedChange, "every copy finding suggests change/deletion");
    assert.ok(item.evidence.copy.mustPreserve, "every copy finding notes what to preserve");
  }
  assert.ok(res.evidence.some((e) => e.ruleId === "copy-placeholder" && e.classification === CLASSIFICATIONS.CONFIRMED_DEFECT));
});

test("copywriting audit excludes HTML comments, ignores repeated nav labels, and never penalises an em-dash alone", () => {
  const tree = loadDirTree("test/corpus/clear-copy-ui");
  const profile = classifyRepository(tree);
  const segs = extractUserFacingCopy(tree, profile);
  assert.equal(segs.some((s) => /internal refactor note/i.test(s.text)), false, "HTML comments must not be extracted as user copy");

  const res = runCopywritingStructuralAudit({ tree, profile });
  assert.equal(res.evidence.length, 0, `expected 0 findings on purposeful copy, got: ${res.evidence.map((e) => e.ruleId).join(", ")}`);
});
