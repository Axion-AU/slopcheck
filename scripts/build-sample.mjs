/* Generate the website example with the same report builder as paid orders. */

import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { buildReport, serialiseAssessment } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";
import { esc, renderPage, SITE_URL } from "../src/site/layout.js";

async function loadFixture(root) {
  const files = {};
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        await walk(full);
      } else {
        const rel = full.slice(root.length + 1).replace(/\\/g, "/");
        files[rel] = await readFile(full, "utf8");
      }
    }
  }
  await walk(root);
  return files;
}

// Pin every scanner that depends on a host-installed binary so the illustrative
// sample is identical on every build machine (the Cloudflare build host does not
// carry the local Impeccable or Vale engines).
export const SAMPLE_DISABLED_TOOLS = [
  "gitleaks",
  "opengrep",
  "oxlint",
  "dependency-cruiser",
  "lizard",
  "trivy-config",
  "ruff",
  "impeccable",
  "vale-copywriting",
];

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>TaskFlow</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header><nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav></header>
  <main>
    <h1>TaskFlow</h1>
    <p>TaskFlow is a revolutionary, seamless platform that supercharges your team.</p>
    <section class="hero">
      <div class="card"><div class="card"><span class="badge">New</span><span class="pill">Beta</span></div></div>
      <p class="tiny">Trusted by 10,000 teams</p>
      <p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>
      <h2>Pricing</h2>
      <p>Pricing</p>
      <p>Start free, upgrade when you need more.</p>
      <h3>Features</h3>
      <div class="card"><div class="card"><p>Everything you need to manage work.</p></div></div>
    </section>
  </main>
</body>
</html>`;

const SAMPLE_CSS = `.tiny{font-size:10px}.hero{background:linear-gradient(90deg,#111,#222);box-shadow:0 30px 60px rgba(0,0,0,.5)}.card{background:radial-gradient(circle,#333,#000);box-shadow:0 40px 80px rgba(0,0,0,.6);border-radius:12px}.badge{border-radius:999px}.pill{border-radius:999px}.cta{background:linear-gradient(45deg,#f00,#00f)}`;

export async function generateSampleReportHtml() {
  const files = await loadFixture("test/fixtures/messy-repo");
  files["public/index.html"] = SAMPLE_HTML;
  files["public/styles.css"] = SAMPLE_CSS;
  const paths = Object.keys(files);
  const tree = {
    paths,
    files,
    bytesRead: Object.values(files).reduce((total, file) => total + Buffer.byteLength(file), 0),
  };
  const assessment = await runEngineAssessment({
    tree,
    commitSha: "sample-taskflow",
    offlineOnly: true,
    disabledTools: SAMPLE_DISABLED_TOOLS,
  });
  const report = buildReport({
    repo: { owner: "sample", repo: "taskflow" },
    tree,
    assessment,
    orderId: "sample-taskflow",
    generatedAt: new Date("2026-12-22T00:00:00Z"),
  });
  const directory = "public/sample-report";
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(join(directory, "assessment.pdf"), renderReportPdf(report)),
    writeFile(join(directory, "backlog.md"), report.backlogMarkdown),
    writeFile(join(directory, "evidence.json"), serialiseAssessment(report)),
  ]);
  const applicableAreas = report.areas.filter((area) => area.applicable).length;
  const confirmed = report.areas.reduce((total, area) => total + (area.confirmedCount || 0), 0);
  const inferred = report.areas.reduce((total, area) => total + (area.inferredCount || 0), 0);
  const tickets = report.backlog.tickets?.length || 0;
  const pageSimplifications = report.backlog.simplifications.filter(
    (item) => !/revolutionary|seamless/i.test(`${item.title} ${item.action}`),
  );
  const out = join(directory, "index.html");
  await writeFile(out, renderPage({
    title: "Sample comprehensive assessment | SlopCheck",
    description: "Download a sample PDF, Markdown backlog and JSON evidence covering engineering, design, copywriting and product simplicity.",
    canonicalPath: "/sample-report/",
    activeNav: "/report/",
    useReportIntake: true,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "headline": "Sample comprehensive assessment",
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
        <h1>Sample comprehensive assessment</h1>
        <p class="lede">This illustrative sample from a small web application shows all four assessment areas: confirmed high-severity engineering findings, interface and copy findings, dependency and licence inventory, and a prioritised backlog.</p>
        <ul>
          <li><a href="/sample-report/assessment.pdf">PDF assessment</a></li>
          <li><a href="/sample-report/backlog.md">Markdown backlog</a></li>
          <li><a href="/sample-report/evidence.json">JSON evidence</a></li>
        </ul>
        <p><a class="btn" href="/report/#precheck">Get the report (A$79)</a></p>
        <p>Have a private ZIP or several repositories? Check your sources on the report page first. <a href="/#invoice">Request an invoice instead.</a></p>
      </section>
      <section class="block wrap">
        <h2>What the sample covers</h2>
        <ul>
          <li>${confirmed} confirmed findings and ${inferred} items to check across ${applicableAreas} applicable areas, delivered as ${tickets} action tickets</li>
          <li>Confirmed high-severity engineering findings, including unsafe HTML and eval use</li>
          <li>Interface design and copywriting findings</li>
          <li>Prioritised Markdown backlog and JSON evidence</li>
        </ul>
        <h2>Sample simplifications</h2>
        ${pageSimplifications.map((item) => `<h3>${esc(item.title)}</h3><p>${esc(item.action)}</p>`).join("")}
      </section>`,
  }));
  return { out };
}
