import { test } from "node:test";
import assert from "node:assert/strict";

import { analyse } from "../src/analysis.js";
import { classifyRepository } from "../src/engine/classify.js";
import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../src/engine/schema.js";
import { triageAssessment } from "../src/engine/triage.js";
import { extractTarGz } from "../src/repo/tar.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";
import { buildInventory, licenceKind, LICENCE_KINDS } from "../src/report/inventory.js";
import { buildPlan, describeBand } from "../src/report/plan.js";
import { fixtureTarball } from "./helpers.js";

const FIXED_NOW = new Date("2026-12-05T01:00:00.000Z");

async function fixtureReport() {
  const tree = await extractTarGz(fixtureTarball());
  const analysis = analyse({ meta: { truncated: tree.truncated, fullTree: true }, paths: tree.paths, files: tree.files });
  const report = buildReport({
    repo: { owner: "example", repo: "messy-repo" },
    analysis,
    tree,
    orderId: "cs_test_1",
    generatedAt: FIXED_NOW,
  });
  return { tree, analysis, report };
}

test("the report covers the whole tree, not the 40 file sample", async () => {
  const { tree, report } = await fixtureReport();
  assert.equal(report.coverage.analysedFiles, Object.keys(tree.files).length);
  assert.equal(report.coverage.treeFiles, tree.paths.length);
  assert.ok(report.coverage.analysedFiles >= 7);
  assert.equal(report.coverage.truncated, false);
});

test("the report carries the metadata a buyer and an accountant need", async () => {
  const { report } = await fixtureReport();
  assert.equal(report.meta.repository, "example/messy-repo");
  assert.equal(report.meta.orderId, "cs_test_1");
  assert.equal(report.meta.generatedAt, FIXED_NOW.toISOString());
  assert.equal(report.meta.generatedAtLabel, "5 December 2026");
  assert.equal(report.version, "2.0.0");
  assert.ok(report.score >= 0 && report.score <= 100);
  assert.ok(report.grade.label.length > 0);
});

test("findings are ordered into a plan: severity first, then cheapest", async () => {
  const { report } = await fixtureReport();
  const steps = report.plan.steps;
  assert.ok(steps.length >= 5, `expected several findings, got ${steps.length}`);

  const rank = { high: 3, medium: 2, low: 1 };
  for (let i = 1; i < steps.length; i++) {
    const previous = steps[i - 1];
    const current = steps[i];
    assert.ok(
      rank[previous.severity] >= rank[current.severity],
      `severity went up from ${previous.severity} to ${current.severity} at step ${i + 1}`
    );
    if (previous.severity === current.severity) {
      assert.ok(
        previous.effort.min <= current.effort.min,
        `within ${current.severity}, ${previous.findingId} (${previous.effort.min}h) came before ${current.findingId} (${current.effort.min}h)`
      );
    }
  }

  steps.forEach((step, index) => {
    assert.equal(step.order, index + 1);
    assert.ok(step.effort.min > 0 && step.effort.max >= step.effort.min);
    assert.ok(step.fix.length > 20, "every step says how to fix it");
    assert.ok(step.effort.assumption.length > 20, "every range states its assumption");
  });

  const total = steps.reduce(
    (sum, step) => ({ min: sum.min + step.effort.min, max: sum.max + step.effort.max }),
    { min: 0, max: 0 }
  );
  assert.deepEqual(report.plan.total, total);
  assert.match(report.plan.band, /hours/);
});

test("the one-page summary is short enough to forward", async () => {
  const { report } = await fixtureReport();
  assert.ok(report.summary.headline.length < 220);
  assert.ok(report.summary.lead.length < 700);
  assert.ok(report.summary.topActions.length >= 1 && report.summary.topActions.length <= 3);
  for (const action of report.summary.topActions) {
    assert.ok(action.title);
    assert.ok(action.fix);
    assert.ok(Number.isFinite(action.effort.min));
  }
  assert.equal(report.summary.totals.findings, report.findings.length);
  assert.equal(
    report.summary.totals.high + report.summary.totals.medium + report.summary.totals.low,
    report.findings.length
  );
});

