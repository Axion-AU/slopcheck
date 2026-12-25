import { test } from "node:test";
import assert from "node:assert/strict";

import { analyse } from "../src/analysis.js";
import { deterministicSynthesis } from "../src/engine/reasoning.js";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { extractTarGz } from "../src/repo/tar.js";
import { areaDetailLine } from "../src/report/diagrams.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";
import { SAMPLE_DISABLED_TOOLS } from "../scripts/build-sample.mjs";
import { fixtureTarball } from "./helpers.js";

const FIXED_NOW = new Date("2026-12-26T00:00:00.000Z");

function pdfText(pdfBytes) {
  const pdf = new TextDecoder("latin1").decode(pdfBytes);
  return [...pdf.matchAll(/<([0-9A-F]+)> Tj/g)]
    .map((match) => Buffer.from(match[1], "hex").toString("latin1"))
    .join("\n")
    .replace(/\s+/g, " ");
}

async function deterministicFixtureAssessment() {
  const tree = await extractTarGz(fixtureTarball());
  const assessment = await runEngineAssessment({
    tree,
    commitSha: "abc1234",
    offlineOnly: true,
    disabledTools: SAMPLE_DISABLED_TOOLS,
  });
  return { tree, assessment };
}

test("area cards break down the same ticket count they prefix", async () => {
  const { tree, assessment } = await deterministicFixtureAssessment();
  const report = buildReport({
    repo: { owner: "example", repo: "messy-repo" },
    tree,
    assessment,
    orderId: "cs_truth_areas",
    generatedAt: FIXED_NOW,
  });
  const content = pdfText(renderReportPdf(report));
  const tickets = report.backlog.tickets;

  const labels = [
    ["remediation", "fix now"],
    ["investigation", "to check"],
    ["simplification", "to simplify"],
  ];
  for (const area of report.areas.filter((item) => item.applicable)) {
    const areaTickets = tickets.filter((ticket) => (ticket.area || "engineering") === area.id);
    if (areaTickets.length === 0) continue;
    const parts = labels
      .map(([kind, label]) => [kind, label, areaTickets.filter((ticket) => ticket.kind === kind).length])
      .filter(([, , count]) => count > 0)
      .map(([, label, count]) => `${count} ${label}`);
    const expected = `${areaTickets.length} ticket${areaTickets.length === 1 ? "" : "s"} (${parts.join(", ")})`;
    assert.ok(content.includes(expected), `PDF carries "${expected}"`);
  }

  for (const match of content.matchAll(/(\d+) tickets? \(((?:\d+ (?:fix now|to check|to simplify|other)(?:, )?)+)\)/g)) {
    const stated = Number(match[1]);
    const summed = match[2].match(/\d+/g).map(Number).reduce((a, b) => a + b, 0);
    assert.equal(summed, stated, `ticket breakdown adds up: ${match[0]}`);
  }
});

test("singular observation copy is grammatical in the totals and Appendix C", async () => {
  const { tree, assessment } = await deterministicFixtureAssessment();
  const observations = assessment.triaged.observations.length;
  assert.equal(observations, 1, "fixture has one non-blocking observation");
  const report = buildReport({
    repo: { owner: "example", repo: "messy-repo" },
    tree,
    assessment,
    orderId: "cs_truth_obs",
    generatedAt: FIXED_NOW,
  });
  const content = pdfText(renderReportPdf(report));
  assert.match(content, /\(1 non-blocking observation in Appendix C\)/);
  assert.doesNotMatch(content, /non-blocking observations in Appendix C/);
  assert.match(content, /1 observation was reviewed and kept out of actionable defects/);
  assert.doesNotMatch(content, /1 observation were reviewed/);
});

test("the legacy report layout states the same effort total as its cover and backlog", async () => {
  const tree = await extractTarGz(fixtureTarball());
  const analysis = analyse({ meta: { truncated: tree.truncated, fullTree: true }, paths: tree.paths, files: tree.files });
  const report = buildReport({
    repo: { owner: "example", repo: "messy-repo" },
    analysis,
    tree,
    orderId: "cs_truth_legacy",
    generatedAt: FIXED_NOW,
  });
  const content = pdfText(renderReportPdf(report));
  const backlogBand = `${report.backlog.totalEffort.min} to ${report.backlog.totalEffort.max} hours`;
  assert.ok(content.includes(backlogBand), `summary carries the backlog band "${backlogBand}"`);
  const planBand = `${report.plan.total.min} to ${report.plan.total.max} hours`;
  if (planBand !== backlogBand) {
    assert.ok(!content.includes(planBand), `summary does not contradict the backlog with "${planBand}"`);
  }
  assert.ok(
    content.includes(`${report.backlog.totalEffort.min}-${report.backlog.totalEffort.max} h`),
    "cover carries the backlog total"
  );
});

test("the sample report pins scanners that depend on host-installed binaries", () => {
  assert.ok(SAMPLE_DISABLED_TOOLS.includes("impeccable"));
  assert.ok(SAMPLE_DISABLED_TOOLS.includes("vale-copywriting"));
});

test("area cards count tickets by kind for singular, unknown and signal-only cases", () => {
  const signals = { applicable: true, confirmedCount: 9, inferredCount: 9, simplificationCount: 9 };
  assert.equal(areaDetailLine(signals, [{ kind: "remediation" }]), "1 ticket (1 fix now)");
  assert.equal(areaDetailLine(signals, [{ kind: "investigation" }]), "1 ticket (1 to check)");
  assert.equal(areaDetailLine(signals, [{ kind: "simplification" }]), "1 ticket (1 to simplify)");
  assert.equal(areaDetailLine(signals, [{ kind: "unexpected-kind" }]), "1 ticket (1 other)");
  assert.equal(
    areaDetailLine({ applicable: true, confirmedCount: 0, inferredCount: 0, simplificationCount: 0 }, [{ kind: "investigation" }]),
    "1 ticket (1 to check)"
  );
  assert.equal(
    areaDetailLine({ applicable: true, confirmedCount: 2, inferredCount: 1, simplificationCount: 0 }, []),
    "2 fix now  |  1 to check"
  );
  assert.equal(areaDetailLine({ applicable: false }), "Not applicable to this type of software.");
});

test("one non-blocking observation is singular in the deterministic reasoning note", () => {
  const note = deterministicSynthesis({
    profile: { applicationType: "web-app", languages: ["JavaScript"], frameworks: [] },
    triaged: { confirmedDefects: [], inferredRisks: [], coverageGaps: [], observations: [{}] },
  }).executiveNote;
  assert.match(note, /1 non-blocking observation\./);
  assert.doesNotMatch(note, /1 non-blocking observations/);
});


