import { test } from "node:test";
import assert from "node:assert/strict";

import { createApp } from "../src/worker.js";
import { createOrderStore } from "../src/orders/store.js";
import { JOB_STATUS, claimNextJob, enqueueJob, failJobAttempt, getJob, heartbeatJob } from "../src/jobs/queue.js";
import { MemoryBucket, checkoutEvent, makeEnv, makeFetch, stripeHeader, webhookRequest } from "./helpers.js";
import { classifyRepository } from "../src/engine/classify.js";
import { DIMENSIONS, SCANNER_STATUS, CLASSIFICATIONS, makeEvidenceItem } from "../src/engine/schema.js";
import { triageAssessment } from "../src/engine/triage.js";

function makeListableEnv(overrides = {}) {
  const bucket = new MemoryBucket();
  bucket.list = async ({ prefix = "" } = {}) => ({
    objects: [...bucket.objects.keys()]
      .filter((k) => k.startsWith(prefix))
      .sort()
      .map((key) => ({ key })),
    truncated: false,
  });
  return makeEnv({
    ANALYSIS_MODE: "async",
    DELIVERY_DELAY_MIN_SECONDS: "0",
    DELIVERY_DELAY_MAX_SECONDS: "0",
    SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
    CHECKOUT_LIVEMODE: "false",
    RUNNER_AUTH_TOKEN: "runner_secret_token_123",
    REPORT_BUCKET: bucket,
    ...overrides,
  });
}

test("async job queue handles enqueue idempotency, claim leases, heartbeats, crash expiry, and permanent failure", async () => {
  const env = makeListableEnv();
  const store = createOrderStore({ bucket: env.REPORT_BUCKET });
  let clockMs = Date.parse("2026-12-05T02:00:00.000Z");
  const now = () => new Date(clockMs);

  const first = await enqueueJob({ store, order: { id: "ord_1", repository: "https://github.com/org/repo" }, now, maxAttempts: 2 });
  const dup = await enqueueJob({ store, order: { id: "ord_1", repository: "https://github.com/org/repo" }, now, maxAttempts: 2 });
  assert.equal(first.status, JOB_STATUS.QUEUED);
  assert.equal(dup.createdAt, first.createdAt);

  const claimed = await claimNextJob({ store, workerId: "nexus-1", leaseSeconds: 60, now });
  assert.equal(claimed.id, "ord_1");
  assert.equal(claimed.status, JOB_STATUS.LEASED);
  assert.equal(claimed.attempt, 1);

  assert.equal(await claimNextJob({ store, workerId: "nexus-2", leaseSeconds: 60, now }), null);

  clockMs += 30_000;
  const hb = await heartbeatJob({ store, jobId: "ord_1", workerId: "nexus-1", leaseSeconds: 60, now });
  assert.equal(hb.ok, true);

  // Advance past expired lease without heartbeat -> nexus-2 reclaims attempt 2
  clockMs += 90_000;
  const reclaimed = await claimNextJob({ store, workerId: "nexus-2", leaseSeconds: 60, now });
  assert.equal(reclaimed.id, "ord_1");
  assert.equal(reclaimed.attempt, 2);
  assert.equal(reclaimed.leasedBy, "nexus-2");

  // Permanent failure after exhausting maxAttempts=2
  const failed = await failJobAttempt({ store, jobId: "ord_1", workerId: "nexus-2", code: "repo_timeout", message: "timed out", retryable: true, now });
  assert.equal(failed.exhausted, true);
  assert.equal((await getJob(store, "ord_1")).status, JOB_STATUS.FAILED_PERMANENT);
});

