import { test } from "node:test";
import assert from "node:assert/strict";
import { pickFiles, runBrowserAssessment } from "../src/engine/browser-assessment.js";

const tree = [
  "README.md", "quarantine.py", "tests/test_quarantine.py",
  "action.yml", "demo.sh", "examples/workflow.yml",
  "fixtures/run1.xml", "art/example.png", "node_modules/library/index.js",
];

function inspect(paths, cap, failed = []) {
  const chosen = pickFiles(paths, cap);
  const files = Object.fromEntries(chosen.filter((p) => !failed.includes(p)).map((p) => [p, "# fixture"]));
  return runBrowserAssessment({
    repoName: "fixture/action", branch: "fixture", paths, files,
    chosenCount: chosen.length, failedReads: failed.map((path) => ({ path, reason: "http_404" })),
  });
}

test("a small GitHub action reads useful source and config without claiming that unsupported files hit a cap", async () => {
  const { coverage } = await inspect(tree, 250);
  const inv = coverage.inventorySummary;
  assert.equal(inv.eligibleFiles, 6);
  assert.equal(inv.inspectedFiles, 6);
  assert.equal(inv.excludedByReason.unsupportedFormat, 1);
  assert.equal(inv.excludedByReason.dependenciesAndBuild, 1);
  assert.equal(inv.excludedByReason.binaryOrAsset, 1);
  assert.equal(inv.excludedByReason.budgetLimit, 0);
  assert.equal(coverage.truncated, false);
  for (const path of ["action.yml", "demo.sh", "examples/workflow.yml"]) assert.ok(pickFiles(tree, 250).includes(path));
});

test("the GitHub scan distinguishes the real file cap from an actual failed read", async () => {
  const { coverage } = await inspect(tree, 4, ["README.md"]);
  assert.equal(coverage.inventorySummary.eligibleFiles, 6);
  assert.equal(coverage.sampledFiles, 3);
  assert.equal(coverage.inventorySummary.excludedByReason.failedReads, 1);
  assert.equal(coverage.inventorySummary.excludedByReason.budgetLimit, 2);
  assert.equal(coverage.truncated, true);
});

test("GitHub min-cap priority does not silently discard workflows beyond the first two", () => {
  const paths = ["src/main.js", ".github/workflows/a.yml", ".github/workflows/b.yml", ".github/workflows/c.yml"];
  assert.deepEqual(new Set(pickFiles(paths, 250)), new Set(paths));
});
