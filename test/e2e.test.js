import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { parseRepo, pickFiles, analyse } from "../public/analysis.js";
import { createApp } from "../src/worker.js";
import { checkoutEvent, makeEnv, makeFetch, stripeHeader, webhookRequest } from "./helpers.js";

const SECRET = "whsec_test_secret";
const NOW = new Date("2026-12-05T01:00:00.000Z");
const nowSeconds = Math.floor(NOW.getTime() / 1000);

test("E2E site assets, SEO internal links, JSON-LD offers, and browser import path are intact", async () => {
  const [indexHtml, appJs, sampleHtml, pricingMd, reportHtml] =
    await Promise.all([
      readFile("public/index.html", "utf8"),
      readFile("public/app.js", "utf8"),
      readFile("public/sample-report/index.html", "utf8"),
      readFile("public/pricing.md", "utf8"),
      readFile("public/report/index.html", "utf8"),
    ]);

  assert.match(appJs, /from\s+['"]\.\/assessment-engine\.js['"]/);
  assert.match(appJs, /from\s+['"]\.\/results-lib\.js['"]/);
  for (const asset of ["assessment-engine.js", "results-lib.js", "render-result.js", "sponsor.js", "app.js"]) {
    await assert.doesNotReject(readFile(`public/${asset}`, "utf8"));
  }
  assert.match(indexHtml, /from\s+['"]?\/app\.js['"]?|src="\/app\.js"/);
  assert.match(indexHtml, /rel="canonical"/);
  assert.match(indexHtml, /href="\/report\/#purchase"/);
  assert.doesNotMatch(indexHtml, /https:\/\/buy\.stripe\.com/);
  assert.match(reportHtml, /Checkout is paused while we verify delivery/);
  assert.match(indexHtml, /"@type":\s*"Offer"/);
  assert.match(indexHtml, /"price":\s*"79"/);
  assert.doesNotMatch(indexHtml, /Autonomous Agent Fix PR/i);
  assert.doesNotMatch(pricingMd, /Autonomous Agent Fix PR/i);

  for (const route of [
    "/report/",
    "/methodology/",
    "/ci/",
    "/sample-report/",
    "/pricing.md",
    "/llms.txt",
    "/teardowns/",
    "/check/",
    "/ai-code-review/",
    "/technical-due-diligence/",
    "/vibe-coding-risks/",
    "/nextjs-code-review/",
    "/lovable-app-review/",
    "/bolt-app-review/",
    "/terms/",
  ]) {
    assert.ok(indexHtml.includes(`href="${route}"`), `homepage links to ${route}`);
  }

  assert.match(sampleHtml, /\/sample-report\/assessment\.pdf/);
  assert.match(sampleHtml, /\/sample-report\/backlog\.md/);
  assert.match(sampleHtml, /\/sample-report\/evidence\.json/);
  assert.match(pricingMd, /A\$79/);
});

test("E2E free browser pipeline analyses a repository with clickable evidence paths", () => {
  const parsed = parseRepo("https://github.com/example/messy-repo.git");
  assert.deepEqual(parsed, { owner: "example", repo: "messy-repo" });

  const files = {
    "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" } }),
    "tsconfig.json": '{ "compilerOptions": { "strict": false } }',
    "src/app.ts": "const val = input as any;\ndocument.body.innerHTML = val;\n",
    ".env": "SECRET=abc\n",
  };
  const chosen = pickFiles(Object.keys(files));
  assert.ok(chosen.includes("package.json"));
  assert.ok(chosen.includes("tsconfig.json"));

  const result = analyse({ paths: Object.keys(files), files });
  assert.ok(result.score > 0);
  assert.ok(result.findings.some((f) => f.id === "no-tests"));
  assert.ok(result.findings.some((f) => f.id === "strict-off"));
  assert.ok(result.findings.some((f) => f.id === "committed-env" && f.evidence.includes(".env")));
});

test("E2E paid customer journey: Stripe checkout -> 4-axis analysis -> PDF & MD email -> signed downloads -> replay & refund", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const handler = createApp({ fetchImpl, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });

  // 1. Valid checkout webhook delivers PDF + Markdown backlog
  const payload = JSON.stringify(checkoutEvent({ eventId: "evt_e2e_1", sessionId: "cs_e2e_1" }));
  const header = await stripeHeader(payload, SECRET, nowSeconds);
  const res = await handler(webhookRequest(payload, header), env);
  assert.equal(res.status, 200);

  const email = calls.find((c) => c.url.startsWith("https://api.resend.com/emails"));
  assert.ok(email);
  assert.equal(email.json.attachments.length, 2);

  const pdfUrl = email.json.text.match(/https:\/\/slopcheck\.test\/report\/[^\s]+/)[0];
  const mdUrl = email.json.text.match(/https:\/\/slopcheck\.test\/report\/[^\s]+format=md/)[0];

  const pdfRes = await handler(new Request(pdfUrl), env);
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
  const pdfText = new TextDecoder("latin1").decode(new Uint8Array(await pdfRes.arrayBuffer()));
  assert.ok(pdfText.startsWith("%PDF-1.4"));

  const mdRes = await handler(new Request(mdUrl), env);
  assert.equal(mdRes.status, 200);
  const mdBody = await mdRes.text();
  assert.match(mdBody, /# Slopcheck Remediation Backlog: example\/messy-repo/);
  assert.match(mdBody, /## Wave 1:/);
  assert.match(mdBody, /Acceptance criteria/);

  // 2. Replay of same event is acknowledged once with no second email
  const replayRes = await handler(webhookRequest(payload, header), env);
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).duplicate, true);
  assert.equal(calls.filter((c) => c.url.startsWith("https://api.resend.com/emails")).length, 1);

  // 3. Unreadable repo triggers automatic refund + failure email
  const failFetch = makeFetch({ repoStatus: 404 });
  const failHandler = createApp({ fetchImpl: failFetch.fetch, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });
  const failPayload = JSON.stringify(checkoutEvent({ eventId: "evt_e2e_fail", sessionId: "cs_e2e_fail" }));
  const failHeader = await stripeHeader(failPayload, SECRET, nowSeconds);
  const failRes = await failHandler(webhookRequest(failPayload, failHeader), env);
  assert.equal(failRes.status, 200);
  assert.ok(failFetch.calls.some((c) => c.url.startsWith("https://api.stripe.com/v1/refunds")));
});
