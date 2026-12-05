#!/usr/bin/env node
/* Regression evaluation harness across offline corpus fixtures in test/corpus/
 * and optional `--live` validation against finneh4249/f1-results-tracker.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { safeExtractTarGz } from "../runner/safe-extract.js";
import { fetchRepository } from "../src/repo/tar.js";
import { DIMENSIONS } from "../src/engine/schema.js";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";

async function assessTreeArchive({ compressed, owner, repo }) {
  const workDir = await mkdtemp(join(tmpdir(), "slopcheck-corpus-work-"));
  try {
    const tree = await safeExtractTarGz(compressed, {}, workDir);
    const assessment = await runEngineAssessment({ tree, workDir });
    const report = buildReport({
      repo: { owner, repo },
      tree,
      orderId: `eval_${repo}`,
      generatedAt: new Date("2026-04-01T00:00:00Z"),
      assessment,
    });
    const pdf = renderReportPdf(report);
    return { tree, assessment, report, pdf };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function assessFixture(fixtureName) {
  const srcDir = resolve("test/corpus", fixtureName);
  const packDir = await mkdtemp(join(tmpdir(), "slopcheck-corpus-pack-"));
  try {
    const archive = join(packDir, "repo.tar.gz");
    execFileSync(
      "tar",
      ["--exclude=.git", "--exclude=node_modules", "-czf", archive, "-C", resolve(srcDir, ".."), fixtureName],
      { env: { ...process.env, COPYFILE_DISABLE: "1" } }
    );
    const compressed = new Uint8Array(await readFile(archive));
    return assessTreeArchive({ compressed, owner: "corpus", repo: fixtureName });
  } finally {
    await rm(packDir, { recursive: true, force: true });
  }
}

const results = {};

// 1. healthy-astro-ts
{
  const { assessment, report, pdf } = await assessFixture("healthy-astro-ts");
  assert.ok(pdf.length > 5000, "healthy-astro-ts PDF rendered");
  assert.equal(report.score, null, "v3 adjudicated report drops legacy score");
  assert.equal(report.grade, null, "v3 adjudicated report drops legacy grade");
  assert.equal(report.classification.tsconfig.effectiveStrict, true, "healthy-astro-ts inherits astro strict");
  assert.ok(report.classification.frameworks.includes("Astro"));
  assert.equal(
    assessment.triaged.confirmedDefects.length,
    0,
    `healthy-astro-ts expected 0 confirmed defects, got ${JSON.stringify(assessment.triaged.confirmedDefects.map((f) => `${f.ruleId}:${f.path}`))}`
  );
  const ticketText = report.backlog.tickets.map((t) => `${t.id}:${t.kind}:${t.title}`);
  assert.ok(!ticketText.some((t) => /strict mode|rotate|circular|type-only/i.test(t)), `Unexpected FP tickets: ${ticketText.join(", ")}`);
  assert.ok(!report.backlog.tickets.some((t) => /pricing/i.test(t.title)));
  results["healthy-astro-ts"] = {
    verdict: report.adjudicated.verdictLabel,
    strict: report.classification.tsconfig.effectiveStrict,
    confirmed: assessment.triaged.confirmedDefects.length,
    inferred: assessment.triaged.inferredRisks.length,
    tickets: report.backlog.tickets.length,
    scanners: report.scannerRuns.map((s) => `${s.tool}:${s.status}`),
  };
}

// 2. defective-node-app
{
  const { assessment, report, pdf } = await assessFixture("defective-node-app");
  assert.ok(pdf.length > 5000, "defective-node-app PDF rendered");
  assert.equal(report.classification.tsconfig.effectiveStrict, false);
  const allFindings = [
    ...assessment.triaged.confirmedDefects,
    ...assessment.triaged.inferredRisks,
  ];
  const hasCycle = allFindings.some((f) => f.dimension === DIMENSIONS.ARCHITECTURE_COMPLEXITY && /cycle|circular/i.test(`${f.title} ${f.ruleId} ${f.summary}`));
  const hasCcn = assessment.triaged.observations.some((f) => f.dimension === DIMENSIONS.ARCHITECTURE_COMPLEXITY && /complexity|ccn|calculateInvoiceTotal/i.test(`${f.title} ${f.ruleId} ${f.summary}`));
  const hasStrict = allFindings.some((f) => f.dimension === DIMENSIONS.TYPE_CORRECTNESS && /strict/i.test(`${f.title} ${f.ruleId}`));
  const hasXss = allFindings.some((f) => /innerHTML|xss/i.test(`${f.title} ${f.ruleId} ${f.summary}`));
  const hasVulnDep = allFindings.some((f) => f.tool?.name === "osv-scanner" || /lodash|CVE-|GHSA-/i.test(`${f.title} ${f.ruleId} ${f.summary}`));
  const hasNoTests = allFindings.some((f) => f.dimension === DIMENSIONS.TESTING_CI && /no automated test|no.*test/i.test(`${f.title} ${f.ruleId}`));

  assert.ok(hasCycle && hasCcn && hasStrict && hasXss && hasVulnDep && hasNoTests);
  assert.ok(!assessment.triaged.confirmedDefects.some((f) => f.tool?.name === "lizard"), "Lizard CCN should be inferred_risk, never confirmed_defect");
  assert.ok(report.backlogMarkdown.includes("OSV.dev") && report.backlogMarkdown.includes("CC-BY-4.0"));

  results["defective-node-app"] = {
    verdict: report.adjudicated.verdictLabel,
    confirmed: assessment.triaged.confirmedDefects.length,
    inferred: assessment.triaged.inferredRisks.length,
    tickets: report.backlog.tickets.length,
    detected: { hasCycle, hasCcn, hasStrict, hasXss, hasVulnDep, hasNoTests },
    scanners: report.scannerRuns.map((s) => `${s.tool}:${s.status}`),
  };
}

// 3. python-fastapi-service
{
  const { assessment, report, pdf } = await assessFixture("python-fastapi-service");
  assert.ok(pdf.length > 5000);
  assert.ok(report.classification.languages.includes("Python"));
  assert.ok(report.classification.frameworks.includes("FastAPI"));
  assert.equal(report.classification.applicationType, "api-service");
  assert.equal(report.classification.applicableChecks.depcruise.applicable, false);
  assert.equal(report.classification.applicableChecks.oxlint.applicable, false);
  assert.equal(report.classification.applicableChecks.commercialSeoDiscovery.applicable, false);
  assert.equal(report.classification.applicableChecks.ruff.applicable, true);
  assert.ok(!report.backlog.tickets.some((t) => /tsconfig|strict mode|pricing/i.test(t.title)));

  results["python-fastapi-service"] = {
    verdict: report.adjudicated.verdictLabel,
    applicationType: report.classification.applicationType,
    confirmed: assessment.triaged.confirmedDefects.length,
    inferred: assessment.triaged.inferredRisks.length,
    tickets: report.backlog.tickets.length,
    scanners: report.scannerRuns.map((s) => `${s.tool}:${s.status}`),
  };
}

// 4. python-cli-sqlite (mirrors nested src/requirements.txt + pure Python terminal CLI)
{
  const { assessment, report, pdf } = await assessFixture("python-cli-sqlite");
  assert.ok(pdf.length > 5000);
  assert.equal(report.classification.applicationType, "cli-application");
  assert.ok(report.classification.languages.includes("Python"));
  assert.ok(report.classification.packageManagers.includes("python"));
  assert.equal(report.classification.applicableChecks.commercialSeoDiscovery.applicable, false);
  assert.equal(report.classification.applicableChecks.uiDesignAndCopy.applicable, false);
  assert.equal(report.classification.applicableChecks.ruff.applicable, true);
  assert.ok(assessment.triaged.inferredRisks.some((f) => f.ruleId === "no-tests"), "must detect zero test files");

  results["python-cli-sqlite"] = {
    verdict: report.adjudicated.verdictLabel,
    applicationType: report.classification.applicationType,
    packageManagers: report.classification.packageManagers,
    confirmed: assessment.triaged.confirmedDefects.length,
    inferred: assessment.triaged.inferredRisks.length,
    tickets: report.backlog.tickets.length,
    scanners: report.scannerRuns.map((s) => `${s.tool}:${s.status}`),
  };
}

// 5. Optional live validation against finneh4249/f1-results-tracker
if (process.argv.includes("--live")) {
  const compressed = await fetchRepository({ owner: "finneh4249", repo: "f1-results-tracker" });
  const { assessment, report, pdf } = await assessTreeArchive({
    compressed,
    owner: "finneh4249",
    repo: "f1-results-tracker",
  });
  assert.ok(pdf.length > 10_000);
  assert.equal(report.classification.applicationType, "cli-application");
  assert.ok(report.classification.languages.includes("Python"));
  assert.ok(report.classification.packageManagers.includes("python"));
  assert.equal(report.classification.applicableChecks.commercialSeoDiscovery.applicable, false);
  assert.ok(assessment.triaged.inferredRisks.some((f) => f.ruleId === "no-tests"));
  results["live:finneh4249/f1-results-tracker"] = {
    verdict: report.adjudicated.verdictLabel,
    applicationType: report.classification.applicationType,
    analysedFiles: report.coverage.analysedFiles,
    confirmed: assessment.triaged.confirmedDefects.length,
    inferred: assessment.triaged.inferredRisks.length,
    tickets: report.backlog.tickets.length,
    scanners: report.scannerRuns.map((s) => `${s.tool}:${s.status}(${s.durationMs || 0}ms,${s.findingsCount || 0})`),
  };
}

console.log(JSON.stringify(results, null, 2));
