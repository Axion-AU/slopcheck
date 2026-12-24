import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

import { createApp } from "../src/worker.js";
import { signDownload, buildDownloadUrl } from "../src/report/link.js";
import {
  checkoutEvent,
  makeEnv,
  makeFetch,
  stripeHeader,
  webhookRequest,
} from "./helpers.js";

const SECRET = "whsec_test_secret";
const NOW = new Date("2026-12-05T01:00:00.000Z");
const nowSeconds = Math.floor(NOW.getTime() / 1000);

function app(fetchImpl) {
  return createApp({ fetchImpl, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });
}

async function orderRecord(env, id = "cs_test_1") {
  const object = await env.REPORT_BUCKET.get(`orders/${id}.json`);
  return object ? JSON.parse(await object.text()) : null;
}

test("a mocked checkout.session.completed produces a real PDF written to disk", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const payload = JSON.stringify(checkoutEvent());
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const response = await app(fetchImpl)(webhookRequest(payload, header), env);

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.received, true);

  const order = await orderRecord(env);
  assert.ok(order, "order record was written");
  assert.equal(order.status, "delivered");
  assert.equal(order.repository, "https://github.com/example/messy-repo");
  assert.equal(order.email, "buyer@example.com");

  const pdfObject = await env.REPORT_BUCKET.get("reports/cs_test_1.pdf");
  assert.ok(pdfObject, "PDF was stored under the order id");
  const pdf = new Uint8Array(await pdfObject.arrayBuffer());
  assert.ok(pdf.length > 10_000, `PDF is a real document, got ${pdf.length} bytes`);
  const head = new TextDecoder("latin1").decode(pdf.subarray(0, 8));
  assert.equal(head, "%PDF-1.4");

  // The acceptance criterion asks for the PDF on disk, not just in the mock
  // bucket: write what the Worker produced and prove it exists.
  await mkdir(".tmp", { recursive: true });
  await writeFile(".tmp/test-report.pdf", pdf);

  const emailCall = calls.find((call) => call.url.startsWith("https://api.resend.com/emails"));
  assert.ok(emailCall, "Resend was called");
  assert.deepEqual(emailCall.json.to, ["buyer@example.com"]);
  assert.match(emailCall.json.subject, /messy-repo/);
  assert.equal(emailCall.json.attachments.length, 2);
  assert.match(emailCall.json.attachments[0].filename, /\.pdf$/);
  assert.match(emailCall.json.attachments[1].filename, /-backlog\.md$/);
  const attachment = Buffer.from(emailCall.json.attachments[0].content, "base64");
  assert.equal(attachment.subarray(0, 8).toString("latin1"), "%PDF-1.4");
  const backlogAttachment = Buffer.from(emailCall.json.attachments[1].content, "base64").toString("utf8");
  assert.match(backlogAttachment, /# Slopcheck Remediation Backlog/);

  // The report link in the email must work: same signature, same expiry.
  const link = emailCall.json.text.match(/https:\/\/slopcheck\.test\/report\/[^\s]+/)[0];
  const download = await app(fetchImpl)(new Request(link), env);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "application/pdf");
  const downloaded = new Uint8Array(await download.arrayBuffer());
  assert.equal(new TextDecoder("latin1").decode(downloaded.subarray(0, 8)), "%PDF-1.4");

  const mdLink = emailCall.json.text.match(/https:\/\/slopcheck\.test\/report\/[^\s]+format=md/)[0];
  const mdDownload = await app(fetchImpl)(new Request(mdLink), env);
  assert.equal(mdDownload.status, 200);
  assert.match(mdDownload.headers.get("content-type"), /text\/markdown/);
  assert.match(await mdDownload.text(), /SLOP-01/);
});

test("the webhook rejects a bad signature and does no work", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const payload = JSON.stringify(checkoutEvent());
  const header = await stripeHeader(payload, "whsec_wrong_secret", nowSeconds);

  const response = await app(fetchImpl)(webhookRequest(payload, header), env);

  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.code, "signature_mismatch");

  assert.equal(calls.length, 0, "no repository or email work was attempted");
  assert.equal(await orderRecord(env), null, "no order was created");
  assert.equal(env.REPORT_BUCKET.objects.size, 0, "nothing was written");
});

