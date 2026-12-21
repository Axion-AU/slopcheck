import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { renderPage, PRIMARY_NAV, FOOTER_GROUPS, STRIPE_URL, esc } from "../src/site/layout.js";
import { classifyRepository } from "../src/engine/classify.js";
import { runCopywritingStructuralAudit } from "../src/engine/scanners/copywriting-core.js";

const BUILT_HTML_FILES = [
  "public/index.html",
  "public/report/index.html",
  "public/methodology/index.html",
  "public/ci/index.html",
  "public/sample-report/index.html",
  "public/terms/index.html",
  "public/thanks/index.html",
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
    activeNav: "/methodology/",
    mainHtml: "<section><h1>Hello</h1></section>",
  });
  assert.match(html, /<title>Test &lt;&quot;Title&quot;&gt;<\/title>/);
  assert.match(html, /href="\/methodology\/"\s+aria-current="page"/);
  assert.equal(esc("a & b < c"), "a &amp; b &lt; c");
});

test("all 7 built public HTML pages share identical navigation, footer, and commercial scope", async () => {
  assert.ok(PRIMARY_NAV.length >= 3);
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
    assert.doesNotMatch(html, /zetto|\/teardowns\/|\/report\/#human-review|19\/100/i, `${file} excludes removed teardown and unlaunched links`);
  }

  const indexHtml = await readFile("public/index.html", "utf8");
  assert.ok(indexHtml.includes(STRIPE_URL));
});

test("report purchase section is customer-facing and links to valid terms anchors", async () => {
  const [reportHtml, termsHtml] = await Promise.all([
    readFile("public/report/index.html", "utf8"),
    readFile("public/terms/index.html", "utf8"),
  ]);

  const purchaseSection = reportHtml.match(/<section id="purchase"[\s\S]*?<\/section>/i)?.[0] || "";
  assert.ok(purchaseSection.length > 0, "purchase section exists on /report/");
  for (const expected of [
    "Comprehensive Assessment",
    "A$79",
    "One-time payment",
    "PDF report and prioritised Markdown backlog",
    "Your report will typically arrive by email within 30 to 90 minutes.",
    "Request an invoice",
    'href="/terms/"',
    'href="/terms/#privacy"',
    'href="/terms/#refunds"',
  ]) {
    assert.ok(purchaseSection.includes(expected), `purchase section includes "${expected}"`);
  }

  for (const banned of [
    "supports promo codes",
    "Stripe promotion codes",
    "isolated infrastructure",
    "Wave 1 to 3",
  ]) {
    assert.equal(reportHtml.includes(banned), false, `/report/ excludes "${banned}"`);
  }

  assert.ok(termsHtml.includes('id="privacy"'), "/terms/ has #privacy anchor");
  assert.ok(termsHtml.includes('id="refunds"'), "/terms/ has #refunds anchor");
});

test("report page discloses the 2-hour checkout reference expiry", async () => {
  const [reportHtml, intakeJs] = await Promise.all([
    readFile("public/report/index.html", "utf8"),
    readFile("public/report-intake.js", "utf8"),
  ]);
  assert.ok(reportHtml.includes("This reference expires 2 hours after it was prepared."), "/report/ states the 2-hour reference expiry");
  assert.ok(reportHtml.includes('id="intake-expiry-note"'), "/report/ has the dynamic expiry note element");
  assert.ok(intakeJs.includes("intake-expiry-note"), "report-intake.js fills the expiry note");
  assert.ok(intakeJs.includes("body.expiresAt"), "report-intake.js uses the intake expiresAt value");
});

test("all 9 built site HTML pages pass SlopCheck copywriting audit with zero findings", async () => {
  const allHtmlPaths = [
    ...BUILT_HTML_FILES,
    "public/guides/production-readiness/index.html",
    "public/guides/codebase-handover/index.html",
  ];
  const files = Object.fromEntries(
    await Promise.all(allHtmlPaths.map(async (p) => [p, await readFile(p, "utf8")]))
  );
  const tree = { paths: allHtmlPaths, files };
  const res = runCopywritingStructuralAudit({ tree, profile: classifyRepository(tree) });
  assert.equal(
    res.evidence.length,
    0,
    `expected 0 copywriting findings across built site, got: ${res.evidence.map((e) => `${e.path}:${e.startLine} [${e.ruleId}] ${e.evidence.snippet}`).join("\n")}`
  );

  for (const pagePath of ["public/index.html", "public/report/index.html", "public/thanks/index.html"]) {
    const html = files[pagePath];
    for (const banned of [
      "architecture ready",
      "Pricing pending review",
      "Wave 1 to 3",
      "Wave 1–3",
      "Stripe sends your payment receipt",
      "Stripe will send your payment receipt",
      "private stays in browser",
    ]) {
      assert.equal(html.includes(banned), false, `${pagePath} excludes "${banned}"`);
    }
  }
});
