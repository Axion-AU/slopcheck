import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { STRIPE_URL } from "../src/site/layout.js";
import { createApp } from "../src/worker.js";
import { makeEnv, makeFetch } from "./helpers.js";

const NOW = new Date("2026-12-05T01:00:00.000Z");

function memoryKv() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async put(key, value, options = {}) {
      map.set(key, value);
      if (options.expirationTtl) map.set(`${key}:ttl`, options.expirationTtl);
    },
  };
}

function app(fetchImpl) {
  return createApp({ fetchImpl, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });
}

function leadRequest(body, method = "POST") {
  return new Request("https://slopcheck.test/api/lead", {
    method,
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": "203.0.113.7",
    },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
}

test("invoice rail stores a lead and notifies ops without emailing the customer", async () => {
  const env = makeEnv({
    LEADS: memoryKv(),
    UMAMI_URL: "https://analytics.axionventures.com.au",
    UMAMI_WEBSITE_ID: "test-website",
  });
  const { fetch: fetchImpl, calls } = makeFetch();
  // Server events use the runtime's global fetch, not the injected fulfilment fetch.
  const originalFetch = globalThis.fetch;
  const serverCalls = [];
  globalThis.fetch = async (url, options) => {
    serverCalls.push({ url: String(url), options });
    return new Response("ok", { status: 200 });
  };
  let res;
  try {
    res = await app(fetchImpl)(leadRequest({ email: "buyer@example.com", repo: "https://github.com/owner/repo", note: "hello" }), env);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.stored, true);
  assert.equal(body.email_sent, false, "Stripe owns receipts; no acknowledgement email is sent to the customer");
  assert.ok(env.LEADS.map.has(`lead:${body.lead_id}`));
  assert.ok([...env.LEADS.map.keys()].some((k) => k.startsWith("rl:")), "per-IP rate-limit key");
  const stored = JSON.parse(env.LEADS.map.get(`lead:${body.lead_id}`));
  assert.equal(stored.email, "buyer@example.com");
  assert.equal(stored.note, "hello");
  assert.equal(stored.repo, "owner/repo");
  assert.equal(env.LEADS.map.get(`lead:${body.lead_id}:ttl`), 30 * 86400);
  const durable = JSON.parse(
    new TextDecoder().decode(env.REPORT_BUCKET.objects.get(`leads/${body.lead_id}.json`).bytes),
  );
  assert.equal(durable.email, "buyer@example.com");
  assert.equal(durable.repo, "owner/repo");
  assert.equal(body.durable_stored, true);
  const notices = calls.filter((c) => c.url.includes("api.resend.com"));
  assert.equal(notices.length, 1, "one internal notification is sent");
  assert.deepEqual(notices[0].json.to, ["hello@axionventures.com.au"]);
  assert.notEqual(notices[0].json.to[0], "buyer@example.com", "the customer is not emailed");
  assert.match(notices[0].json.subject, /owner\/repo/);
  assert.match(notices[0].json.text, /buyer@example\.com/);
  assert.match(notices[0].json.text, /internal\/ops\/leads/);
  assert.equal(serverCalls.filter((c) => c.url.includes("analytics.axionventures.com.au/api/send")).length, 1);
});

test("durable invoice leads are readable through the authenticated ops endpoint only", async () => {
  const env = makeEnv({ LEADS: memoryKv(), RUNNER_AUTH_TOKEN: "runner-secret" });
  const { fetch: fetchImpl } = makeFetch();
  const handler = app(fetchImpl);
  const created = await handler(
    leadRequest({ email: "buyer@example.com", repo: "owner/repo", note: "invoice please" }),
    env,
  );
  assert.equal(created.status, 200);
  const { lead_id: leadId } = await created.json();

  const denied = await handler(new Request("https://slopcheck.test/internal/ops/leads"), env);
  assert.equal(denied.status, 401);

  const allowed = await handler(
    new Request("https://slopcheck.test/internal/ops/leads", {
      headers: { Authorization: "Bearer runner-secret" },
    }),
    env,
  );
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.ok, true);
  assert.equal(body.totalLeads, 1);
  assert.equal(body.leads.length, 1);
  assert.equal(body.leads[0].id, leadId);
  assert.equal(body.leads[0].email, "buyer@example.com");
  assert.equal(body.leads[0].repo, "owner/repo");
});

