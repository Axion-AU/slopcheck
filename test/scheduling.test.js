import { test } from "node:test";
import assert from "node:assert/strict";

import { createApp, createScheduledHandler } from "../src/worker.js";
import { computeScheduledDeliveryAt, resolveDeliveryWindow } from "../src/fulfilment.js";
import { JOB_STATUS, claimNextJob, getJob } from "../src/jobs/queue.js";
import { createOrderStore } from "../src/orders/store.js";
import { classifyRepository } from "../src/engine/classify.js";
import { DIMENSIONS, SCANNER_STATUS, CLASSIFICATIONS, makeEvidenceItem } from "../src/engine/schema.js";
import { triageAssessment } from "../src/engine/triage.js";
import { MemoryBucket, checkoutEvent, makeEnv, makeFetch, stripeHeader, webhookRequest } from "./helpers.js";

function makeSchedulingEnv(overrides = {}) {
  const bucket = new MemoryBucket();
  bucket.list = async ({ prefix = "" } = {}) => ({
    objects: [...bucket.objects.keys()]
      .filter((k) => k.startsWith(prefix))
      .sort()
      .map((key) => ({ key })),
    truncated: false,
  });
  bucket.delete = async (key) => {
    bucket.objects.delete(key);
  };
  return makeEnv({
    ANALYSIS_MODE: "async",
    SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
    CHECKOUT_LIVEMODE: "false",
    RUNNER_AUTH_TOKEN: "sched_runner_token",
    REPORT_BUCKET: bucket,
    ...overrides,
  });
}

function minimalAssessment() {
  const tree = {
    paths: ["src/index.ts", "package.json", "tsconfig.json"],
    files: {
      "src/index.ts": "export const ok = true;\n",
      "package.json": '{"name":"ex","private":true}',
      "tsconfig.json": '{"compilerOptions":{"strict":true}}',
    },
  };
  const profile = classifyRepository(tree);
  const scannerRuns = [{ tool: "gitleaks", version: "8.30.1", status: SCANNER_STATUS.OK, findingsCount: 0 }];
  const ev = makeEvidenceItem({
    tool: { name: "engineering-audit", version: "4.0.0" },
    ruleId: "unused-internal-export",
    dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
    path: "src/index.ts",
    startLine: 1,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "1 internal export is unreferenced across the repository (ok)",
    summary: "Exported symbol ok in src/index.ts has no static references.",
  });
  const triaged = triageAssessment({ profile, scannerRuns, rawEvidence: [ev] });
  return { tree, assessment: { version: "4.0.0", commitSha: "b".repeat(40), profile, scannerRuns, triaged } };
}

test("resolveDeliveryWindow defaults to 30-90 minutes uniform random and supports shortened seconds window", () => {
  const def = resolveDeliveryWindow({});
  assert.equal(def.minMs, 30 * 60_000);
  assert.equal(def.maxMs, 90 * 60_000);
  assert.equal(def.label, "30 to 90 minutes");

  const start = new Date("2026-12-05T10:00:00.000Z");
  const lo = computeScheduledDeliveryAt(start, {}, () => 0);
  const mid = computeScheduledDeliveryAt(start, {}, () => 0.5);
  const hi = computeScheduledDeliveryAt(start, {}, () => 1);
  assert.equal(lo.scheduledDeliveryAt, "2026-12-05T10:30:00.000Z");
  assert.equal(mid.scheduledDeliveryAt, "2026-12-05T11:00:00.000Z");
  assert.equal(hi.scheduledDeliveryAt, "2026-12-05T11:30:00.000Z");

  const short = resolveDeliveryWindow({ DELIVERY_DELAY_MIN_SECONDS: "15", DELIVERY_DELAY_MAX_SECONDS: "45" });
  assert.equal(short.minMs, 15_000);
  assert.equal(short.maxMs, 45_000);
  assert.equal(short.label, "15 to 45 seconds");

  // Production livemode guard: sandbox seconds variables cannot leak into production
  const liveGuarded = resolveDeliveryWindow({
    CHECKOUT_LIVEMODE: "true",
    DELIVERY_DELAY_MIN_SECONDS: "20",
    DELIVERY_DELAY_MAX_SECONDS: "40",
  });
  assert.equal(liveGuarded.minMs, 30 * 60_000);
  assert.equal(liveGuarded.maxMs, 90 * 60_000);
  assert.equal(liveGuarded.label, "30 to 90 minutes");
});