test("the report never claims the code is secure or safe", async () => {
  const { report } = await fixtureReport();
  const claims = [report.summary.headline, report.summary.lead, report.grade.line];
  for (const claim of claims) {
    assert.doesNotMatch(claim, /\bis (?:secure|safe)\b|\bno security issues\b|\bguarantee/i, claim);
  }
  assert.match(report.boundary[0], /not a security audit/i);
  assert.ok(report.boundary.some((line) => /does not mean the software is safe/i.test(line)));
});

test("the grade copy is written for a full-tree report, not the browser sample", async () => {
  const { report } = await fixtureReport();
  assert.doesNotMatch(report.grade.line, /\bsample\b/i);
  // Finding copy is reused from the browser scan; in a paid report no finding
  // may describe its evidence as a sample or an unsampled file.
  for (const finding of report.findings) {
    // ".env.sample" is a file name, not a description of the evidence.
    const copy = [finding.checked, finding.why, finding.limitation]
      .join(" ")
      .replace(/\.env\.sample/g, "");

    assert.doesNotMatch(copy, /\bsample\b|unsampled|40-file/i, `${finding.id}: ${copy}`);
  }
});

test("the dependency inventory reads the manifest and the lockfile", async () => {
  const { report } = await fixtureReport();
  const inv = report.inventory;
  assert.equal(inv.manager, "npm");
  assert.equal(inv.lockfilePath, "package-lock.json");
  assert.equal(inv.resolved.parsed, true);
  assert.equal(inv.declared.prod, 3);
  assert.equal(inv.declared.dev, 1);
  assert.ok(inv.resolved.count >= 5);
  assert.equal(inv.licences.find((row) => row.licence === "MIT").count, 2);
  assert.equal(inv.rootLicence, null, "the fixture declares no licence");
});

test("strong copyleft in production and wildcard ranges are flagged", async () => {
  const { report } = await fixtureReport();
  const flags = report.inventory.flags;
  const gpl = flags.find((flag) => flag.name === "gpl-thing");
  assert.ok(gpl, "the GPL dependency is flagged");
  assert.equal(gpl.severity, "high");
  assert.match(gpl.reason, /copyleft/i);

  const wildcard = flags.find((flag) => flag.name === "lodash");
  assert.ok(wildcard, "the * range is flagged");
  assert.equal(wildcard.severity, "medium");

  const noLicence = flags.find((flag) => flag.name === "(package.json)");
  assert.ok(noLicence, "the project's own missing licence is flagged");
});

test("licence classification covers the common cases", () => {
  assert.equal(licenceKind("MIT"), LICENCE_KINDS.PERMISSIVE);
  assert.equal(licenceKind("Apache-2.0"), LICENCE_KINDS.PERMISSIVE);
  assert.equal(licenceKind("(MIT OR Apache-2.0)"), LICENCE_KINDS.PERMISSIVE);
  assert.equal(licenceKind("LGPL-3.0-only"), LICENCE_KINDS.WEAK_COPYLEFT);
  assert.equal(licenceKind("GPL-3.0-only"), LICENCE_KINDS.STRONG_COPYLEFT);
  assert.equal(licenceKind("AGPL-3.0-or-later"), LICENCE_KINDS.STRONG_COPYLEFT);
  assert.equal(licenceKind("SEE LICENSE IN LICENSE.md"), LICENCE_KINDS.UNKNOWN);
  assert.equal(licenceKind(null), LICENCE_KINDS.UNKNOWN);
});

test("an empty tree produces an honest report instead of throwing", () => {
  const report = buildReport({
    repo: { owner: "example", repo: "empty" },
    analysis: analyse({ paths: [], files: {} }),
    tree: { paths: [], files: {}, truncated: false, bytesRead: 0 },
    orderId: "cs_empty",
    generatedAt: FIXED_NOW,
  });
  assert.equal(report.findings.length, 0);
  assert.equal(report.score, 0);
  assert.equal(report.plan.steps.length, 0);
  assert.match(report.plan.band, /No remediation work/i);
  assert.match(report.summary.headline, /floor of what these checks can say/i);
});