test("invoice rail validates input, rate limits and rejects non-POST", async () => {
  const env = makeEnv({ LEADS: memoryKv() });
  const { fetch: fetchImpl } = makeFetch();
  const handler = app(fetchImpl);
  for (const body of [{ email: "nope", repo: "owner/repo" }, { email: "a@b.com", repo: "bad repo" }]) {
    const res = await handler(leadRequest(body), env);
    assert.equal(res.status, 400);
  }
  const noStore = await handler(leadRequest({ email: "a@b.com", repo: "owner/repo" }), makeEnv());
  assert.equal(noStore.status, 503);
  for (let i = 0; i < 10; i += 1) {
    const res = await handler(leadRequest({ email: "a@b.com", repo: "owner/repo" }), env);
    assert.equal(res.status, 200);
  }
  const limited = await handler(leadRequest({ email: "a@b.com", repo: "owner/repo" }), env);
  assert.equal(limited.status, 429);
  const wrongMethod = await handler(leadRequest({ email: "a@b.com", repo: "owner/repo" }, "GET"), env);
  assert.equal(wrongMethod.status, 405);
});

test("adding /api/lead did not displace the runner and ops routes", async () => {
  const env = makeEnv({ LEADS: memoryKv(), RUNNER_AUTH_TOKEN: "runner-secret" });
  const { fetch: fetchImpl } = makeFetch();
  const handler = app(fetchImpl);
  const unauthenticated = await handler(new Request("https://slopcheck.test/internal/jobs/claim", { method: "POST" }), env);
  assert.equal(unauthenticated.status, 401, "internal jobs route is still dispatched");
  const unknown = await handler(new Request("https://slopcheck.test/internal/not-a-route"), env);
  assert.equal(unknown.status, 404);
});

test("generated pages keep only valid routes and carry the analytics bridge", async () => {
  const index = await readFile("public/index.html", "utf8");
  const report = await readFile("public/report/index.html", "utf8");
  const sitemap = await readFile("public/sitemap.xml", "utf8");
  const llms = await readFile("public/llms.txt", "utf8");
  for (const html of [index, report]) {
    assert.match(html, /\/analytics\.js/);
    assert.match(html, /\/instrument-scan\.js/);
    assert.ok(html.includes(`href="${STRIPE_URL}"`));
  }
  assert.match(index, /data-funnel-scan-form/);
  assert.match(index, /data-funnel-result/);
  assert.match(index, /id="leadForm"/);
  const removed = ["/findings/", "/check/", "/care/", "/teardowns/", "/vibe-coding-risks/", "/ai-code-review/", "/technical-due-diligence/"];
  for (const path of removed) {
    assert.doesNotMatch(index, new RegExp(path.replace(/\//g, "\\/")));
    assert.doesNotMatch(sitemap, new RegExp(path.replace(/\//g, "\\/")));
    assert.doesNotMatch(llms, new RegExp(path.replace(/\//g, "\\/")));
  }
});

test("findings pages contain no removed links or banned framing", async () => {
  for (const file of ["docs/editorial-drafts/findings/index.html", "docs/editorial-drafts/findings/no-tests/index.html"]) {
    const html = await readFile(file, "utf8");
    assert.doesNotMatch(html, /19 out of 100|19\/100/);
    assert.doesNotMatch(html, /href="\/(?:check|care|teardowns|vibe-coding-risks|ai-code-review|technical-due-diligence|nextjs-code-review|lovable-app-review|bolt-app-review)(?:\/|")/);
    for (const href of html.match(/href="(\/[^"#]*)"/g) || []) {
      const path = href.slice(6, -1);
      const allowed = ["/", "/report/", "/methodology/", "/styles.css", "/analytics.js", "/instrument-scan.js", "/favicon.ico"];
      assert.ok(path.startsWith("/findings/") || allowed.includes(path), `${file} links ${path}`);
    }
  }
});

test("styles use only tokens defined in the local design system", async () => {
  const css = await readFile("public/styles.css", "utf8");
  const defined = new Set([...css.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  const missing = [...used].filter((token) => !defined.has(token));
  assert.deepEqual(missing, [], `undefined CSS tokens: ${missing.join(", ")}`);
});