test("a request with no signature header is rejected", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl } = makeFetch();
  const payload = JSON.stringify(checkoutEvent());
  const response = await app(fetchImpl)(webhookRequest(payload, null), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "missing_header");
});

test("a replayed event id is acknowledged but not processed twice", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const payload = JSON.stringify(checkoutEvent());
  const header = await stripeHeader(payload, SECRET, nowSeconds);
  const handler = app(fetchImpl);

  const first = await handler(webhookRequest(payload, header), env);
  assert.equal(first.status, 200);

  const second = await handler(webhookRequest(payload, header), env);
  assert.equal(second.status, 200);
  const body = await second.json();
  assert.equal(body.duplicate, true);

  const emails = calls.filter((call) => call.url.startsWith("https://api.resend.com/emails"));
  assert.equal(emails.length, 1, "the buyer was emailed once");
});

test("other event types are acknowledged and ignored", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const payload = JSON.stringify(checkoutEvent({ type: "payment_intent.created" }));
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const response = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ignored, true);
  assert.equal(calls.length, 0);
});

test("an unreadable repository emails the buyer, refunds, and stores no report", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl, calls } = makeFetch({ repoStatus: 404 });
  const payload = JSON.stringify(checkoutEvent({ sessionId: "cs_test_fail" }));
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const response = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(response.status, 200, "Stripe must still get a 2xx");

  const order = await orderRecord(env, "cs_test_fail");
  assert.equal(order.status, "refunded");
  assert.equal(order.failureCode, "not_found");
  assert.match(order.failureReason, /404|private|renamed/i);
  assert.equal(order.refundId, "re_test_1");
  assert.equal(order.failureEmailSent, true);

  const refund = calls.find((call) => call.url.startsWith("https://api.stripe.com/v1/refunds"));
  assert.ok(refund, "a refund was attempted");
  assert.match(String(refund.body), /payment_intent=pi_test_1/);

  const email = calls.find((call) => call.url.startsWith("https://api.resend.com/emails"));
  assert.match(email.json.subject, /could not (?:complete|build)/i);
  assert.match(email.json.text, /refunded in full/i);

  assert.equal(
    env.REPORT_BUCKET.objects.has("reports/cs_test_fail.pdf"),
    false,
    "no report is stored for a failed order"
  );
});

test("without a Stripe key the order is marked refundable, not silently failed", async () => {
  const env = makeEnv({ STRIPE_SECRET_KEY: undefined });
  const { fetch: fetchImpl, calls } = makeFetch({ repoStatus: 404 });
  const payload = JSON.stringify(checkoutEvent({ sessionId: "cs_test_nokey" }));
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  await app(fetchImpl)(webhookRequest(payload, header), env);

  const order = await orderRecord(env, "cs_test_nokey");
  assert.equal(order.status, "refund_pending");
  assert.equal(order.refundError, "no_key");
  assert.ok(!calls.some((call) => call.url.startsWith("https://api.stripe.com/")));
  const email = calls.find((call) => call.url.startsWith("https://api.resend.com/emails"));
  assert.match(email.json.text, /refund|refunded/i);
});

test("a checkout without a repository is refunded with a clear reason", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl } = makeFetch();
  const payload = JSON.stringify(
    checkoutEvent({
      sessionId: "cs_test_norepo",
      repo: "",
    })
  );
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  await app(fetchImpl)(webhookRequest(payload, header), env);

  const order = await orderRecord(env, "cs_test_norepo");
  assert.equal(order.status, "refunded");
  assert.equal(order.failureCode, "bad_repository");
});