test("scheduled delivery persists across duplicate webhooks, releases worker immediately, waits until scheduledDeliveryAt, and sends once", async () => {
  const env = makeSchedulingEnv();
  const bucket = env.REPORT_BUCKET;
  let now = new Date("2026-12-05T10:00:00.000Z");
  const { fetch: fetchImpl, calls } = makeFetch();
  const app = createApp({ fetchImpl, now: () => now, logger: { info() {}, warn() {}, error() {} } });
  const cron = createScheduledHandler({ fetchImpl, now: () => now, logger: { info() {}, warn() {}, error() {} } });

  const ts = Math.floor(now.getTime() / 1000);
  const evPayload = JSON.stringify(checkoutEvent());
  const sig = await stripeHeader(evPayload, env.STRIPE_WEBHOOK_SECRET, ts);

  // 1. Payment confirmed -> 1 confirmation email (no report yet) & persisted scheduledDeliveryAt in [30m, 90m]
  const wh1 = await app(webhookRequest(evPayload, sig), env);
  assert.equal(wh1.status, 200);
  const order1 = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(order1.status, "queued");
  assert.ok(order1.scheduledDeliveryAt);
  const schedMs = Date.parse(order1.scheduledDeliveryAt);
  assert.ok(schedMs >= now.getTime() + 30 * 60_000 && schedMs <= now.getTime() + 90 * 60_000);
  assert.equal(calls.filter((c) => c.url === "https://api.resend.com/emails").length, 1);

  // 2. Duplicate Stripe webhook -> identical scheduledDeliveryAt, still 1 confirmation email
  const wh2 = await app(webhookRequest(evPayload, sig), env);
  assert.equal((await wh2.json()).duplicate, true);
  assert.equal(calls.filter((c) => c.url === "https://api.resend.com/emails").length, 1);

  // 3. Runner executes assessment immediately -> stores validated PDF/MD/JSON & releases worker job
  const authHeaders = {
    "content-type": "application/json",
    authorization: `Bearer ${env.RUNNER_AUTH_TOKEN}`,
  };
  const claimRes = await app(
    new Request("https://slopcheck.test/internal/jobs/claim", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ workerId: "nexus-1" }),
    }),
    env
  );
  const { job } = await claimRes.json();
  assert.equal(job.id, "cs_test_1");

  const { tree, assessment } = minimalAssessment();
  now = new Date("2026-12-05T10:00:25.000Z");
  const completeRes = await app(
    new Request(`https://slopcheck.test/internal/jobs/${job.id}/complete`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        workerId: "nexus-1",
        tree: { treeFiles: 3, analysedFiles: 3, paths: tree.paths },
        assessment,
      }),
    }),
    env
  );
  assert.equal(completeRes.status, 200);
  const compJson = await completeRes.json();
  assert.equal(compJson.scheduled, true);

  // Worker job is COMPLETED and released; deliverables stored in R2; report email NOT sent yet
  const store = createOrderStore({ REPORT_BUCKET: bucket });
  assert.equal((await getJob(store, "cs_test_1")).status, JOB_STATUS.COMPLETED);
  assert.equal(await claimNextJob({ store, workerId: "nexus-2", now: () => now }), null);
  assert.ok(await bucket.get("reports/cs_test_1.pdf"));
  assert.ok(await bucket.get("backlogs/cs_test_1.md"));
  assert.ok(await bucket.get("evidence/cs_test_1.json"));
  assert.ok(await bucket.get("scheduled-deliveries/cs_test_1.json"));
  const readyOrder = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(readyOrder.status, "ready_for_delivery");
  assert.equal(readyOrder.scheduledDeliveryAt, order1.scheduledDeliveryAt, "scheduledDeliveryAt must never mutate");
  assert.equal(calls.filter((c) => c.url === "https://api.resend.com/emails").length, 1);

  // 4. Cron trigger BEFORE scheduledDeliveryAt does NOT deliver
  now = new Date(schedMs - 60_000);
  const earlyTick = await cron({}, env);
  assert.equal(earlyTick.dispatched, 0);
  assert.equal(earlyTick.skipped, 1);
  assert.equal(calls.filter((c) => c.url === "https://api.resend.com/emails").length, 1);

  // 5. Cron trigger AT/AFTER scheduledDeliveryAt delivers PDF+MD email once (no ops copy) & removes pending schedule item
  now = new Date(schedMs + 1_000);
  const dueTick = await cron({ ...env, OPS_EMAIL: "ops@example.com" }, { ...env, OPS_EMAIL: "ops@example.com" });
  assert.equal(dueTick.dispatched, 1);
  assert.equal(await bucket.get("scheduled-deliveries/cs_test_1.json"), null);
  const deliveredOrder = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(deliveredOrder.status, "delivered");
  const allEmails = calls.filter((c) => c.url === "https://api.resend.com/emails");
  assert.equal(allEmails.length, 2, "normal customer journey sends exactly 1 confirmation + 1 delivery email total");
  assert.equal(allEmails.filter((c) => /We've received your SlopCheck order/.test(c.json.subject)).length, 1);
  const buyerDelivery = allEmails.filter((c) => /Your SlopCheck assessment/.test(c.json.subject));
  assert.equal(buyerDelivery.length, 1);
  assert.equal(buyerDelivery[0].json.attachments.length, 2);

  // 6. Repeated cron ticks never duplicate delivery
  const repeatTick = await cron({}, env);
  assert.equal(repeatTick.dispatched, 0);
  assert.equal(calls.filter((c) => c.url === "https://api.resend.com/emails" && /Your SlopCheck assessment/.test(c.json.subject)).length, 1);

  // 7. Signed download URL works after scheduled delivery
  const dlUrl = buyerDelivery[0].json.text.match(/https:\/\/slopcheck\.test\/report\/[^\s]+/)[0];
  const dlRes = await app(new Request(dlUrl), env);
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.headers.get("content-type"), "application/pdf");
});

