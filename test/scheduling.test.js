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

  // 1. Payment confirmed -> immediate order confirmation email & persisted scheduledDeliveryAt in [30m, 90m]
  const wh1 = await app(webhookRequest(evPayload, sig), env);
  assert.equal(wh1.status, 200);
  const order1 = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(order1.status, "queued");
  assert.equal(order1.confirmationEmailSent, true);
  assert.ok(order1.scheduledDeliveryAt);
  const schedMs = Date.parse(order1.scheduledDeliveryAt);
  assert.ok(schedMs >= now.getTime() + 30 * 60_000 && schedMs <= now.getTime() + 90 * 60_000);
  const confirmCalls = calls.filter((c) => c.url === "https://api.resend.com/emails");
  assert.equal(confirmCalls.length, 1);
  assert.match(confirmCalls[0].json.subject, /Order confirmed/);
  assert.match(confirmCalls[0].json.text, /30 to 90 minutes/);

  // 2. Duplicate Stripe webhook -> identical scheduledDeliveryAt, no extra confirmation email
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

  // 5. Cron trigger AT/AFTER scheduledDeliveryAt delivers PDF+MD email once & removes pending schedule item
  now = new Date(schedMs + 1_000);
  const dueTick = await cron({}, env);
  assert.equal(dueTick.dispatched, 1);
  assert.equal(await bucket.get("scheduled-deliveries/cs_test_1.json"), null);
  const deliveredOrder = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(deliveredOrder.status, "delivered");
  const allEmails = calls.filter((c) => c.url === "https://api.resend.com/emails");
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
  assert.ok(badFetch.calls.some((c) => c.url === "https://api.resend.com/emails" && /could not build/i.test(c.json.subject)));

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