test("a tampered download link is refused, and an expired one says so", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl } = makeFetch();
  const handler = app(fetchImpl);

  const expires = nowSeconds + 3600;
  const good = await signDownload({ orderId: "cs_test_1", expiresAt: expires, secret: env.REPORT_SIGNING_KEY });
  const url = buildDownloadUrl({ baseUrl: "https://slopcheck.test", orderId: "cs_test_1", expiresAt: expires, signature: good });

  const goodResponse = await handler(new Request(url), env);
  assert.equal(goodResponse.status, 404, "signature is valid but no report is stored");

  const tampered = await handler(new Request(url.replace(/sig=[^&]+/, `sig=${good.slice(0, -2)}aa`)), env);
  assert.equal(tampered.status, 403);

  const past = nowSeconds - 10;
  const oldSig = await signDownload({ orderId: "cs_test_1", expiresAt: past, secret: env.REPORT_SIGNING_KEY });
  const oldUrl = buildDownloadUrl({ baseUrl: "https://slopcheck.test", orderId: "cs_test_1", expiresAt: past, signature: oldSig });
  const expired = await handler(new Request(oldUrl), env);
  assert.equal(expired.status, 410);
});

test("health reports which bindings exist, without leaking values", async () => {
  const env = makeEnv();
  const { fetch: fetchImpl } = makeFetch();
  const response = await app(fetchImpl)(new Request("https://slopcheck.test/health"), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.configured.stripeWebhookSecret, true);
  assert.equal(body.configured.resendApiKey, true);
  assert.equal(body.ok, true);
  assert.equal(body.durableReports, true);
  assert.equal(body.role, "hooks");
  assert.equal(JSON.stringify(body).includes("whsec_test_secret"), false);
});

test("health is not ok when report storage is not durable", async () => {
  const env = makeEnv({ REPORT_BUCKET: undefined, ORDERS: undefined });
  const { fetch: fetchImpl } = makeFetch();
  const response = await app(fetchImpl)(new Request("https://slopcheck.test/health"), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.durableReports, false);
  assert.equal(body.storeDurable, false);
  assert.equal(body.role, "hooks");
});

test("health identifies the public worker by its ASSETS binding", async () => {
  const env = makeEnv({ ASSETS: { fetch: async () => new Response("static") } });
  const { fetch: fetchImpl } = makeFetch();
  const response = await app(fetchImpl)(new Request("https://slopcheck.test/health"), env);
  const body = await response.json();
  assert.equal(body.role, "public");
  assert.equal(body.ok, true);
});

test("unknown routes fall through to static assets when bound", async () => {
  const env = makeEnv({
    ASSETS: { fetch: async () => new Response("static", { status: 200 }) },
  });
  const { fetch: fetchImpl } = makeFetch();
  const response = await app(fetchImpl)(new Request("https://slopcheck.test/about"), env);
  assert.equal(await response.text(), "static");
});

test("removed editorial and marketing routes return HTTP 410 Gone instead of SPA fallback", async () => {
  const env = makeEnv({
    ASSETS: { fetch: async () => new Response("spa shell", { status: 200 }) },
  });
  const { fetch: fetchImpl } = makeFetch();
  for (const path of ["/teardowns/", "/teardowns/zetto/", "/care/", "/check/", "/nextjs-code-review/", "/ai-code-review/"]) {
    const res = await app(fetchImpl)(new Request(`https://slopcheck.test${path}`), env);
    assert.equal(res.status, 410, `${path} should return 410 Gone`);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.match(await res.text(), /This page has been removed/);
  }
  const ok = await app(fetchImpl)(new Request("https://slopcheck.test/"), env);
  assert.equal(ok.status, 200);
});

test("async webhook accepts a 50% discounted A$39.50 checkout and refunds the exact paid amount on failure", async () => {
  const env = makeEnv({
    ANALYSIS_MODE: "async",
    CHECKOUT_LIVEMODE: "false",
    SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
    RUNNER_AUTH_TOKEN: "tok_discount_test",
  });
  env.REPORT_BUCKET.list = async () => ({ objects: [], truncated: false });
  const { fetch: fetchImpl, calls } = makeFetch();

  const ev = checkoutEvent({
    eventId: "evt_disc_1",
    sessionId: "cs_test_disc_1",
    repo: "https://github.com/example/bad repo",
  });
  ev.data.object.amount_subtotal = 7900;
  ev.data.object.amount_total = 3950;
  ev.data.object.total_details = { amount_discount: 3950 };
  const payload = JSON.stringify(ev);
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const res = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(res.status, 200);
  const order = await orderRecord(env, "cs_test_disc_1");
  assert.equal(order.status, "refunded");
  assert.equal(order.amount, 3950);
  assert.equal(order.amountSubtotal, 7900);
  assert.equal(order.amountDiscount, 3950);
  const refundCall = calls.find((c) => c.url === "https://api.stripe.com/v1/refunds");
  assert.ok(refundCall);
  assert.match(String(refundCall.body), /amount=3950/);
  // Validation fails before queueing, so no confirmation email promises a report.
  assert.equal(
    calls.filter((c) => c.url.startsWith("https://api.resend.com/emails") && /received your SlopCheck order/.test(c.json.subject)).length,
    0
  );
  assert.equal(order.confirmationEmailSent, false);
});

