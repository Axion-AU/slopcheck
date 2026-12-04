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
execFileSync("tar", ["-czf", archive, "-C", resolve(source, ".."), name]);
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
await writeFile(out, pdf);

console.log(
  JSON.stringify(
    {
      out,
      bytes: pdf.length,
      pages: undefined,
      score: report.score,
      grade: report.grade.label,
      findings: report.findings.length,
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
