#!/usr/bin/env node
/* Run the full SlopCheck v3 multi-scanner assessment against a local
 * directory or public GitHub repository and write PDF + Markdown deliverables.
 *
 * Usage:
 *   node scripts/run-assessment.mjs Fusion-Party-Aus/Engage --out .tmp/engage-v3
 *   node scripts/run-assessment.mjs . --out .tmp/slopcheck-v3
 *   node scripts/run-assessment.mjs snapshot.tar.gz --archive --repo owner/repo --out .tmp/snapshot
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { parseRepo } from "../src/analysis.js";
import { DEFAULT_LIMITS, fetchPinnedRepository } from "../src/repo/tar.js";
import { safeExtractTarGz } from "../runner/safe-extract.js";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { buildReport, serialiseAssessment } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";

const target = process.argv[2] || ".";
const option = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? null : process.argv[index + 1];
};
const outPrefix = option("--out") || ".tmp/v3-report";
const repoOverride = option("--repo") ? parseRepo(option("--repo")) : null;
if (option("--repo") && !repoOverride) throw new Error("--repo expects owner/repository");

let repoInfo;
let compressed;
let commitSha;
let sourceKind;

if (process.argv.includes("--archive")) {
  if (!repoOverride) throw new Error("--archive requires --repo owner/repository");
  repoInfo = repoOverride;
  if ((await stat(target)).size > DEFAULT_LIMITS.maxCompressedBytes) throw new Error("Archive exceeds the read limit");
  compressed = await readFile(target);
  sourceKind = "local archive";
} else if (existsSync(resolve(target))) {
  const srcDir = await realpath(target);
  if (process.env.SLOPCHECK_IN_CONTAINER === "1" && srcDir === "/app") {
    throw new Error("The image contains the runner build context. Mount a repository snapshot separately.");
  }
  const name = basename(srcDir);
  repoInfo = repoOverride || { owner: "local", repo: name };
  const work = await mkdtemp(join(tmpdir(), "slopcheck-pack-"));
  try {
    const archive = join(work, "repo.tar.gz");
    execFileSync(
      "tar",
      ["--exclude=.git", "--exclude=node_modules", "--exclude=.tmp", "-czf", archive, "-C", dirname(srcDir), name],
      { env: { ...process.env, COPYFILE_DISABLE: "1" } }
    );
    if ((await stat(archive)).size > DEFAULT_LIMITS.maxCompressedBytes) throw new Error("Archive exceeds the read limit");
    compressed = await readFile(archive);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  sourceKind = "local directory";
} else {
  repoInfo = parseRepo(target);
  if (!repoInfo) throw new Error(`Invalid local path or GitHub repository: ${target}`);
  ({ compressed, commitSha } = await fetchPinnedRepository({ ...repoInfo, token: process.env.GITHUB_TOKEN }));
  sourceKind = "GitHub commit";
}

const started = Date.now();
const workDir = await mkdtemp(join(tmpdir(), "slopcheck-assess-"));
try {
  const tree = await safeExtractTarGz(compressed, {}, workDir);
  if (commitSha && tree.archiveCommit && tree.archiveCommit !== commitSha) {
    throw new Error("The archive revision differs from the resolved GitHub revision.");
  }
  const expected = option("--expect-commit");
  if (expected && expected !== (commitSha || tree.archiveCommit)) throw new Error("Archive commit could not be verified");
  if (tree.archiveCommit && !commitSha) sourceKind = "Git archive";
  commitSha ||= tree.archiveCommit;
  const ref = commitSha || `snapshot-${tree.archiveSha256.slice(0, 12)}`;
  tree.snapshot = { kind: sourceKind, sha256: tree.archiveSha256 };
  const assessment = await runEngineAssessment({ tree, workDir, commitSha: ref, offlineOnly: process.argv.includes("--offline") });
  const report = buildReport({
    repo: repoInfo,
    tree,
    orderId: `v3_${repoInfo.repo}`,
    generatedAt: new Date(),
    assessment,
  });
  const pdf = renderReportPdf(report);

  await mkdir(resolve(outPrefix, ".."), { recursive: true });
  const pdfPath = `${outPrefix}.pdf`;
  const mdPath = `${outPrefix}-backlog.md`;
  const assessmentPath = `${outPrefix}-assessment.json`;
  const jsonPath = `${outPrefix}-metrics.json`;

  await writeFile(pdfPath, pdf);
  await writeFile(mdPath, report.backlogMarkdown || "", "utf8");
  await writeFile(assessmentPath, serialiseAssessment(report), "utf8");

  const summary = {
    repository: report.meta.repository,
    ref: report.meta.ref,
    snapshot: report.meta.snapshot,
    assessmentProfile: report.assessmentProfile,
    durationMs: Date.now() - started,
    resourceMetrics: assessment.resourceMetrics,
    verdict: report.adjudicated ? report.adjudicated.verdictLabel : report.decisionPosture?.label,
    classification: {
      applicationType: report.classification.applicationType,
      interfacePurpose: report.classification.interfacePurpose,
      languages: report.classification.languages,
      frameworks: report.classification.frameworks,
      packageManagers: report.classification.packageManagers,
      effectiveStrict: report.classification.tsconfig.effectiveStrict,
      roleCounts: report.classification.roleCounts,
    },
    coverage: report.coverage,
    scannerRuns: report.scannerRuns,
    areas: report.areas,
    dimensions: (report.dimensions || []).map((d) => ({
      id: d.id,
      status: d.status,
      confirmed: d.confirmedCount,
      inferred: d.inferredCount,
      improvements: d.improvementCount ?? d.optionalCount ?? 0,
      observations: d.observationCount,
    })),
    counts: {
      confirmedDefects: assessment.triaged.confirmedDefects.length,
      inferredRisks: assessment.triaged.inferredRisks.length,
      recommendedSimplifications: (assessment.triaged.recommendedSimplifications || []).length,
      optionalImprovements: assessment.triaged.optionalImprovements.length,
      observations: assessment.triaged.observations.length,
      corroboratedHotspots: assessment.triaged.corroboratedHotspots.length,
      ticketsTotal: report.backlog.tickets.length,
      remediationTickets: report.backlog.tickets.filter((t) => t.kind === "remediation").length,
      simplificationTickets: report.backlog.tickets.filter((t) => t.kind === "simplification").length,
      investigationTickets: report.backlog.tickets.filter((t) => t.kind === "investigation").length,
    },
    files: { pdfPath, mdPath, assessmentPath, jsonPath, pdfBytes: pdf.length },
  };
  await writeFile(jsonPath, JSON.stringify(summary, null, 2), "utf8");
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await rm(workDir, { recursive: true, force: true });
}