test("scheduled delivery recovers after transient Resend outage and sends immediate failure/refund notifications", async () => {
  const env = makeSchedulingEnv();
  const bucket = env.REPORT_BUCKET;
  let now = new Date("2026-12-05T10:00:00.000Z");

  // Bad repository triggers immediate refund + failure email without waiting for 30-90m window
  const badFetch = makeFetch();
  const badApp = createApp({ fetchImpl: badFetch.fetch, now: () => now, logger: { info() {}, warn() {}, error() {} } });
  const badEv = checkoutEvent({ eventId: "evt_bad_1", sessionId: "cs_test_bad_1", repo: "not-a-valid-repo" });
  const badPayload = JSON.stringify(badEv);
  await badApp(
    webhookRequest(badPayload, await stripeHeader(badPayload, env.STRIPE_WEBHOOK_SECRET, Math.floor(now.getTime() / 1000))),
    env
  );
  const badOrder = JSON.parse(await (await bucket.get("orders/cs_test_bad_1.json")).text());
  assert.equal(badOrder.status, "refunded");
  assert.ok(badFetch.calls.some((c) => c.url === "https://api.stripe.com/v1/refunds"));
  assert.ok(badFetch.calls.some((c) => c.url === "https://api.resend.com/emails" && /could not (?:complete|build)/i.test(c.json.subject)));

  // Transient Resend outage at delivery time -> keeps scheduled item pending, then recovers on next cron tick
  const okFetch = makeFetch();
  const appOk = createApp({ fetchImpl: okFetch.fetch, now: () => now, logger: { info() {}, warn() {}, error() {} } });
  const goodEv = checkoutEvent({ eventId: "evt_retry_1", sessionId: "cs_test_retry_1" });
  const goodPayload = JSON.stringify(goodEv);
  await appOk(
    webhookRequest(goodPayload, await stripeHeader(goodPayload, env.STRIPE_WEBHOOK_SECRET, Math.floor(now.getTime() / 1000))),
    env
  );
  const authHeaders = { "content-type": "application/json", authorization: `Bearer ${env.RUNNER_AUTH_TOKEN}` };
  await appOk(new Request("https://slopcheck.test/internal/jobs/claim", { method: "POST", headers: authHeaders, body: JSON.stringify({ workerId: "w1" }) }), env);
  const { tree, assessment } = minimalAssessment();
  await appOk(
    new Request("https://slopcheck.test/internal/jobs/cs_test_retry_1/complete", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ workerId: "w1", tree: { treeFiles: 3, analysedFiles: 3, paths: tree.paths }, assessment }),
    }),
    env
  );

  const ord = JSON.parse(await (await bucket.get("orders/cs_test_retry_1.json")).text());
  now = new Date(Date.parse(ord.scheduledDeliveryAt) + 1000);

  const outageCron = createScheduledHandler({ fetchImpl: makeFetch({ resendStatus: 500 }).fetch, now: () => now, logger: { info() {}, warn() {}, error() {} } });
  const failedTick = await outageCron({}, env);
  assert.equal(failedTick.failed, 1);
  assert.ok(await bucket.get("scheduled-deliveries/cs_test_retry_1.json"), "pending schedule item preserved across transient failure");

  const recoveredCron = createScheduledHandler({ fetchImpl: okFetch.fetch, now: () => now, logger: { info() {}, warn() {}, error() {} } });
  const okTick = await recoveredCron({}, env);
  assert.equal(okTick.dispatched, 1);
  assert.equal(await bucket.get("scheduled-deliveries/cs_test_retry_1.json"), null);
  const finalOrd = JSON.parse(await (await bucket.get("orders/cs_test_retry_1.json")).text());
  assert.equal(finalOrd.status, "delivered");
});

