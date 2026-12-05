import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { renderPage, PRIMARY_NAV, FOOTER_GROUPS, STRIPE_URL, esc } from "../src/site/layout.js";

const BUILT_HTML_FILES = [
  "public/index.html",
  "public/report/index.html",
  "public/methodology/index.html",
  "public/ci/index.html",
  "public/sample-report/index.html",
  "public/teardowns/index.html",
  "public/teardowns/zetto/index.html",
  "public/terms/index.html",
  "public/thanks/index.html",
  "public/check/index.html",
  "public/ai-code-review/index.html",
  "public/technical-due-diligence/index.html",
  "public/vibe-coding-risks/index.html",
  "public/nextjs-code-review/index.html",
  "public/lovable-app-review/index.html",
  "public/bolt-app-review/index.html",
];

function extractBlock(html, tag) {
  const m = html.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? m[1] : "";
}

function stripCurrentAttr(fragment) {
  return fragment.replace(/\s+aria-current="page"/g, "").replace(/\s+/g, " ").trim();
}

test("renderPage escapes unsafe title/description attributes and sets aria-current", () => {
  const html = renderPage({
    title: 'Test <"Title">',
    description: "Desc & more",
    canonicalPath: "/report/",
    activeNav: "/report/",
    mainHtml: "<section><h1>Hello</h1></section>",
  });
  assert.match(html, /<title>Test &lt;&quot;Title&quot;&gt;<\/title>/);
  assert.match(html, /href="\/report\/"\s+aria-current="page"/);
  assert.equal(esc("a & b < c"), "a &amp; b &lt; c");
});

test("all 16 built public HTML pages share identical navigation, footer, and commercial scope", async () => {
  assert.ok(PRIMARY_NAV.length >= 5);
  assert.equal(FOOTER_GROUPS.length, 3);

  let baselineNav = null;
  let baselineFooter = null;

  for (const file of BUILT_HTML_FILES) {
    const html = await readFile(file, "utf8");
    const header = extractBlock(html, "header");
    const nav = extractBlock(header, "nav");
    const footer = extractBlock(html, "footer");

    assert.ok(nav.length > 0, `${file} renders primary nav`);
    assert.ok(footer.length > 0, `${file} renders footer`);

    const normNav = stripCurrentAttr(nav);
    const normFooter = footer.replace(/\s+/g, " ").trim();

    if (baselineNav === null) {
      baselineNav = normNav;
      baselineFooter = normFooter;
    } else {
      assert.equal(normNav, baselineNav, `${file} header nav matches shared layout`);
      assert.equal(normFooter, baselineFooter, `${file} footer matches shared layout`);
    }

    assert.doesNotMatch(html, /Autonomous Agent Fix PR/i, `${file} does not advertise unlaunched tiers`);
    assert.doesNotMatch(html, /3 business days/i, `${file} does not invent human review SLA`);
    assert.doesNotMatch(html, /class="eyebrow"|&mdash;|&ndash;/, `${file} avoids AI UI/copy tells`);
  }

  const indexHtml = await readFile("public/index.html", "utf8");
  assert.ok(indexHtml.includes(STRIPE_URL));
});
