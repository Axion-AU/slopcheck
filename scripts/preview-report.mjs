#!/usr/bin/env node
/* Preview the paid report against a local directory.
 *
 *   node scripts/preview-report.mjs test/fixtures/messy-repo
 *
 * Packs the directory into a .tar.gz the way codeload does, runs the same
 * extraction, analysis and rendering as the Worker, and writes the PDF to
 * .tmp/report.pdf. Development aid only: not imported by the Worker.
 */

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";

import { analyse } from "../src/analysis.js";
import { extractTarGz } from "../src/repo/tar.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";

const source = resolve(process.argv[2] || "test/fixtures/messy-repo");
const name = basename(source);

const work = await mkdtemp(join(tmpdir(), "slopcheck-preview-"));
const archive = join(work, "repo.tar.gz");
execFileSync(
  "tar",
  [
    "--exclude=.git",
    "--exclude=node_modules",
    "--exclude=.tmp",
    "-czf",
    archive,
    "-C",
    resolve(source, ".."),
    name,
  ],
  { env: { ...process.env, COPYFILE_DISABLE: "1" } }
);
const compressed = new Uint8Array(await readFile(archive));
await rm(work, { recursive: true, force: true });

const tree = await extractTarGz(compressed);
const analysis = analyse({ meta: { truncated: tree.truncated }, paths: tree.paths, files: tree.files });

const report = buildReport({
  repo: { owner: "fixture", repo: name },
  analysis,
  tree,
  orderId: "cs_preview_0001",
  generatedAt: new Date(),
});

const pdf = renderReportPdf(report);
await mkdir(".tmp", { recursive: true });
const out = ".tmp/report.pdf";
const backlogOut = ".tmp/backlog.md";
await writeFile(out, pdf);
await writeFile(backlogOut, report.backlogMarkdown || "", "utf8");

console.log(
  JSON.stringify(
    {
      out,
      backlogOut,
      bytes: pdf.length,
      score: report.score,
      grade: report.grade.label,
      posture: report.decisionPosture && report.decisionPosture.label,
      findings: report.findings.length,
      tickets: report.backlog ? report.backlog.tickets.length : 0,
      plan: report.plan.total,
      inventory: {
        manager: report.inventory.manager,
        licences: report.inventory.licences.length,
        flags: report.inventory.flags.length,
      },
      coverage: report.coverage,
    },
    null,
    2
  )
);
