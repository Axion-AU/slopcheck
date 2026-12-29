import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { classifyRepository } from "../src/engine/classify.js";
import { CLASSIFICATIONS } from "../src/engine/schema.js";
import { extractUserFacingCopy, runCopywritingStructuralAudit } from "../src/engine/scanners/copywriting.js";

function loadDirTree(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const rel = full.slice(root.length + 1).replace(/\\/g, "/");
        files[rel] = readFileSync(full, "utf8");
      }
    }
  };
  walk(root);
  return { paths: Object.keys(files), files };
}

test("copywriting audit detects placeholders, hype, manufactured contrasts, repetition, weak CTAs, and verbose prose", () => {
  const tree = loadDirTree("test/corpus/verbose-copy-ui");
  const profile = classifyRepository(tree);
  const res = runCopywritingStructuralAudit({ tree, profile });
  const rules = new Set(res.evidence.map((e) => e.ruleId));

  assert.ok(rules.has("copy-placeholder"), "must catch Coming soon / TBD placeholder");
  assert.ok(rules.has("copy-empty-claims") || rules.has("copy-ai-phrases"), "must catch hype/AI phrasing");
  assert.ok(rules.has("copy-manufactured-contrast"), "must catch not-just-X-but-Y framing");
  assert.ok(rules.has("copy-redundant-heading"), "must catch heading repeated in opening sentence");
  assert.ok(rules.has("copy-repeated-messaging"), "must catch repeated promotional sentence");
  assert.ok(rules.has("copy-weak-cta"), "must catch generic Learn more / Click here CTA");
  assert.ok(rules.has("copy-verbose-wording"), "must catch wordy phrasing");
  assert.ok(rules.has("copy-difficult-language"), "must catch >40-word run-on sentence");

  for (const item of res.evidence) {
    assert.ok(item.evidence.copy.originalWording, "every copy finding includes original wording");
    assert.ok(item.evidence.copy.location, "every copy finding includes location");
    assert.ok(item.evidence.copy.whyUnnecessary, "every copy finding explains why");
    assert.ok(item.evidence.copy.suggestedChange, "every copy finding suggests change/deletion");
    assert.ok(item.evidence.copy.mustPreserve, "every copy finding notes what to preserve");
  }
  assert.ok(res.evidence.some((e) => e.ruleId === "copy-placeholder" && e.classification === CLASSIFICATIONS.CONFIRMED_DEFECT));
});

test("copywriting audit excludes HTML comments, ignores repeated nav labels, and never penalises an em-dash alone", () => {
  const tree = loadDirTree("test/corpus/clear-copy-ui");
  const profile = classifyRepository(tree);
  const segs = extractUserFacingCopy(tree, profile);
  assert.equal(segs.some((s) => /internal refactor note/i.test(s.text)), false, "HTML comments must not be extracted as user copy");

  const res = runCopywritingStructuralAudit({ tree, profile });
  assert.equal(res.evidence.length, 0, `expected 0 findings on purposeful copy, got: ${res.evidence.map((e) => e.ruleId).join(", ")}`);
});

test("copywriting audit flags implementation details in CTAs and checkout plumbing while allowing clean purchase copy", () => {
  const bloatedTree = {
    paths: ["package.json", "src/pages/pricing.html"],
    files: {
      "package.json": JSON.stringify({ name: "checkout-ui", private: true }),
      "src/pages/pricing.html": `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Pricing</title></head>
<body>
  <main>
    <h2>Comprehensive Assessment</h2>
    <p>Stripe promotion codes accepted at checkout. Stripe sends your payment receipt immediately.</p>
    <p>Containerised assessment runs on isolated infrastructure and emails a Wave 1 to 3 Markdown backlog.</p>
    <p>SlopCheck Lite (architecture ready) — Pricing pending review. Pure-JS checks uploaded encrypted over HTTPS.</p>
    <p>Runs Gitleaks, OSV-Scanner, Opengrep, TypeScript AST, and Vale across your repo.</p>
    <a class="btn" href="/buy">Proceed to A$79 checkout (supports promo codes)</a>
    <button type="button">Continue (powered by Stripe)</button>
    <button type="button">Local ZIP archive (private stays in browser)</button>
  </main>
</body>
</html>`,
    },
  };
  const bloatedRes = runCopywritingStructuralAudit({
    tree: bloatedTree,
    profile: classifyRepository(bloatedTree),
  });
  const ctaHits = bloatedRes.evidence.filter((e) => e.ruleId === "copy-cta-implementation-detail");
  const leakageHits = bloatedRes.evidence.filter((e) => e.ruleId === "copy-implementation-leakage");
  const roadmapHits = bloatedRes.evidence.filter((e) => e.ruleId === "copy-roadmap-leakage");
  const toolDumpHits = bloatedRes.evidence.filter((e) => e.ruleId === "copy-tool-stack-dump");
  assert.equal(ctaHits.length, 1, "should group CTA implementation-detail hits");
  assert.equal(ctaHits[0].evidence.related.length, 2, "should attach offending CTAs including browser qualifier");
  assert.equal(leakageHits.length, 5, "should catch promo codes, Stripe receipt, isolated infrastructure, Wave 1 to 3 backlog, and Pure-JS / encrypted over HTTPS");
  assert.equal(roadmapHits.length, 1, "should catch architecture ready / pricing pending review");
  assert.equal(toolDumpHits.length, 1, "should catch 4+ scanner inventory dump on customer page");

  const techDocsTree = {
    paths: ["package.json", "src/pages/methodology.html"],
    files: {
      "package.json": JSON.stringify({ name: "checkout-ui", private: true }),
      "src/pages/methodology.html": `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Methodology</title></head>
<body><main><p>Runs Gitleaks, OSV-Scanner, Opengrep, TypeScript AST, and Vale across your repo.</p></main></body></html>`,
    },
  };
  const techDocsRes = runCopywritingStructuralAudit({
    tree: techDocsTree,
    profile: classifyRepository(techDocsTree),
  });
  assert.equal(
    techDocsRes.evidence.filter((e) => e.ruleId === "copy-tool-stack-dump").length,
    0,
    "should allow scanner inventory lists on methodology/documentation pages"
  );

  const cleanTree = {
    paths: ["package.json", "src/pages/pricing.html"],
    files: {
      "package.json": JSON.stringify({ name: "checkout-ui", private: true }),
      "src/pages/pricing.html": `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Pricing</title></head>
<body>
  <main>
    <h2>Comprehensive Assessment</h2>
    <p>A$79</p>
    <p>One-time payment</p>
    <p>Get a comprehensive assessment of your codebase, with actionable recommendations and a prioritised remediation backlog.</p>
    <p>Your report will typically arrive by email within 30–90 minutes.</p>
    <a class="btn" href="/buy">Get my assessment</a>
    <a class="btn" href="/buy">Buy the report (A$79)</a>
  </main>
</body>
</html>`,
    },
  };
  const cleanRes = runCopywritingStructuralAudit({
    tree: cleanTree,
    profile: classifyRepository(cleanTree),
  });
  assert.equal(
    cleanRes.evidence.length,
    0,
    `expected 0 findings on clean purchase copy, got: ${cleanRes.evidence.map((e) => e.ruleId).join(", ")}`
  );

  const adversarialParens = "(".repeat(64_000) + "api";
  const adversarialTree = {
    paths: ["package.json", "src/pages/adversarial.html"],
    files: {
      "package.json": JSON.stringify({ name: "checkout-ui", private: true }),
      "src/pages/adversarial.html": `<main><button type="button">${adversarialParens}</button></main>`,
    },
  };
  const started = Date.now();
  const adversarialRes = runCopywritingStructuralAudit({
    tree: adversarialTree,
    profile: classifyRepository(adversarialTree),
  });
  const elapsedMs = Date.now() - started;
  assert.ok(elapsedMs < 200, `expected linear parenthetical scan (<200ms), took ${elapsedMs}ms`);
  assert.equal(
    adversarialRes.evidence.filter((e) => e.ruleId === "copy-cta-implementation-detail").length,
    0,
    "unmatched opening parentheses must not trigger false match or quadratic backtracking"
  );
});