test("report fallback grade floors tone at medium on a high-severity finding", () => {
  const paths = ["package.json", "package-lock.json", "src/config.js", "test/a.test.js"];
  const files = {
    "package.json": JSON.stringify({ name: "x", scripts: { test: "node --test" } }),
    "package-lock.json": "{}",
    "src/config.js": 'const apiKey = "sk-live-abcdefghijklmnopqrstuvwx";\n',
    "test/a.test.js": 'import test from "node:test";\n',
  };
  const analysis = analyse({ paths, files });
  assert.equal(analysis.grade.tone, "medium");
  // Fallback path: no analysis.grade and a low score must not lose the floor.
  const report = buildReport({
    repo: { owner: "example", repo: "secret-repo" },
    analysis: { ...analysis, grade: undefined, score: 5 },
    tree: { paths, files, truncated: false, bytesRead: 0 },
    orderId: "cs_floor",
    generatedAt: FIXED_NOW,
  });
  assert.ok(report.findings.some((f) => f.severity === "high"));
  assert.equal(report.grade.tone, "medium");
});

test("a manifest with no lockfile reports unknown versions rather than inventing them", () => {
  const inventory = buildInventory({
    paths: ["package.json"],
    files: { "package.json": JSON.stringify({ dependencies: { react: "^18.0.0" } }) },
  });
  assert.equal(inventory.manager, "none");
  assert.equal(inventory.resolved.parsed, false);
  assert.equal(inventory.resolved.count, 0);
  assert.equal(inventory.unknownCount, 1);
  assert.match(inventory.limits, /only declared ranges/i);
});

test("a pnpm lockfile is detected but not guessed at", () => {
  const inventory = buildInventory({
    paths: ["package.json", "pnpm-lock.yaml"],
    files: {
      "package.json": JSON.stringify({ dependencies: { react: "^18.0.0" } }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    },
  });
  assert.equal(inventory.manager, "pnpm");
  assert.equal(inventory.resolved.parsed, false);
  assert.match(inventory.limits, /only parses npm lockfiles/i);
});

test("populated pnpm and yarn lockfiles resolve package versions honestly without inventing licences", () => {
  const pnpmInv = buildInventory({
    paths: ["package.json", "pnpm-lock.yaml"],
    files: {
      "package.json": JSON.stringify({ dependencies: { react: "^18.2.0", zod: "^3.23.0" } }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\npackages:\n  react@18.3.1:\n    resolution: {integrity: sha512-x}\n  '@scope/pkg@1.0.0':\n    resolution: {integrity: sha512-y}\n",
    },
  });
  assert.equal(pnpmInv.manager, "pnpm");
  assert.equal(pnpmInv.resolved.parsed, true);
  assert.equal(pnpmInv.resolved.count, 2);
  assert.match(pnpmInv.limits, /do not embed SPDX licence metadata/i);

  const yarnInv = buildInventory({
    paths: ["package.json", "yarn.lock"],
    files: {
      "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" } }),
      "yarn.lock": '# yarn lockfile v1\n\nexpress@^4.18.0:\n  version "4.19.2"\n',
    },
  });
  assert.equal(yarnInv.manager, "yarn");
  assert.equal(yarnInv.resolved.parsed, true);
  assert.equal(yarnInv.resolved.count, 1);
});

test("plan effort bands read as hours and days", () => {
  assert.match(describeBand({ min: 0, max: 0 }), /No remediation work/);
  assert.match(describeBand({ min: 4, max: 12 }), /4 to 12 hours/);
});

test("a finding with no standard remedy still gets a sized step", () => {
  const plan = buildPlan([{ id: "unknown-check", severity: "medium", points: 5, title: "Something new" }]);
  assert.equal(plan.steps.length, 1);
  assert.ok(plan.steps[0].effort.min > 0);
  assert.match(plan.steps[0].fix, /Triage/);
});

test("buildInventory ignores fixture lockfiles when root package.json has no root lockfile", () => {
  const inv = buildInventory({
    paths: ["package.json", "test/fixtures/messy-repo/package-lock.json"],
    files: {
      "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" } }),
      "test/fixtures/messy-repo/package-lock.json": JSON.stringify({
        packages: {
          "node_modules/gpl-thing": { version: "1.0.0", license: "GPL-3.0-only" },
        },
      }),
    },
  });
  assert.equal(inv.manager, "none");
  assert.equal(inv.lockfilePath, null);
  assert.equal(inv.flags.some((f) => f.name === "gpl-thing"), false);
});

