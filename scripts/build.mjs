import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import * as esbuild from "esbuild";

import { generateSampleReportHtml } from "./build-sample.mjs";
import { renderPage, SITE_URL } from "../src/site/layout.js";
import { assessmentGuides, renderAssessmentGuide, renderConsolidatedGuide, renderGuidesIndex } from "../src/site/pages/guides.js";
import { selectGuides } from "../src/site/guides/registry.js";
import { renderHomePage } from "../src/site/pages/home.js";
import { renderReportPage } from "../src/site/pages/report.js";
import { renderMethodologyPage } from "../src/site/pages/methodology.js";
import { renderCiPage } from "../src/site/pages/ci.js";
import { renderTermsPage, renderThanksPage } from "../src/site/pages/terms.js";

await mkdir("public", { recursive: true });
await copyFile("src/analysis.js", "public/analysis.js");

const bundleResult = await esbuild.build({
  entryPoints: ["src/engine/browser-assessment.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  write: false,
  outfile: "public/assessment-engine.js",
});
const bundledCode = bundleResult.outputFiles[0].text;
if (/["']node:[a-z]+["']/.test(bundledCode) || /["']typescript["']/.test(bundledCode)) {
  throw new Error("Browser assessment bundle unexpectedly imported a Node builtin or TypeScript compiler module.");
}
await writeFile("public/assessment-engine.js", bundledCode, "utf8");

const appPath = "public/app.js";
const app = await readFile(appPath, "utf8");
const fixed = app.replace(/from\s+["'](?:\.\.\/)?src\/analysis\.js["']/g, 'from "./analysis.js"');
if (fixed !== app) await writeFile(appPath, fixed);

const benchmark = JSON.parse(await readFile("public/benchmarks/results.json", "utf8"));
const externalRuns = benchmark.externalEvaluation?.evaluated === true
  ? benchmark.externalEvaluation.repositories.filter((run) =>
      run.repository && /^[a-f0-9]{40}$/.test(run.revision) && run.filesAnalysed > 0)
  : [];
const benchmarkAssessments = new Set(externalRuns.map((run) => `${run.repository.toLowerCase()}@${run.revision}`)).size;

const guideSet = selectGuides(assessmentGuides);
for (const exclusion of guideSet.excluded) {
  console.log(`guide excluded: ${exclusion.slug} (${exclusion.reason})`);
}

const pages = [
  { route: "/", file: "public/index.html", html: renderHomePage({ benchmarkAssessments }), indexable: true },
  { route: "/report/", file: "public/report/index.html", html: renderReportPage(), indexable: true },
  { route: "/methodology/", file: "public/methodology/index.html", html: renderMethodologyPage(), indexable: true },
  { route: "/ci/", file: "public/ci/index.html", html: renderCiPage(), indexable: true },
  { route: "/terms/", file: "public/terms/index.html", html: renderTermsPage(), indexable: true },
  { route: "/thanks/", file: "public/thanks/index.html", html: renderThanksPage(), indexable: false },
  { route: "/guides/", file: "public/guides/index.html", html: renderGuidesIndex(guideSet.published), indexable: true },
  ...guideSet.published.map((guide) => ({
    route: `/guides/${guide.slug}/`,
    file: `public/guides/${guide.slug}/index.html`,
    html: renderAssessmentGuide(guide),
    indexable: true,
  })),
  ...guideSet.consolidated.map(({ guide, replacedBy }) => ({
    route: `/guides/${guide.slug}/`,
    file: `public/guides/${guide.slug}/index.html`,
    html: renderConsolidatedGuide(guide, replacedBy),
    indexable: false,
  })),
  {
    file: "public/404.html",
    html: renderPage({
      title: "Page not found | SlopCheck",
      description: "Find the scanner, methodology and assessment report.",
      canonicalPath: null,
      activeNav: null,
      robots: "noindex,follow",
      mainHtml: '<section class="block wrap narrow"><h1>Page not found</h1><p><a href="/">Open the scanner</a> or <a href="/methodology/">read the methodology</a>.</p></section>',
    }),
    indexable: false,
  },
];

for (const page of pages) {
  await mkdir(dirname(page.file), { recursive: true });
  await writeFile(page.file, page.html.replace(/[ \t]+$/gm, ""), "utf8");
}

const sample = await generateSampleReportHtml();

const sitemapRoutes = [
  ...pages.filter((p) => p.indexable).map((p) => p.route),
  "/sample-report/",
];
const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapRoutes
  .map(
    (route) => `  <url>
    <loc>${SITE_URL}${route}</loc>
  </url>`
  )
  .join("\n")}
</urlset>
`;
await writeFile("public/sitemap.xml", sitemapXml, "utf8");

console.log(
  `built: ${pages.length} static pages, ${sample.out}, sitemap.xml, public/analysis.js, and public/assessment-engine.js (${Math.round(bundledCode.length / 1024)} KB)`
);
