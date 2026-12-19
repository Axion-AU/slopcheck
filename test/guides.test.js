import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { assessmentGuides, renderConsolidatedGuide } from "../src/site/pages/guides.js";
import {
  guideCandidates,
  selectGuideCandidates,
  selectGuides,
  validateGuide,
} from "../src/site/guides/registry.js";

function fixture(overrides = {}) {
  return {
    slug: "fixture-guide",
    platform: "bolt",
    status: "published",
    title: "A fixture guide for validation",
    description: "A fixture description that is long enough to pass the registry length check.",
    answer: "A fixture answer that is long enough to stand in for a real guide answer in these tests.",
    checks: [
      ["First heading", "First check text that is long enough for the registry."],
      ["Second heading", "Second check text that is long enough for the registry."],
    ],
    evidence: "A fixture evidence paragraph that is long enough for the registry validation check.",
    sources: [{ href: "https://example.com/docs", title: "Example docs" }],
    next: { href: "/guides/", title: "All guides" },
    ...overrides,
  };
}

test("every authored guide validates and publishes once per platform", () => {
  const { published, excluded, consolidated } = selectGuides(assessmentGuides);
  assert.deepEqual(excluded, []);
  assert.deepEqual(consolidated, []);
  assert.equal(published.length, assessmentGuides.length);
  const platforms = published.filter((guide) => guide.platform).map((guide) => guide.platform);
  assert.equal(new Set(platforms).size, platforms.length);
  for (const guide of published) assert.deepEqual(validateGuide(guide), []);
});

test("the Replit guide is published with a unique title, description and https sources", () => {
  const { published } = selectGuides(assessmentGuides);
  const replit = published.find((guide) => guide.platform === "replit");
  assert.ok(replit, "Replit guide is published");
  assert.equal(published.filter((guide) => guide.title === replit.title).length, 1);
  assert.equal(published.filter((guide) => guide.description === replit.description).length, 1);
  assert.ok(replit.sources.length > 0);
  for (const source of replit.sources) assert.match(source.href, /^https:\/\//);
});

test("an unsupported platform is excluded with a reason", () => {
  const { published, excluded } = selectGuides([fixture({ platform: "webflow" })]);
  assert.equal(published.length, 0);
  assert.match(excluded[0].reason, /unsupported platform: webflow/);
});

test("a duplicate slug is excluded", () => {
  const { published, excluded } = selectGuides([fixture(), fixture({ title: "A second title for the same slug" })]);
  assert.equal(published.length, 1);
  assert.match(excluded[0].reason, /duplicate slug/);
});

test("a second published guide for the same platform is excluded", () => {
  const { published, excluded } = selectGuides([fixture(), fixture({ slug: "fixture-guide-two" })]);
  assert.equal(published.length, 1);
  assert.match(excluded[0].reason, /duplicate platform coverage: bolt/);
});

test("draft and retired guides are excluded from publication", () => {
  const { published, excluded } = selectGuides([
    fixture({ status: "draft" }),
    fixture({ slug: "retired-guide", status: "retired", platform: "replit" }),
  ]);
  assert.equal(published.length, 0);
  const reasons = excluded.map((entry) => entry.reason).join(" ");
  assert.match(reasons, /status is draft/);
  assert.match(reasons, /status is retired/);
});

test("a superseding guide consolidates the older one instead of publishing a duplicate", () => {
  const older = fixture({ slug: "older-guide", platform: "replit" });
  const newer = fixture({
    slug: "newer-guide",
    platform: "replit",
    supersedes: "older-guide",
    title: "A newer guide title for the same platform",
  });
  const { published, consolidated } = selectGuides([older, newer]);
  assert.deepEqual(published.map((guide) => guide.slug), ["newer-guide"]);
  assert.equal(consolidated.length, 1);
  assert.equal(consolidated[0].guide.slug, "older-guide");
  assert.equal(consolidated[0].replacedBy.slug, "newer-guide");
});

test("candidates are recorded but never published", () => {
  const kinds = new Set(guideCandidates.map((candidate) => candidate.kind));
  for (const kind of ["framework", "weakness", "comparison", "catalogue"]) assert.ok(kinds.has(kind), kind);
  const publishedSlugs = new Set(selectGuides(assessmentGuides).published.map((guide) => guide.slug));
  for (const candidate of selectGuideCandidates()) assert.equal(publishedSlugs.has(candidate.slug), false, candidate.slug);
});

test("a consolidated guide renders as a noindex stub that points at the replacement", () => {
  const older = fixture({ slug: "older-guide", platform: "replit" });
  const newer = fixture({ slug: "newer-guide", platform: "replit", supersedes: "older-guide", title: "A newer guide title for the same platform" });
  const html = renderConsolidatedGuide(older, newer);
  assert.match(html, /<meta name="robots" content="noindex,follow">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/slopcheck\.axionventures\.com\.au\/guides\/newer-guide\/">/);
  assert.match(html, /href="\/guides\/newer-guide\/"/);
});

test("the built sitemap includes the guide index and the Replit guide", async () => {
  const sitemap = await readFile("public/sitemap.xml", "utf8");
  assert.match(sitemap, /https:\/\/slopcheck\.axionventures\.com\.au\/guides\/<\/loc>/);
  assert.match(sitemap, /https:\/\/slopcheck\.axionventures\.com\.au\/guides\/replit-app-code-assessment\/<\/loc>/);
});

test("the guide index links every published guide", async () => {
  const index = await readFile("public/guides/index.html", "utf8");
  for (const guide of selectGuides(assessmentGuides).published) {
    assert.match(index, new RegExp(`href="/guides/${guide.slug}/"`));
  }
});