test("v3 adjudicated report nulls legacy score/grade and embeds clickable GitHub and Contents links in PDF", () => {
  const tree = {
    paths: ["src/index.ts", "package.json", "tsconfig.json"],
    files: {
      "src/index.ts": "export const ok = true;\n",
      "package.json": '{"name":"ex","private":true}',
      "tsconfig.json": '{"compilerOptions":{"strict":true}}',
    },
    truncated: false,
    bytesRead: 100,
  };
  const profile = classifyRepository(tree);
  const scannerRuns = [
    { tool: "gitleaks", version: "8.30.1", status: SCANNER_STATUS.OK, findingsCount: 1, durationMs: 20 },
  ];
  const rawEvidence = [
    makeEvidenceItem({
      tool: { name: "gitleaks", version: "8.30.1" },
      ruleId: "stripe-access-token",
      dimension: DIMENSIONS.SECRETS_SECURITY,
      path: "src/index.ts",
      startLine: 1,
      classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
      severity: "high",
      title: "Stripe live secret literal",
      summary: "Stripe key found in production file.",
    }),
  ];
  const triaged = triageAssessment({ profile, scannerRuns, rawEvidence });
  const analysis = analyse({ meta: { fullTree: true, truncated: false }, paths: tree.paths, files: tree.files });
  const assessment = { version: "3.1.0", commitSha: "abc1234", profile, scannerRuns, triaged };

  const report = buildReport({
    repo: { owner: "example", repo: "app" },
    analysis,
    tree,
    assessment,
    orderId: "cs_v3_test",
    generatedAt: FIXED_NOW,
  });

  assert.equal(report.version, "3.1.0");
  assert.equal(report.score, null);
  assert.equal(report.grade, null);
  assert.ok(report.adjudicated);
  assert.equal(report.adjudicated.counts.fixNow, 1);
  assert.equal(report.adjudicated.nextAction.id, "SLOP-01");

  const pdfBytes = renderReportPdf(report);
  const pdfText = new TextDecoder("latin1").decode(pdfBytes);
  const decodedContent = [...pdfText.matchAll(/<([0-9A-F]+)> Tj/g)]
    .map((m) => Buffer.from(m[1], "hex").toString("latin1"))
    .join("\n");

  assert.match(decodedContent, /Your engineering assessment/);
  assert.match(decodedContent, /Contents/);
  assert.match(decodedContent, /Engineering backlog/);
  assert.doesNotMatch(decodedContent, /RISK SCORE|\/ 100|ASD-STE100|under 2 minutes/);
  assert.match(pdfText, /\/S \/URI/);
  assert.match(pdfText, /https:\/\/github\.com\/example\/app\/blob\//);
  assert.match(pdfText, /\/Dest \[\d+ 0 R \/XYZ null /);
});

test("a founder can follow the purpose, practical consequence and starting prompt without technical terms", async () => {
  const { buildExecutiveOverview } = await import("../src/report/executive.js");
  const overview = buildExecutiveOverview({
    classification: { applicationType: "civic-governance-app", documentedFeatures: ["Proposals", "Published policy", "Member account"] },
    adjudicated: { immediateActions: [{}], workingWell: ["TypeScript strict mode is enabled.", "CI workflows define automated test commands."] },
    backlog: {
      tickets: [{ kind: "remediation", tools: ["osv-scanner (example advisory)"] }],
      simplifications: [{ title: "Searches repeat the same field list" }],
    },
  });
  assert.match(overview.purpose, /take part in proposals.*published policies.*membership/);
  assert.match(overview.first.why, /people using the app/);
  assert.match(overview.simplifications[0].why, /different results depending on which page/);
  assert.match(overview.simplifications[0].keep, /who can see the results/);
  assert.match(overview.startingPrompt, /first confirmed fix.*one small change.*what passed/);
  assert.doesNotMatch(JSON.stringify(overview), /scanner|compiler|CVE|CI workflow|dependency|regex|TypeScript|lockfile|complexity|static analysis/i);
});