test("async checkout sends one confirmation email with the delivery window, and a webhook replay does not resend it", async () => {
  const env = makeEnv({ ANALYSIS_MODE: "async", CHECKOUT_LIVEMODE: "true", RUNNER_AUTH_TOKEN: "tok_confirm_test" });
  const { fetch: fetchImpl, calls } = makeFetch();
  const event = checkoutEvent({ sessionId: "cs_test_confirm" });
  event.livemode = true;
  event.data.object.payment_link = "plink_1UjBewFT12KWgNTDGCfmmIBQ";
  const payload = JSON.stringify(event);
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const res = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(res.status, 200);
  const order = await orderRecord(env, "cs_test_confirm");
  assert.equal(order.status, "queued");
  assert.equal(order.confirmationEmailSent, true);
  assert.ok(order.confirmationSentAt);

  const confirmations = () =>
    calls.filter(
      (c) => c.url.startsWith("https://api.resend.com/emails") && /We've received your SlopCheck order/.test(c.json.subject)
    );
  assert.equal(confirmations().length, 1);
  assert.deepEqual(confirmations()[0].json.to, ["buyer@example.com"]);
  assert.match(confirmations()[0].json.text, /within 30 to 90 minutes/);
  assert.equal(confirmations()[0].json.attachments, undefined);
  assert.equal(confirmations()[0].headers["Idempotency-Key"], "confirmation/cs_test_confirm");

  const replay = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(replay.status, 200);
  assert.equal(confirmations().length, 1, "webhook replay must not send a second confirmation");
});

test("a failed confirmation email never blocks a queued order", async () => {
  const env = makeEnv({ ANALYSIS_MODE: "async", CHECKOUT_LIVEMODE: "true", RUNNER_AUTH_TOKEN: "tok_confirm_fail" });
  const { fetch: fetchImpl, calls } = makeFetch({ resendStatus: 500 });
  const event = checkoutEvent({ sessionId: "cs_test_confirm_fail" });
  event.livemode = true;
  event.data.object.payment_link = "plink_1UjBewFT12KWgNTDGCfmmIBQ";
  const payload = JSON.stringify(event);
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const res = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(res.status, 200);
  const order = await orderRecord(env, "cs_test_confirm_fail");
  assert.equal(order.status, "queued");
  assert.equal(order.confirmationEmailSent, false);
  assert.match(order.confirmationEmailError, /Resend returned 500/);
  assert.ok(await env.REPORT_BUCKET.get("jobs/cs_test_confirm_fail.json"), "job still enqueued");
  assert.equal(calls.filter((c) => c.url.startsWith("https://api.resend.com/emails")).length, 1);
});

