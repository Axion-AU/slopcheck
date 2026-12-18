import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("CSP headers remove stale Cloudflare RUM hosts and keep Umami", async () => {
  const headers = await readFile("public/_headers", "utf8");
  assert.doesNotMatch(headers, /cloudflareinsights\.com/i);
  assert.match(headers, /https:\/\/analytics\.axionventures\.com\.au/);
});

test("robots.txt explicitly allows search and AI retrieval bots alongside sitemap", async () => {
  const robots = await readFile("public/robots.txt", "utf8");
  for (const agent of ["Googlebot", "Bingbot", "OAI-SearchBot", "PerplexityBot", "Claude-SearchBot", "*"]) {
    assert.ok(robots.includes(`User-agent: ${agent}`), `robots.txt declares ${agent}`);
  }
  assert.match(robots, /Sitemap:\s*https:\/\/slopcheck\.axionventures\.com\.au\/sitemap\.xml/);
});

test("all indexable sitemap pages have unique titles, descriptions, canonicals, and Axion Ventures JSON-LD", async () => {
  const sitemap = await readFile("public/sitemap.xml", "utf8");
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(locs.length >= 8);

  const titles = new Set();
  const descriptions = new Set();

  for (const loc of locs) {
    const pathname = new URL(loc).pathname;
    const file = pathname === "/" ? "public/index.html" : `public${pathname}index.html`;
    const html = await readFile(file, "utf8");

    const title = html.match(/<title>([^<]+)<\/title>/i)?.[1];
    const desc = html.match(/<meta\s+name="description"\s+content="([^"]+)"/i)?.[1];
    const canonical = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i)?.[1];
    assert.ok(title && title.length > 5, `${file} has title`);
    assert.ok(desc && desc.length > 10, `${file} has description`);
    assert.equal(canonical, loc, `${file} canonical matches sitemap URL`);
    assert.equal(titles.has(title), false, `unique title on ${file}`);
    assert.equal(descriptions.has(desc), false, `unique description on ${file}`);
    titles.add(title);
    descriptions.add(desc);

    assert.match(html, /application\/ld\+json/, `${file} has JSON-LD`);
    assert.match(html, /https:\/\/axionventures\.com\.au/, `${file} JSON-LD links to axionventures.com.au`);
  }
});

test("Lovable guide sends private-source buyers to the existing source check", async () => {
  const guide = await readFile("public/guides/lovable-code-assessment/index.html", "utf8");
  const report = await readFile("public/report/index.html", "utf8");
  assert.match(guide, /class="btn header-cta" href="\/report\/#precheck"/);
  assert.match(guide, /<a href="\/">Run the free assessment<\/a>/);
  assert.match(report, /id="precheck"/);
  assert.match(report, /id="precheck-checkout-link"[^>]*href="https:\/\/buy\.stripe\.com\//);
});

test("the generated homepage retains the two verified Featured on links", async () => {
  const home = await readFile("public/index.html", "utf8");
  const featured = home.match(/<aside class="featured-on\b[\s\S]*?<\/aside>/)?.[0] ?? "";
  assert.match(featured, /<strong[^>]*>Featured on<\/strong>/);
  assert.deepEqual([...featured.matchAll(/href="([^"]+)"/g)].map((link) => link[1]), [
    "https://github.com/marketplace/actions/slopcheck-action",
    "https://techtools.cz/tools/launchpad/?tool=21047",
  ]);
});