test("Worker internal runner endpoints enforce bearer auth, accept runner complete -> PDF/email, and refund on failure", async () => {
  const env = makeListableEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const NOW = new Date("2026-12-05T03:00:00.000Z");
  const nowSeconds = Math.floor(NOW.getTime() / 1000);
  const app = createApp({ fetchImpl, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });

  // 1. Unauthenticated / wrong token runner calls rejected cleanly
  const unauthRes = await app(
    new Request("https://slopcheck.test/internal/jobs/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workerId: "nexus-1" }),
    }),
    env
  );
  assert.equal(unauthRes.status, 401);

  // 2. Stripe webhook enqueues job asynchronously without touching GitHub; the only email in the webhook turn is the order confirmation (no report yet)
  const payload = JSON.stringify(checkoutEvent());
  const header = await stripeHeader(payload, env.STRIPE_WEBHOOK_SECRET, nowSeconds);
  const webhookRes = await app(webhookRequest(payload, header), env);
  assert.equal(webhookRes.status, 200);
  const webhookJson = await webhookRes.json();
  assert.equal(webhookJson.processed, "queued");
  assert.equal(calls.length, 1, "async webhook turn sends only the confirmation email");
  assert.match(calls[0].json.subject, /We've received your SlopCheck order/);
  assert.equal(calls[0].json.attachments, undefined);

  // Duplicate Stripe delivery returns duplicate: true idempotently
  const dupRes = await app(webhookRequest(payload, header), env);
  assert.equal((await dupRes.json()).duplicate, true);

  // 3. Runner claims queued job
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
  assert.equal(claimRes.status, 200);
  const { job } = await claimRes.json();
  assert.equal(job.orderId, "cs_test_1");

  // 4. Runner posts heartbeat + complete with triaged v3 assessment
  const hbRes = await app(
    new Request(`https://slopcheck.test/internal/jobs/${job.id}/heartbeat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ workerId: "nexus-1" }),
    }),
    env
  );
  assert.equal(hbRes.status, 200);

  const tree = { paths: ["src/index.ts", "package.json", "tsconfig.json"], files: { "src/index.ts": "export const x = 1;", "package.json": '{"name":"ex","private":true}', "tsconfig.json": '{"compilerOptions":{"strict":true}}' } };
  const profile = classifyRepository(tree);
  const ev = makeEvidenceItem({
    tool: { name: "gitleaks", version: "8.30.1" },
    ruleId: "stripe-access-token",
    dimension: DIMENSIONS.SECRETS_SECURITY,
    path: "src/index.ts",
    startLine: 1,
    classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
    severity: "high",
    title: "Confirmed key",
    summary: "Provider key in src/index.ts",
  });
  const scannerRuns = [{ tool: "gitleaks", version: "8.30.1", status: SCANNER_STATUS.OK, findingsCount: 1 }];
  const triaged = triageAssessment({ profile, scannerRuns, rawEvidence: [ev] });

  const completeRes = await app(
    new Request(`https://slopcheck.test/internal/jobs/${job.id}/complete`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        workerId: "nexus-1",
        tree: { treeFiles: 3, analysedFiles: 3, paths: tree.paths },
        assessment: { version: "3.0.0", commitSha: "abc1234", profile, scannerRuns, triaged },
      }),
    }),
    env
  );
  assert.equal(completeRes.status, 200);
  const storedOrder = JSON.parse(await (await env.REPORT_BUCKET.get("orders/cs_test_1.json")).text());
  assert.equal(storedOrder.status, "delivered");
  assert.ok(await env.REPORT_BUCKET.get("reports/cs_test_1.pdf"));
  assert.ok(await env.REPORT_BUCKET.get("backlogs/cs_test_1.md"));
  assert.equal(calls.filter((c) => c.url === "https://api.resend.com/emails" && /Your SlopCheck assessment/.test(c.json.subject)).length, 1);

  // 5. Runner failure triggers automatic Stripe refund & failure email when non-retryable
  const failEnv = makeListableEnv();
  const { fetch: failFetchImpl, calls: failCalls } = makeFetch();
  const failApp = createApp({ fetchImpl: failFetchImpl, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });
  const ev2 = checkoutEvent({ eventId: "evt_fail_1", sessionId: "cs_test_fail_1" });
  const p2 = JSON.stringify(ev2);
  await failApp(webhookRequest(p2, await stripeHeader(p2, failEnv.STRIPE_WEBHOOK_SECRET, nowSeconds)), failEnv);
  const c2 = await (await failApp(new Request("https://slopcheck.test/internal/jobs/claim", { method: "POST", headers: authHeaders, body: JSON.stringify({ workerId: "nexus-1" }) }), failEnv)).json();

  const failRes = await failApp(
    new Request(`https://slopcheck.test/internal/jobs/${c2.job.id}/fail`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ workerId: "nexus-1", code: "repo_missing", message: "Repository is private.", retryable: false }),
    }),
    failEnv
  );
  assert.equal(failRes.status, 200);
  assert.ok(failCalls.some((c) => c.url === "https://api.stripe.com/v1/refunds"));
  assert.ok(failCalls.some((c) => c.url === "https://api.resend.com/emails"));
  const failedOrder = JSON.parse(await (await failEnv.REPORT_BUCKET.get("orders/cs_test_fail_1.json")).text());
  assert.equal(failedOrder.status, "refunded");

  // 6. Email delivery failure returns retryable 502 without marking delivered
  const mailEnv = makeListableEnv();
  const { fetch: mailFailFetch } = makeFetch({ resendStatus: 500 });
  const mailApp = createApp({ fetchImpl: mailFailFetch, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });
  const ev3 = checkoutEvent({ eventId: "evt_mail_1", sessionId: "cs_test_mail_1" });
  const p3 = JSON.stringify(ev3);
  await mailApp(webhookRequest(p3, await stripeHeader(p3, mailEnv.STRIPE_WEBHOOK_SECRET, nowSeconds)), mailEnv);
  const c3 = await (await mailApp(new Request("https://slopcheck.test/internal/jobs/claim", { method: "POST", headers: authHeaders, body: JSON.stringify({ workerId: "nexus-1" }) }), mailEnv)).json();
  const mailRes = await mailApp(
    new Request(`https://slopcheck.test/internal/jobs/${c3.job.id}/complete`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        workerId: "nexus-1",
        tree: { treeFiles: 3, analysedFiles: 3, paths: tree.paths },
        assessment: { version: "3.0.0", commitSha: "abc1234", profile, scannerRuns, triaged },
      }),
    }),
    mailEnv
  );
  assert.equal(mailRes.status, 502);
  const mailOrder = JSON.parse(await (await mailEnv.REPORT_BUCKET.get("orders/cs_test_mail_1.json")).text());
  assert.equal(mailOrder.status, "delivery_failed");
});