test("verified Bluesky share queues the pinned A$15.80 report and public cron delivers it once", async () => {
  let now = new Date("2026-12-05T10:00:00.000Z");
  const revision = "b".repeat(40);
  const treeSha = "a".repeat(40);
  const checkoutId = "cs_test_share_1";
  const checkoutUrl = `https://checkout.stripe.com/c/pay/${checkoutId}`;
  const origin = "https://slopcheck.test";
  const hooksOrigin = "https://hooks.slopcheck.test";
  const env = makeSchedulingEnv({
    SHARE_PROMOTION_ENABLED: "true",
    SHARE_STRIPE_CHECKOUT_KEY: "rk_test_mock",
    SHARE_STRIPE_STANDARD_PRICE: "price_fixture",
    SHARE_STRIPE_COUPON: "coupon_fixture",
    SHARE_SIGNING_KEY: "share_signing_fixture",
  });
  const hookEnv = { ...env, PUBLIC_BASE_URL: hooksOrigin, REPORT_SIGNING_KEY: "isolated_hooks_signing" };
  const { fetch: fallback, calls } = makeFetch();
  let validText;
  let validLink;
  let stripeCreations = 0;
  let returnPost = false;
  const fetchImpl = async (value, options) => {
    const url = new URL(value);
    if (url.hostname === "api.github.com") {
      return Response.json(url.pathname.endsWith("/HEAD")
        ? { sha: revision, commit: { tree: { sha: treeSha } } }
        : { id: 42, full_name: "example/messy-repo", private: false });
    }
    if (url.hostname === "public.api.bsky.app") {
      assert.equal(url.pathname, "/xrpc/app.bsky.feed.getPostThread");
      const uri = url.searchParams.get("uri");
      return Response.json({ thread: { post: {
        uri,
        author: { did: "did:plc:fixture" },
        indexedAt: now.toISOString(),
        record: {
          text: returnPost ? validText : "An undisclosed post",
          facets: [{ features: [{ $type: "app.bsky.richtext.facet#link", uri: validLink }] }],
        },
      } } });
    }
    if (url.pathname === "/v1/checkout/sessions") {
      stripeCreations++;
      assert.equal(options.body.get("line_items[0][price]"), "price_fixture");
      assert.equal(options.body.get("discounts[0][coupon]"), "coupon_fixture");
      assert.equal(options.body.has("allow_promotion_codes"), false);
      assert.equal(options.body.get("metadata[repo]"), "example/messy-repo");
      assert.equal(new URL(options.body.get("cancel_url")).searchParams.get("repo"), "example/messy-repo");
      return Response.json({
        id: checkoutId, url: checkoutUrl, livemode: false, currency: "aud",
        amount_subtotal: 7900, amount_total: 1580, total_details: { amount_discount: 6320 },
        expires_at: Math.floor(now.getTime() / 1000) + 3600,
      });
    }
    return fallback(value, options);
  };
  const options = { fetchImpl, now: () => now, logger: { info() {}, warn() {}, error() {} } };
  const app = createApp(options);
  const promo = (body, requestOrigin = origin) => app(new Request(`${origin}/api/share-promotion`, {
    method: "POST", headers: { Origin: requestOrigin }, body: JSON.stringify(body),
  }), env);
  const start = { action: "start", repository: "example/messy-repo", tree: treeSha, verdict: "Investigate", files: 3 };
  assert.equal((await promo(start, "https://elsewhere.test")).status, 403);
  assert.equal((await promo({ ...start, tree: "c".repeat(40) })).status, 409);
  const challenge = await (await promo(start)).json();
  validText = challenge.text;
  validLink = validText.split("\n").at(-1);
  const verification = { action: "verify", token: challenge.token, post: "https://bsky.app/profile/did:plc:fixture/post/abc" };
  assert.equal((await promo({ ...verification, token: challenge.token + "a" })).status, 404);
  assert.equal((await promo(verification)).status, 422);
  assert.equal(stripeCreations, 0);
  returnPost = true;
  const issued = { checkout: checkoutUrl, expiresAt: now.getTime() + 3600_000 };
  assert.deepEqual(await (await promo(verification)).json(), issued);
  assert.deepEqual(await (await promo(verification)).json(), issued);
  const repeat = await (await promo(start)).json();
  validText = repeat.text;
  validLink = validText.split("\n").at(-1);
  assert.equal((await promo({ ...verification, token: repeat.token, post: verification.post.replace("/abc", "/def") })).status, 409);
  assert.equal(stripeCreations, 1);

  const event = checkoutEvent({ sessionId: checkoutId });
  Object.assign(event.data.object, {
    payment_link: null, custom_fields: [],
    amount_subtotal: 7900, amount_total: 1580, total_details: { amount_discount: 6320 },
    metadata: { repo: "example/messy-repo", share_campaign: "assessment-share-v1" },
  });
  const paidEvent = async (session) => {
    const payload = JSON.stringify({ ...event, data: { object: session } });
    return app(webhookRequest(payload, await stripeHeader(payload, hookEnv.STRIPE_WEBHOOK_SECRET, now.getTime() / 1000)), hookEnv);
  };
  assert.equal((await (await paidEvent({ ...event.data.object, id: "cs_test_unissued" })).json()).ignored, true);
  assert.equal((await (await paidEvent(event.data.object)).json()).processed, "queued");
  assert.equal((await (await paidEvent(event.data.object)).json()).duplicate, true);

  const runner = (path, payload) => app(new Request(`${hooksOrigin}/internal/jobs/${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${env.RUNNER_AUTH_TOKEN}` },
    body: JSON.stringify({ workerId: "runner-fixture", ...payload }),
  }), hookEnv);
  const { job } = await (await runner("claim")).json();
  assert.equal(job.revision, revision);
  const { tree, assessment } = minimalAssessment();
  assert.equal((await runner(`${job.id}/complete`, {
    tree: { treeFiles: 3, analysedFiles: 3, paths: tree.paths }, assessment,
  })).status, 200);
  const store = createOrderStore(env);
  const order = await store.getOrder(checkoutId);
  assert.equal(order.amount, 1580);
  assert.equal(order.amountDiscount, 6320);
  now = new Date(Date.parse(order.scheduledDeliveryAt) + 1000);
  const cron = createScheduledHandler(options);
  const publicEnv = { ...env, STRIPE_WEBHOOK_SECRET: undefined, ASSETS: {} };
  assert.equal((await cron({ scheduledTime: Date.UTC(2026, 11, 5, 12, 7) }, publicEnv)).dispatched, 1);
  assert.equal((await cron({}, publicEnv)).dispatched, 0);
  const emails = calls.filter((call) => call.url === "https://api.resend.com/emails");
  assert.equal(emails.length, 2, "one confirmation at checkout plus one delivered report");
  assert.equal(emails.filter((c) => /We've received your SlopCheck order/.test(c.json.subject)).length, 1);
  const reportEmail = emails.find((c) => /Your SlopCheck (?:assessment|report) for/.test(c.json.subject));
  const signedLink = reportEmail.json.text.match(/https:\/\/hooks\.slopcheck\.test\/report\/[^\s]+/)[0];
  assert.equal((await app(new Request(signedLink), hookEnv)).status, 200);
  assert.equal((await app(new Request(signedLink.replace(hooksOrigin, origin)), publicEnv)).status, 403);
  const stats = await app(new Request(`${origin}/api/assessment-activity`), publicEnv);
  assert.deepEqual(await stats.json(), { reportsGenerated: 1 });
});

