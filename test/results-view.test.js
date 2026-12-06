import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  AREA_FILTERS, appendLocalHistory, buildAreaCards, buildFindings,
  buildMarkdownSummary, buildUpgradePanel, buildWorkingWell, clearLocalHistory,
  evidenceUrl, filterFindings, historyEnabled, isPrivacySignalActive,
  isSponsorRoute, normaliseVerdict, resolveSponsorMode, setHistoryEnabled,
  shouldLoadSponsorScript, VERDICT_VOCABULARY, verdictForClassification,
  readLocalHistory,
} from "../public/results-lib.js";
import { runBrowserAssessment } from "../public/assessment-engine.js";
import { renderHomePage } from "../src/site/pages/home.js";
import { renderTermsPage } from "../src/site/pages/terms.js";

const repoPath = new URL("../", import.meta.url);

function storageStub() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function sampleAssessment() {
  const item = (id, dimension, classification, overrides = {}) => ({
    id,
    dimension,
    classification,
    severity: "high",
    confidence: "high",
    title: `${id} title`,
    summary: `${id} plain explanation`,
    path: `src/${id}.js`,
    startLine: 12,
    endLine: 18,
    triage: { status: "active" },
    evidence: {
      detail: `${id} what was checked`,
      consequence: `${id} practical consequence`,
      recommendedAction: `${id} remediation guidance`,
      verificationCriteria: [`${id} scope limit`],
      related: [{ path: "src/related.js" }],
    },
    ...overrides,
  });
  return {
    areas: [
      { id: "engineering", label: "Engineering quality", status: "Fix now (partial coverage)", applicable: true, confirmedCount: 1, inferredCount: 1, simplificationCount: 0 },
      { id: "design", label: "Interface design", status: "Working well", applicable: true },
      { id: "copywriting", label: "Copywriting", status: "Improve later", applicable: true },
      { id: "product", label: "Product simplicity and journeys", status: "Not applicable", applicable: false },
    ],
    items: [
      item("ev1", "secrets_security", "confirmed_defect"),
      item("ev2", "interface_design", "inferred_risk"),
      item("ev3", "product_journeys", "recommended_simplification"),
      item("ev4", "copywriting", "confirmed_defect", { triage: { status: "suppressed" } }),
    ],
    workingWell: ["TypeScript strict mode is enabled."],
    coverageGaps: [{ tool: "gitleaks", dimension: "secrets_security", status: "unavailable" }],
  };
}

test("verdict vocabulary stays identical across statuses and classifications", () => {
  assert.deepEqual([...VERDICT_VOCABULARY], [
    "Fix now", "Investigate", "Simplify", "Working well", "Partial coverage", "Not applicable",
  ]);
  assert.equal(normaliseVerdict("Fix now (partial coverage)"), "Fix now");
  assert.equal(normaliseVerdict("Investigate (partial coverage)"), "Investigate");
  assert.equal(normaliseVerdict("Simplify"), "Simplify");
  assert.equal(normaliseVerdict("Working well"), "Working well");
  assert.equal(normaliseVerdict("Partial coverage"), "Partial coverage");
  assert.equal(normaliseVerdict("Not applicable"), "Not applicable");
  assert.equal(normaliseVerdict("Improve later"), "Investigate");
  assert.equal(verdictForClassification("confirmed_defect"), "Fix now");
  assert.equal(verdictForClassification("inferred_risk"), "Investigate");
  assert.equal(verdictForClassification("recommended_simplification"), "Simplify");
  assert.equal(verdictForClassification("observation"), "Investigate");
  for (const card of buildAreaCards(sampleAssessment())) {
    assert.ok(VERDICT_VOCABULARY.includes(card.verdict));
  }
});

