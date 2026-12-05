import { test } from "node:test";
import assert from "node:assert/strict";

import { analyseSurfaces } from "../src/report/surfaces.js";

test("analyseSurfaces flags UI template tells, AI copy tells, and missing SEO/AI discovery files", () => {
  const files = {
    "public/index.html": `<!doctype html><html><head><title>App</title></head><body>
      <p class="eyebrow">Welcome</p>
      <h1>Game-changing app</h1>
      <p>It's not just software, it's a testament to seamless innovation &mdash; delve deeper &mdash; right now &mdash; today.</p>
      <button>Learn more</button>
    </body></html>`,
    "public/styles.css": `
      .card { border: 1px solid #ccc; box-shadow: 0 20px 50px rgba(0,0,0,0.4); border-left: 4px solid red; }
      .badge { font-size: 10px; }
      .dot { animation: pulse 1s infinite; }
      @keyframes pulse { 0% { opacity: 0.3; } }
      @media (max-width: 620px) { nav { display: none; } }
    `,
    "package.json": JSON.stringify({ dependencies: { react: "^18.0.0" } }),
  };

  const s = analyseSurfaces({ paths: Object.keys(files), files });

  assert.equal(s.design.applicable, true);
  assert.ok(s.design.signals.some((x) => x.id === "ui-hairline-shadow"));
  assert.ok(s.design.signals.some((x) => x.id === "ui-eyebrow-kicker"));
  assert.ok(s.design.signals.some((x) => x.id === "ui-pulsing-dot"));
  assert.ok(s.design.signals.some((x) => x.id === "ui-thick-accent-stripe"));
  assert.ok(s.design.signals.some((x) => x.id === "ui-undersized-text"));
  assert.ok(s.design.signals.some((x) => x.id === "ui-hidden-mobile-nav"));

  assert.equal(s.copy.applicable, true);
  assert.ok(s.copy.signals.some((x) => x.id === "copy-em-dashes"));
  assert.ok(s.copy.signals.some((x) => x.id === "copy-contrast-reveals"));
  assert.ok(s.copy.signals.some((x) => x.id === "copy-stock-ai-phrases"));
  assert.ok(s.copy.signals.some((x) => x.id === "copy-weak-cta"));

  assert.equal(s.growth.applicable, true);
  assert.ok(s.growth.signals.some((x) => x.id === "growth-missing-meta"));
  assert.ok(s.growth.signals.some((x) => x.id === "growth-missing-schema"));
  assert.ok(s.growth.signals.some((x) => x.id === "growth-missing-crawl-files"));
  assert.ok(s.growth.signals.some((x) => x.id === "growth-missing-ai-discovery"));
});

test("analyseSurfaces reports clean on a compliant web repo and marks non-web repo non-applicable", () => {
  const cleanWeb = {
    "public/index.html": `<!doctype html><html><head>
      <title>Clean Product</title>
      <meta name="description" content="A concise plain description for search engines and readers.">
      <link rel="canonical" href="https://example.com/">
      <script type="application/ld+json">{"@type":"WebSite"}</script>
    </head><body><button>Start scan</button></body></html>`,
    "public/styles.css": `.card { border: 1px solid #d6d3c9; font-size: 0.875rem; }`,
    "public/robots.txt": "User-agent: *\nAllow: /\n",
    "public/sitemap.xml": "<urlset></urlset>",
    "public/llms.txt": "# Clean Product\n",
  };
  const cleanRes = analyseSurfaces({ paths: Object.keys(cleanWeb), files: cleanWeb });
  assert.equal(cleanRes.design.signals.length, 0);
  assert.equal(cleanRes.copy.signals.length, 0);
  assert.equal(cleanRes.growth.signals.length, 0);

  const apiOnly = {
    "src/server.js": "export const run = () => 1;\n",
    "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" } }),
  };
  const apiRes = analyseSurfaces({ paths: Object.keys(apiOnly), files: apiOnly });
  assert.equal(apiRes.design.applicable, false);
  assert.equal(apiRes.growth.applicable, false);
});

test("analyseSurfaces flags divergent nav/footer chrome and skips redirect index stubs", () => {
  const head = `<head><title>Site</title><meta name="description" content="Plain description long enough for check"><link rel="canonical" href="https://example.com/"><script type="application/ld+json">{}</script></head>`;
  const files = {
    "index.html": `<!doctype html><html><head><meta http-equiv="refresh" content="0; url=/"></head></html>`,
    "public/index.html": `<!doctype html><html>${head}<body><header><nav><a href="/">Home</a><a href="/pricing/">Pricing</a></nav></header><main><h1>Home</h1></main><footer><a href="/terms/">Terms</a><a href="/privacy/">Privacy</a></footer></body></html>`,
    "public/about/index.html": `<!doctype html><html>${head}<body><header><nav><a href="/">Home</a><a href="/about/">About</a></nav></header><main><h1>About</h1></main><footer><a href="/terms/">Terms</a></footer></body></html>`,
    "public/terms/index.html": `<!doctype html><html>${head}<body><header><nav><a href="/">Home</a></nav></header><main><h1>Terms</h1></main><footer><a href="/terms/">Terms</a></footer></body></html>`,
    "public/robots.txt": "User-agent: *\nAllow: /\n",
    "public/sitemap.xml": "<urlset></urlset>",
    "public/llms.txt": "# Site\n",
  };
  const res = analyseSurfaces({ paths: Object.keys(files), files });
  assert.ok(res.design.signals.some((s) => s.id === "ui-inconsistent-chrome"));
  assert.ok(!res.growth.signals.some((s) => s.id === "growth-missing-meta"));
  assert.ok(!res.growth.signals.some((s) => s.id === "growth-missing-schema"));

  // Identical chrome across all three HTML pages passes cleanly
  const header = `<header><nav><a href="/">Home</a><a href="/about/">About</a></nav></header>`;
  const footer = `<footer><a href="/terms/">Terms</a></footer>`;
  const aligned = {
    "public/index.html": `<!doctype html><html>${head}<body>${header}<main><h1>Home</h1></main>${footer}</body></html>`,
    "public/about/index.html": `<!doctype html><html>${head}<body>${header}<main><h1>About</h1></main>${footer}</body></html>`,
    "public/terms/index.html": `<!doctype html><html>${head}<body>${header}<main><h1>Terms</h1></main>${footer}</body></html>`,
  };
  const clean = analyseSurfaces({ paths: Object.keys(aligned), files: aligned });
  assert.ok(!clean.design.signals.some((s) => s.id === "ui-inconsistent-chrome"));
});