test("claimNextJob respects supportedProfiles worker capability filtering", async () => {
  const env = makeListableEnv();
  const store = createOrderStore({ bucket: env.REPORT_BUCKET });
  const now = () => new Date("2026-12-05T03:00:00.000Z");

  await enqueueJob({
    store,
    order: { id: "ord_std", repository: "https://github.com/org/repo", assessmentProfile: "standard-79" },
    now,
  });

  const mismatch = await claimNextJob({
    store,
    workerId: "limited-worker",
    supportedProfiles: ["free-browser"],
    now,
  });
  assert.equal(mismatch, null);

  const matched = await claimNextJob({
    store,
    workerId: "full-worker",
    supportedProfiles: ["standard-79", "deep-security"],
    now,
  });
  assert.equal(matched.id, "ord_std");
});

test("the first persisted revision survives a crash and wins competing pin requests", async () => {
  const { pinJobRevision } = await import("../src/jobs/queue.js");
  const env = makeListableEnv();
  const store = createOrderStore(env);
  let ms = Date.parse("2026-12-05T03:00:00Z");
  const now = () => new Date(ms);
  await enqueueJob({ store, order: { id: "pinned", repository: "owner/repo" }, now });
  const claim = await claimNextJob({ store, workerId: "first", now, leaseSeconds: 1 });
  const input = { store, jobId: claim.id, workerId: "first", now };
  const pins = await Promise.all([
    pinJobRevision({ ...input, revision: "a".repeat(40) }),
    pinJobRevision({ ...input, revision: "b".repeat(40) }),
  ]);
  assert.ok(pins.every((result) => result.ok));
  assert.equal(pins[0].revision, pins[1].revision);
  ms += 2000;
  const recovered = await claimNextJob({ store, workerId: "second", now });
  assert.equal(recovered.revision, pins[0].revision);
  assert.equal((await pinJobRevision({ ...input, revision: "c".repeat(40) })).ok, false);
});

test("async checkout ignores unrelated, unpaid and wrong-mode payments", async () => {
  const env = makeListableEnv();
  const now = () => new Date("2026-12-05T03:00:00Z");
  const app = createApp({ now, fetchImpl: makeFetch().fetch });
  for (const update of [
    { payment_link: "plink_other" },
    { payment_status: "unpaid" },
    { amount_total: 790 },
    { currency: "usd" },
  ]) {
    const event = checkoutEvent();
    Object.assign(event.data.object, update);
    const payload = JSON.stringify(event);
    const result = await app(webhookRequest(payload, await stripeHeader(payload, env.STRIPE_WEBHOOK_SECRET, now().getTime() / 1000)), env);
    assert.equal((await result.json()).ignored, true);
  }
  assert.equal(await createOrderStore(env).getOrder("cs_test_1"), null);
});

test("competing workers claim a single lease", async () => {
  const store = createOrderStore(makeListableEnv());
  await enqueueJob({ store, order: { id: "race", repository: "owner/repo" } });
  const result = await Promise.all(["one", "two"].map((workerId) => claimNextJob({ store, workerId })));
  assert.equal(result.filter(Boolean).length, 1);
});

test("GET /internal/ops/status enforces bearer auth and returns redacted order summary", async () => {
  const env = makeListableEnv();
  const NOW = new Date("2026-12-05T03:00:00.000Z");
  const nowSeconds = Math.floor(NOW.getTime() / 1000);
  const app = createApp({ fetchImpl: makeFetch().fetch, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });

  const payload = JSON.stringify(checkoutEvent());
  const header = await stripeHeader(payload, env.STRIPE_WEBHOOK_SECRET, nowSeconds);
  await app(webhookRequest(payload, header), env);

  const denied = await app(new Request("https://slopcheck.test/internal/ops/status"), env);
  assert.equal(denied.status, 401);

  const res = await app(
    new Request("https://slopcheck.test/internal/ops/status", {
      headers: { authorization: `Bearer ${env.RUNNER_AUTH_TOKEN}` },
    }),
    env
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.totalOrders, 1);
  assert.equal(body.countsByStatus.queued, 1);
  assert.equal(body.recentOrders[0].id, "cs_test_1");
  assert.equal("email" in body.recentOrders[0], false, "ops status must never expose customer emails");
});