test("findings are complete, unblurred and never socially gated", () => {
  const assessment = sampleAssessment();
  const findings = buildFindings(assessment, { tickets: [] }, { repoFullName: "acme/app", branch: "main" });
  assert.equal(findings.length, 3);
  for (const finding of findings) {
    assert.ok(VERDICT_VOCABULARY.includes(finding.verdict));
    assert.match(finding.explanation, /what was checked/);
    assert.match(finding.consequence, /practical consequence/);
    assert.match(finding.remediation, /remediation guidance/);
    assert.match(finding.scopeLimit, /scope limit/);
    assert.ok(finding.evidence.length >= 1);
    assert.match(finding.evidence[0].url, /^https:\/\/github\.com\/acme\/app\/blob\/main\//);
    assert.match(finding.agentPrompt, /smallest safe change/);
    assert.equal(Object.keys(finding).some((key) => /blur|gate|locked|share.*unlock/i.test(key)), false);
    assert.equal(JSON.stringify(finding).includes("blurred"), false);
  }
  assert.match(findings[0].evidence[0].url, /#L12-L18$/);
  assert.deepEqual(AREA_FILTERS.map((f) => f.id), ["all", "engineering", "design", "copywriting", "product"]);
  assert.equal(filterFindings(findings, "engineering").length, 1);
  assert.equal(filterFindings(findings, "all").length, 3);
});

test("agent prompt is reused from the matching backlog ticket when available", () => {
  const assessment = sampleAssessment();
  const finding = buildFindings(assessment, {
    tickets: [{ id: "W1-01", evidenceIds: ["ev1"], agentPrompt: "Fix ev1 exactly." }],
  }, { repoFullName: "acme/app" })[0];
  assert.equal(finding.agentPrompt, "Fix ev1 exactly.");
});

test("github evidence links encode owner, repo, branch, path and line", () => {
  assert.equal(
    evidenceUrl("acme", "app", "feature/x", "src/a b.js", 7, null),
    "https://github.com/acme/app/blob/feature/x/src/a%20b.js#L7"
  );
});

test("markdown summary includes verdicts, strengths, privacy disclosure and no gating", () => {
  const assessment = sampleAssessment();
  const findings = buildFindings(assessment, null, { repoFullName: "acme/app" });
  const markdown = buildMarkdownSummary({
    repoFullName: "acme/app",
    areaCards: buildAreaCards(assessment),
    findings,
    workingWell: buildWorkingWell(assessment, {}),
    coverage: { sampled: 4, total: 10 },
    shareUrl: "https://example.test/?repo=acme%2Fapp",
    containerTools: ["Gitleaks", "Vale"],
  });
  assert.match(markdown, /# SlopCheck assessment: acme\/app/);
  assert.match(markdown, /Engineering quality: Fix now/);
  assert.match(markdown, /Interface design: Working well/);
  assert.match(markdown, /Product simplicity and journeys: Not applicable/);
  assert.match(markdown, /Findings \(3, all shown\)/);
  assert.match(markdown, /What is working well \/ Keep as is/);
  assert.match(markdown, /never sent to SlopCheck servers or retained/);
  assert.match(markdown, /Gitleaks/);
  assert.match(markdown, /Share: https:/);
  assert.doesNotMatch(markdown, /blur|unlock|log in|post on X|Risk index/i);
});

test("upgrade panel names exact unread files and container-only tools", () => {
  const tree = { paths: ["a.js", "b.js", "c.js", "docs/readme.md"] };
  const panel = buildUpgradePanel(tree, ["a.js", "c.js"]);
  assert.equal(panel.unreadCount, 2);
  assert.deepEqual(panel.unreadFiles, ["b.js", "docs/readme.md"]);
  for (const tool of ["Gitleaks", "OSV-Scanner (live CVE check)", "Opengrep", "TypeScript AST", "dependency-cruiser", "Impeccable CLI", "Vale", "Multi-page PDF", "Wave 1-3 Markdown backlog"]) {
    assert.ok(panel.containerTools.includes(tool), `missing ${tool}`);
  }
  assert.equal(buildUpgradePanel(tree, tree.paths).unreadCount, 0);
});

test("sponsor routes are excluded and privacy signals suppress the third-party loader", () => {
  for (const path of ["/terms/", "/thanks/", "/report/", "/terms", "/report/checkout", "/terms/?x=1"]) {
    assert.equal(isSponsorRoute(path), true, path);
  }
  for (const path of ["/", "/?repo=a/b", "/methodology/", "/ci/"]) {
    assert.equal(isSponsorRoute(path), false, path);
  }
  assert.equal(isPrivacySignalActive({ doNotTrack: "1" }), true);
  assert.equal(isPrivacySignalActive({ globalPrivacyControl: true }), true);
  assert.equal(isPrivacySignalActive({}), false);
  assert.equal(resolveSponsorMode("direct"), "direct");
  assert.equal(resolveSponsorMode("ethicalads"), "ethicalads");
  assert.equal(resolveSponsorMode("anything"), "off");
  assert.equal(shouldLoadSponsorScript({ mode: "direct" }), false);
  assert.equal(shouldLoadSponsorScript({ mode: "off" }), false);
  assert.equal(shouldLoadSponsorScript({ mode: "ethicalads" }), true);
  assert.equal(shouldLoadSponsorScript({ mode: "ethicalads", dnt: true }), false);
  assert.equal(shouldLoadSponsorScript({ mode: "ethicalads", gpc: true }), false);
});

test("local history is opt-in, browser-local and one-click clearable", () => {
  const store = storageStub();
  assert.equal(historyEnabled(store), false);
  assert.deepEqual(readLocalHistory(store), []);
  setHistoryEnabled(store, true);
  assert.equal(historyEnabled(store), true);
  appendLocalHistory(store, { repoFullName: "acme/app" });
  appendLocalHistory(store, { repoFullName: "acme/other" });
  appendLocalHistory(store, { repoFullName: "acme/app" });
  assert.deepEqual(readLocalHistory(store).map((e) => e.repoFullName), ["acme/app", "acme/other"]);
  clearLocalHistory(store);
  assert.deepEqual(readLocalHistory(store), []);
  setHistoryEnabled(store, false);
  assert.equal(historyEnabled(store), false);
});

test("templates expose accessible, print-safe, zero-cookie markup", () => {
  const home = renderHomePage();
  const terms = renderTermsPage();
  assert.match(home, /<aside class="sponsor-slot" aria-label="Sponsor" data-sponsor-mode="direct">/);
  assert.match(home, /rel="sponsored noopener noreferrer"/);
  assert.match(home, /id="area-cards"/);
  assert.match(home, /id="finding-filters"/);
  assert.match(home, /Copy Markdown summary/);
  assert.match(home, /Save recent scans locally/);
  assert.match(home, /Clear local history/);
  assert.match(home, /never sent to SlopCheck servers or retained/);
  assert.match(home, /What is working well \/ Keep as is/);
  assert.match(home, /\/sponsor\.js/);
  assert.doesNotMatch(home, /id="gauge"|Risk grade|Risk index \(|\bblurred\b/);
  assert.match(terms, /Free browser scan privacy/);
  const privacyStart = terms.indexOf("Free browser scan privacy");
  const privacySection = terms.slice(privacyStart, terms.indexOf("<h2>Liability</h2>", privacyStart));
  assert.match(privacySection, /never cookies/);
  assert.match(privacySection, /rel="sponsored noopener noreferrer"/);
  assert.doesNotMatch(privacySection, /href="\/teardowns|href="\/check\/"/);
});

test("stylesheet hides sponsor in print and applies no blur or social gate", () => {
  const css = readFileSync(new URL("styles.css", new URL("public/", repoPath)), "utf8");
  assert.doesNotMatch(css, /filter\s*:\s*blur|backdrop-filter|blur\(/i);
  assert.match(css, /min-height:\s*96px/);
  const print = css.slice(css.lastIndexOf("@media print"));
  assert.match(print, /\.sponsor-slot/);
  assert.match(print, /display:\s*none\s*!important/);
  assert.match(print, /\.privacy-controls/);
  assert.match(print, /\.filter-row/);
  assert.match(print, /header\.site, footer\.site/);
});

test("real v4 engine output drives the four-area scorecard and complete findings", () => {
  const result = runBrowserAssessment({
    tree: {
      paths: ["package.json", "README.md", "src/index.js", "src/checkout.js"],
      files: {
        "package.json": '{"name":"demo","scripts":{"test":"node --test"}}',
        "README.md": "# Demo\n\nA demo app.",
        "src/index.js": "export const x = 1;\n",
        "src/checkout.js": "const apiKey = 'sk_live_1234567890abcdef';\n",
      },
    },
    meta: { bytesRead: 200, truncated: false },
    repoName: "acme/demo",
  });
  const cards = buildAreaCards(result.assessment);
  assert.equal(cards.length, 4);
  assert.deepEqual(cards.map((c) => c.id), ["engineering", "design", "copywriting", "product"]);
  const findings = buildFindings(result.assessment, result.backlog, { repoFullName: "acme/demo" });
  assert.equal(findings.length, result.assessment.items.filter((i) => i.triage.status !== "suppressed").length);
  for (const finding of findings) {
    assert.ok(VERDICT_VOCABULARY.includes(finding.verdict));
    assert.ok(finding.explanation.length > 0);
    assert.ok(finding.consequence.length > 0);
    assert.ok(finding.agentPrompt.length > 0);
  }
  assert.ok(buildWorkingWell(result.assessment, result.executive).length >= 0);
});