test("hooks cron reconciles and still dispatches due deliveries without the public cron", async () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const { fetch: fetchImpl, calls } = makeFetch();
  // Hooks role: live mode, no ASSETS binding, no Stripe API key (reconciliation
  // short-circuits), so any dispatch here comes from the fall-through alone.
  const env = makeSchedulingEnv({ CHECKOUT_LIVEMODE: "true", STRIPE_SECRET_KEY: undefined });
  const bucket = env.REPORT_BUCKET;
  const store = createOrderStore({ REPORT_BUCKET: bucket });
  const orderId = "cs_live_hooks1";
  await store.saveOrder({
    id: orderId,
    email: "buyer@example.com",
    status: "ready_for_delivery",
    repository: "example/hooks-repo",
    amount: 7900,
    currency: "aud",
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  await store.putReport(orderId, new TextEncoder().encode("%PDF-1.4 fixture"));
  await store.putStoredJson(`scheduled-deliveries/${orderId}.json`, {
    orderId,
    repository: "example/hooks-repo",
    email: "buyer@example.com",
    scheduledDeliveryAt: new Date(now.getTime() - 60_000).toISOString(),
    status: "pending",
    leaseExpiresAt: null,
    attempts: 0,
    subject: "Your SlopCheck assessment",
    text: "report",
    html: "<p>report</p>",
    pdfFilename: "slopcheck-example-hooks-repo.pdf",
    backlogFilename: null,
    opsSummary: { findings: 1, tickets: 1 },
    createdAt: now.toISOString(),
  });

  const cron = createScheduledHandler({ fetchImpl, now: () => now, logger: { info() {}, warn() {}, error() {} } });
  const result = await cron({ cron: "*/5 * * * *", scheduledTime: now.getTime() }, env);
  assert.equal(result.reconciliation?.ok, false, "reconciliation branch ran (missing Stripe key)");
  assert.equal(result.dispatched, 1);
  assert.equal(await bucket.get(`scheduled-deliveries/${orderId}.json`), null);
  const delivered = await store.getOrder(orderId);
  assert.equal(delivered.status, "delivered");
  const emails = calls.filter((c) => c.url === "https://api.resend.com/emails");
  assert.equal(emails.length, 1);
  assert.deepEqual(emails[0].json.to, ["buyer@example.com"]);
});