test("a stalled confirmation email is bounded and never blocks the queued order", async () => {
  const env = makeEnv({
    ANALYSIS_MODE: "async",
    CHECKOUT_LIVEMODE: "true",
    RUNNER_AUTH_TOKEN: "tok_confirm_timeout",
    CONFIRMATION_EMAIL_TIMEOUT_MS: "20",
  });
  const base = makeFetch();
  const fetchImpl = (url, options = {}) => {
    const href = typeof url === "string" ? url : url.url;
    if (href.startsWith("https://api.resend.com/emails")) {
      return new Promise((_, reject) => {
        if (!options.signal) return reject(new Error("confirmation send has no abort signal"));
        if (options.signal.aborted) return reject(new Error("The operation was aborted"));
        options.signal.addEventListener("abort", () => reject(new Error("The operation was aborted")));
      });
    }
    return base.fetch(url, options);
  };
  const event = checkoutEvent({ sessionId: "cs_test_confirm_timeout" });
  event.livemode = true;
  event.data.object.payment_link = "plink_1UjBewFT12KWgNTDGCfmmIBQ";
  const payload = JSON.stringify(event);
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const res = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(res.status, 200);
  const order = await orderRecord(env, "cs_test_confirm_timeout");
  assert.equal(order.status, "queued", "the queued job is unaffected by the email timeout");
  assert.equal(order.confirmationEmailSent, false);
  assert.match(order.confirmationEmailError, /abort/i);
  assert.ok(await env.REPORT_BUCKET.get("jobs/cs_test_confirm_timeout.json"), "job still enqueued");
});

test("confirmation save does not overwrite runner state written during the send", async () => {
  const env = makeEnv({ ANALYSIS_MODE: "async", CHECKOUT_LIVEMODE: "true", RUNNER_AUTH_TOKEN: "tok_confirm_race" });
  const base = makeFetch();
  // Simulate the runner completing the job while the confirmation email is in flight.
  const fetchImpl = async (url, options = {}) => {
    const href = typeof url === "string" ? url : url.url;
    if (href.startsWith("https://api.resend.com/emails")) {
      const stored = JSON.parse(await (await env.REPORT_BUCKET.get("orders/cs_test_confirm_race.json")).text());
      stored.status = "ready_for_delivery";
      stored.completedAt = "2026-12-05T01:05:00.000Z";
      stored.reportSummary = { findings: 3 };
      await env.REPORT_BUCKET.put("orders/cs_test_confirm_race.json", JSON.stringify(stored));
    }
    return base.fetch(url, options);
  };
  const event = checkoutEvent({ sessionId: "cs_test_confirm_race" });
  event.livemode = true;
  event.data.object.payment_link = "plink_1UjBewFT12KWgNTDGCfmmIBQ";
  const payload = JSON.stringify(event);
  const header = await stripeHeader(payload, SECRET, nowSeconds);

  const res = await app(fetchImpl)(webhookRequest(payload, header), env);
  assert.equal(res.status, 200);
  const order = await orderRecord(env, "cs_test_confirm_race");
  assert.equal(order.status, "ready_for_delivery", "runner completion must survive the confirmation save");
  assert.equal(order.completedAt, "2026-12-05T01:05:00.000Z");
  assert.deepEqual(order.reportSummary, { findings: 3 });
  assert.equal(order.confirmationEmailSent, true);
});

test("a signed live order survives a queue write failure and Stripe can retry it", async () => {
  const env = makeEnv({
    ANALYSIS_MODE: "async",
    CHECKOUT_LIVEMODE: "true",
    STRIPE_SECRET_KEY: undefined,
    RESEND_API_KEY: undefined,
    RUNNER_AUTH_TOKEN: undefined,
  });
  const event = checkoutEvent({ sessionId: "cs_live_release" });
  event.livemode = true;
  event.data.object.payment_link = "plink_1UjBewFT12KWgNTDGCfmmIBQ";
  const payload = JSON.stringify(event);
  const header = await stripeHeader(payload, SECRET, nowSeconds);
  const handle = app(async () => { throw new Error("Unexpected outbound request"); });

  const put = env.REPORT_BUCKET.put.bind(env.REPORT_BUCKET);
  env.REPORT_BUCKET.put = async (key, ...args) => {
    if (key.startsWith("jobs/")) throw new Error("Temporary R2 write failure");
    return put(key, ...args);
  };
  assert.equal((await handle(webhookRequest(payload, header), env)).status, 503);
  const order = await orderRecord(env, "cs_live_release");
  assert.equal(order.status, "queued");

  env.REPORT_BUCKET.put = put;
  const retry = await handle(webhookRequest(payload, header), env);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).processed, "queued");
  assert.ok(await env.REPORT_BUCKET.get("jobs/cs_live_release.json"));
  assert.equal((await orderRecord(env, "cs_live_release")).scheduledDeliveryAt, order.scheduledDeliveryAt);
});
