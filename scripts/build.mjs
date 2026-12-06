import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { generateSampleReportHtml } from "./build-sample.mjs";
import { SITE_URL } from "../src/site/layout.js";
import { renderHomePage } from "../src/site/pages/home.js";
import { renderReportPage } from "../src/site/pages/report.js";
import { renderMethodologyPage } from "../src/site/pages/methodology.js";
import { renderCiPage } from "../src/site/pages/ci.js";
import { renderTermsPage, renderThanksPage } from "../src/site/pages/terms.js";

await mkdir("public", { recursive: true });
await copyFile("src/analysis.js", "public/analysis.js");

const appPath = "public/app.js";
const app = await readFile(appPath, "utf8");
const fixed = app.replace(/from\s+["'](?:\.\.\/)?src\/analysis\.js["']/g, 'from "./analysis.js"');
if (fixed !== app) await writeFile(appPath, fixed);

const pages = [
  { route: "/", file: "public/index.html", html: renderHomePage(), indexable: true },
  { route: "/report/", file: "public/report/index.html", html: renderReportPage(), indexable: true },
  { route: "/methodology/", file: "public/methodology/index.html", html: renderMethodologyPage(), indexable: true },
  { route: "/ci/", file: "public/ci/index.html", html: renderCiPage(), indexable: true },
  { route: "/terms/", file: "public/terms/index.html", html: renderTermsPage(), indexable: true },
  { route: "/thanks/", file: "public/thanks/index.html", html: renderThanksPage(), indexable: false },
];

for (const page of pages) {
  await mkdir(dirname(page.file), { recursive: true });
  await writeFile(page.file, page.html.replace(/[ \t]+$/gm, ""), "utf8");
}

const sample = await generateSampleReportHtml();

const sitemapRoutes = [
  ...pages.filter((p) => p.indexable).map((p) => p.route),
  "/sample-report/",
  "/pricing.md",
];
const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapRoutes
  .map(
    (route) => `  <url>
    <loc>${SITE_URL}${route}</loc>
    <lastmod>2026-12-06</lastmod>
  </url>`
  )
  .join("\n")}
</urlset>
`;
await writeFile("public/sitemap.xml", sitemapXml, "utf8");

console.log(`built: ${pages.length} static pages, ${sample.out}, sitemap.xml, and public/analysis.js`);
