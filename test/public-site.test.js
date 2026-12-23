import { test } from "node:test";
import assert from "node:assert/strict";
import { runPublicSitePreview } from "../src/engine/public-site.js";

const html = `<!doctype html><html lang="en"><head><title>Pricing</title></head><body>
<main>
<h1>Pricing</h1>
<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>
<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>
<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>
<div class="card"><div class="card"><span class="badge">New</span><span class="pill">Beta</span></div></div>
</main></body></html>`;

const css = `
.tiny { font-size:8px; }
.card { background: linear-gradient(90deg, #111, #222); box-shadow: 0 30px 60px rgba(0,0,0,.5); }
.hero { background: radial-gradient(circle, #333, #000); box-shadow: 0 40px 80px rgba(0,0,0,.6); }
.cta { background: linear-gradient(45deg, #f00, #00f); }
.badge { border-radius: 999px; }
`;

test("public site preview leads with unfinished copy, groups duplicates and returns only the free limit", () => {
  const preview = runPublicSitePreview({ html, css, url: "https://example.com/", limit: 3 });
  assert.equal(preview.findings.length, 3);
  assert.equal(preview.findings[0].ruleId, "copy-placeholder");
  assert.equal(preview.findings[0].count, 3);
  assert.match(preview.findings[0].title, /placeholder/i);
  assert.match(preview.findings[0].evidence, /Found 3 times/i);
  assert.ok(preview.totalFindings >= 4);
  assert.ok(preview.findings.some((f) => f.ruleId === "ui-undersized-text"));
});

test("public site preview respects a smaller limit and keeps the same top finding", () => {
  const preview = runPublicSitePreview({ html, css, url: "https://example.com/", limit: 1 });
  assert.equal(preview.findings.length, 1);
  assert.equal(preview.findings[0].ruleId, "copy-placeholder");
});

test("public site preview returns no findings for a clean page", () => {
  const preview = runPublicSitePreview({
    html: "<html><body><h1>Hello</h1><p>We help teams ship software.</p></body></html>",
    css: "body { font-size: 16px; color: #111; }",
    url: "https://example.com/",
  });
  assert.equal(preview.findings.length, 0);
});

test("public site preview does not treat a legitimate coming soon label as placeholder copy", () => {
  const preview = runPublicSitePreview({
    html: "<html><body><h1>Roadmap</h1><p>macOS support is coming soon.</p></body></html>",
    css: "body { font-size: 16px; color: #111; }",
    url: "https://example.com/",
  });
  assert.equal(preview.findings.some((f) => f.ruleId === "copy-placeholder"), false);
});

test("public site preview does not apply marketing copy rules to a content index", () => {
  const preview = runPublicSitePreview({
    html: "<html><body><main><article><h2>Effortlessly Support Next Gen Image Formats</h2><p>A technical article about JPEG XL.</p></article><article><h2>Another article</h2><p>More detail.</p></article><article><h2>Third article</h2><p>More detail.</p></article></main></body></html>",
    css: "body { font-size: 16px; color: #111; }",
    url: "https://example.com/",
  });
  assert.equal(preview.findings.some((f) => f.ruleId === "copy-empty-claims"), false);
});