test("copywriting audit flags vague conditions as contextual review suggestions while preserving explicit and legal qualifications", () => {
  const tree = {
    paths: ["package.json", "src/pages/instructions.html"],
    files: {
      "package.json": JSON.stringify({ name: "invoice-ui", private: true }),
      "src/pages/instructions.html": `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Instructions</title></head>
<body><main>
  <p>Upload the receipt if needed.</p>
  <p>Complete the remaining fields as appropriate.</p>
  <p>If your invoice is overdue, pay it now.</p>
  <p>Retain records as required by law.</p>
  <p>Attach the receipt before you submit the form.</p>
</main></body></html>`,
    },
  };
  const res = runCopywritingStructuralAudit({ tree, profile: classifyRepository(tree) });
  const vagueHits = res.evidence.filter((e) => e.ruleId === "copy-vague-condition");
  assert.equal(vagueHits.length, 2, "should flag only the two vague conditions");
  for (const hit of vagueHits) {
    assert.equal(hit.classification, CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION);
    assert.equal(hit.severity, "low");
    assert.equal(hit.evidence.copy.certainty, "review_first");
    assert.match(hit.evidence.copy.mustPreserve, /legal, safety or eligibility/i);
  }
  assert.equal(
    res.evidence.some((e) => /overdue|required by law|before you submit/.test(e.evidence.copy.originalWording)),
    false,
    "explicit conditions and legal qualifications must not be flagged"
  );
});

test("copywriting audit flags unexplained acronyms as contextual signals while preserving expanded and common terms", () => {
  const page = (body) => ({
    paths: ["package.json", "src/pages/food-safety.html"],
    files: {
      "package.json": JSON.stringify({ name: "kitchen-ui", private: true }),
      "src/pages/food-safety.html": `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Food safety</title></head>
<body><main>${body}</main></body></html>`,
    },
  });
  const unexpandedTree = page("<h2>Records</h2><p>Keep HACCP records for inspection.</p><p>Download the PDF for your file.</p>");
  const unexpanded = runCopywritingStructuralAudit({
    tree: unexpandedTree,
    profile: classifyRepository(unexpandedTree),
  });
  const hits = unexpanded.evidence.filter((e) => e.ruleId === "copy-unexplained-acronym");
  assert.equal(hits.length, 1, "should flag only the unexpanded uncommon acronym");
  assert.equal(hits[0].title.includes("HACCP"), true);
  assert.equal(hits[0].classification, CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION);
  assert.equal(hits[0].severity, "low");
  assert.equal(hits[0].evidence.copy.certainty, "review_first");
  assert.match(hits[0].evidence.copy.mustPreserve, /technical, legal or brand terminology/i);

  const expandedTree = page(
    "<p>Hazard Analysis Critical Control Point (HACCP) records help kitchens demonstrate safe food handling.</p><p>Download the PDF for your file.</p><h2>FRESH BREAD</h2>"
  );
  const expanded = runCopywritingStructuralAudit({
    tree: expandedTree,
    profile: classifyRepository(expandedTree),
  });
  assert.equal(
    expanded.evidence.filter((e) => e.ruleId === "copy-unexplained-acronym").length,
    0,
    "expanded acronyms, common terms and all-caps headings must not be flagged"
  );
});
