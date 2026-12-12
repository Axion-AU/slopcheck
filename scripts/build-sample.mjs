/* Generate the website example with the same report builder as paid orders. */

import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { buildReport, serialiseAssessment } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";
import { esc, renderPage, SITE_URL } from "../src/site/layout.js";

export async function generateSampleReportHtml() {
  const paths = ["src/pricing.ts", "src/search-results.ts", "src/search-history.ts", "src/public-filter.ts", "src/staff-filter.ts"];
  const files = Object.fromEntries(await Promise.all(paths.map(async (path) =>
    [path, await readFile(join("test/corpus/deletion-review", path), "utf8")])));
  const tree = { paths, files, bytesRead: Object.values(files).reduce((total, file) => total + Buffer.byteLength(file), 0) };
  const assessment = await runEngineAssessment({
    tree,
    commitSha: "snapshot-example",
    offlineOnly: true,
    disabledTools: ["gitleaks", "opengrep", "oxlint", "dependency-cruiser", "lizard", "trivy-config", "ruff"],
  });
  const report = buildReport({
    repo: { owner: "local", repo: "example" },
    tree,
    assessment,
    orderId: "example",
    generatedAt: new Date("2026-12-05T00:00:00Z"),
  });
  const directory = "public/sample-report";
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(join(directory, "assessment.pdf"), renderReportPdf(report)),
    writeFile(join(directory, "backlog.md"), report.backlogMarkdown),
    writeFile(join(directory, "evidence.json"), serialiseAssessment(report)),
  ]);
  const out = join(directory, "index.html");
  await writeFile(out, renderPage({
    title: "Sample engineering assessment | SlopCheck",
    description: "Download a sample PDF, Markdown backlog and JSON evidence.",
    canonicalPath: "/sample-report/",
    activeNav: "/report/",
    useReportIntake: true,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "headline": "Sample engineering assessment",
      "url": `${SITE_URL}/sample-report/`,
      "publisher": {
        "@type": "Organization",
        "@id": "https://axionventures.com.au/#organization",
        "name": "Axion Ventures",
        "url": "https://axionventures.com.au",
      },
      "inLanguage": "en-AU",
    },
    mainHtml: `
      <section class="page-hero wrap">
        <h1>Sample engineering assessment</h1>
        <p class="lede">This small example shows how the report explains duplicated code and gives you a way to check a proposed removal. It uses test files and a limited set of checks.</p>
        <ul>
          <li><a href="/sample-report/assessment.pdf">PDF assessment</a></li>
          <li><a href="/sample-report/backlog.md">Markdown backlog</a></li>
          <li><a href="/sample-report/evidence.json">JSON evidence</a></li>
        </ul>
        <p><a class="btn" href="/report/#precheck">Get a report for your code (A$79)</a></p>
        <p>Have a private ZIP or several repositories? Check your sources on the report page first. <a href="/#invoice">Request an invoice instead.</a></p>
      </section>
      <section class="block wrap">
        <h2>Sample simplification</h2>
        ${report.backlog.simplifications.map((item) => `<h3>${esc(item.title)}</h3><p>${esc(item.action)}</p>`).join("")}
      </section>`,
  }));
  return { out };
}
