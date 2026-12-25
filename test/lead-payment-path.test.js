import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

import { createApp, createScheduledHandler } from "../src/worker.js";
import { claimNextJob } from "../src/jobs/queue.js";
import { createOrderStore } from "../src/orders/store.js";
import { checkoutEvent, makeEnv, makeFetch, stripeHeader, webhookRequest } from "./helpers.js";

const NOW = new Date("2026-12-25T07:00:00.000Z");
const SECRET = "whsec_test_secret";
const nowSeconds = Math.floor(NOW.getTime() / 1000);
const CANONICAL_LINK = "plink_1UjBewFT12KWgNTDGCfmmIBQ";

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

function leadRequest(body) {
  return new Request("https://slopcheck.test/api/lead", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.77" },
    body: JSON.stringify(body),
  });
}

function leadEnv(overrides = {}) {
  return makeEnv({
    LEADS: memoryKv(),
    UMAMI_URL: "https://analytics.axionventures.com.au",
    UMAMI_WEBSITE_ID: "test-website",
    RUNNER_AUTH_TOKEN: "runner-secret",
    ...overrides,
  });
}

async function captureServerEvents(fn) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return new Response("ok", { status: 200 });
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function leadPayload(overrides = {}) {
  return {
    email: "ax177-observation@slopcheck-probe.net",
    repo: "Axion-AU/slopcheck-probe",
    note: "AX-177 probe record; not a buyer",
    submission_id: "ax177-synthetic-submission-0001",
    ...overrides,
  };
}

test("duplicate invoice lead delivery returns the original lead once", async () => {
  const env = leadEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const handler = app(fetchImpl);

  await captureServerEvents(async (events) => {
    const first = await handler(leadRequest(leadPayload()), env);
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.stored, true);
    assert.equal(firstBody.durable_stored, true);
    assert.equal(firstBody.email_sent, false);
    assert.equal(firstBody.duplicate, undefined);

    const duplicate = await handler(leadRequest(leadPayload()), env);
    assert.equal(duplicate.status, 200);
    const duplicateBody = await duplicate.json();
    assert.equal(duplicateBody.ok, true);
    assert.equal(duplicateBody.durable_stored, true);
    assert.equal(duplicateBody.lead_id, firstBody.lead_id);
    assert.equal(duplicateBody.duplicate, true);

    const changed = await handler(leadRequest(leadPayload({ email: "other@slopcheck-probe.net" })), env);
    assert.equal(changed.status, 200);
    assert.equal((await changed.json()).lead_id, firstBody.lead_id);

    const durableKeys = [...env.REPORT_BUCKET.objects.keys()].filter((key) => key.startsWith("leads/"));
    assert.deepEqual(durableKeys, [`leads/${firstBody.lead_id}.json`]);
    const stored = JSON.parse(
      new TextDecoder().decode(env.REPORT_BUCKET.objects.get(`leads/${firstBody.lead_id}.json`).bytes)
    );
    assert.equal(stored.email, "ax177-observation@slopcheck-probe.net");
    assert.equal(stored.repo, "Axion-AU/slopcheck-probe");

    const kvLeadKeys = [...env.LEADS.map.keys()].filter(
      (key) => key.startsWith("lead:") && !key.endsWith(":ttl")
    );
    assert.deepEqual(kvLeadKeys, [`lead:${firstBody.lead_id}`]);

    const notices = calls.filter((call) => call.url.includes("api.resend.com"));
    assert.equal(notices.length, 1);
    assert.equal(notices[0].json.to[0], "hello@axionventures.com.au");
    assert.equal(notices[0].headers["Idempotency-Key"], `lead-notification/${firstBody.lead_id}`);

    assert.equal(events.filter((call) => call.url.endsWith("/api/send")).length, 1);
  });
});

test("invoice lead storage failure is explicit and a retry persists exactly one lead", async () => {
  const env = leadEnv();
  const { fetch: fetchImpl, calls } = makeFetch();
  const handler = app(fetchImpl);
  const put = env.REPORT_BUCKET.put.bind(env.REPORT_BUCKET);
  let outage = true;
  env.REPORT_BUCKET.put = async (key, ...args) => {
    if (outage && key.startsWith("leads/")) throw new Error("simulated R2 outage");
    return put(key, ...args);
  };

  await captureServerEvents(async (events) => {
    const failed = await handler(leadRequest(leadPayload()), env);
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), { ok: false, error: "storage_unavailable" });
    assert.equal([...env.REPORT_BUCKET.objects.keys()].filter((key) => key.startsWith("leads/")).length, 0);
    assert.equal(env.LEADS.map.size, 0, "a failed write leaves no misleading cache or rate-limit entry");
    assert.equal(calls.filter((call) => call.url.includes("api.resend.com")).length, 0);
    assert.equal(events.length, 0);

    outage = false;
    const retried = await handler(leadRequest(leadPayload()), env);
    assert.equal(retried.status, 200);
    const retriedBody = await retried.json();
    assert.equal(retriedBody.stored, true);
    assert.equal(retriedBody.durable_stored, true);
    assert.equal([...env.REPORT_BUCKET.objects.keys()].filter((key) => key.startsWith("leads/")).length, 1);
    assert.equal(calls.filter((call) => call.url.includes("api.resend.com")).length, 1);
    assert.equal(events.length, 1);

    const duplicate = await handler(leadRequest(leadPayload()), env);
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);
    assert.equal(calls.filter((call) => call.url.includes("api.resend.com")).length, 1);
    assert.equal(events.length, 1);
  });

  const noDurable = leadEnv({ REPORT_BUCKET: undefined });
  const noDurableResult = await app(makeFetch().fetch)(leadRequest(leadPayload()), noDurable);
  assert.equal(noDurableResult.status, 503);
  assert.deepEqual(await noDurableResult.json(), { ok: false, error: "storage_unavailable" });
});

test("invalid invoice lead submission ids are rejected before storage", async () => {
  const env = leadEnv();
  const { fetch: fetchImpl } = makeFetch();
  const response = await app(fetchImpl)(leadRequest(leadPayload({ submission_id: "short" })), env);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { ok: false, error: "invalid_submission_id" });
  assert.equal([...env.REPORT_BUCKET.objects.keys()].length, 0);
});

test("expired, unpaid and failed checkout events never create an order or cash", async () => {
  const env = leadEnv({
    ANALYSIS_MODE: "async",
    CHECKOUT_LIVEMODE: "false",
    SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
  });
  const { fetch: fetchImpl, calls } = makeFetch();
  const handler = app(fetchImpl);

  await captureServerEvents(async (events) => {
    const expired = checkoutEvent({
      eventId: "evt_ax177_expired",
      sessionId: "cs_test_ax177_expired",
      type: "checkout.session.expired",
    });
    const unpaid = checkoutEvent({ eventId: "evt_ax177_unpaid", sessionId: "cs_test_ax177_unpaid" });
    unpaid.data.object.payment_status = "unpaid";
    const failed = checkoutEvent({
      eventId: "evt_ax177_failed",
      sessionId: "cs_test_ax177_failed",
      type: "payment_intent.payment_failed",
    });
    const wrongLink = checkoutEvent({ eventId: "evt_ax177_link", sessionId: "cs_test_ax177_link" });
    wrongLink.data.object.payment_link = "plink_other";

    for (const event of [expired, unpaid, failed, wrongLink]) {
      const payload = JSON.stringify(event);
      const header = await stripeHeader(payload, SECRET, nowSeconds);
      const response = await handler(webhookRequest(payload, header), env);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).ignored, true, `${event.id} must be ignored`);
    }

    const keys = [...env.REPORT_BUCKET.objects.keys()];
    assert.equal(keys.filter((key) => key.startsWith("orders/")).length, 0);
    assert.equal(keys.filter((key) => key.startsWith("jobs/")).length, 0);
    assert.equal(keys.filter((key) => key.startsWith("purchase-events/")).length, 0);
    assert.equal(calls.filter((call) => call.url.includes("api.resend.com")).length, 0);
    assert.equal(events.filter((call) => String(call.options.body).includes("purchase_completed")).length, 0);
  });
});

test("a successful test-mode checkout is processed once and never counted as revenue", async () => {
  const env = leadEnv({
    ANALYSIS_MODE: "async",
    CHECKOUT_LIVEMODE: "false",
    SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
  });
  const { fetch: fetchImpl, calls } = makeFetch();
  const handler = app(fetchImpl);

  await captureServerEvents(async (events) => {
    const event = checkoutEvent({
      eventId: "evt_ax177_test_paid",
      sessionId: "cs_test_ax177_paid",
      email: "ax177-observation@slopcheck-probe.net",
    });
    const payload = JSON.stringify(event);
    const header = await stripeHeader(payload, SECRET, nowSeconds);

    const first = await handler(webhookRequest(payload, header), env);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { received: true, id: "evt_ax177_test_paid", processed: "queued" });

    const duplicate = await handler(webhookRequest(payload, header), env);
    assert.equal(duplicate.status, 200);
    assert.deepEqual(await duplicate.json(), { received: true, duplicate: true, id: "evt_ax177_test_paid" });

    const keys = [...env.REPORT_BUCKET.objects.keys()];
    assert.deepEqual(keys.filter((key) => key.startsWith("orders/")), ["orders/cs_test_ax177_paid.json"]);
    assert.deepEqual(keys.filter((key) => key.startsWith("jobs/")), ["jobs/cs_test_ax177_paid.json"]);
    assert.equal(keys.filter((key) => key.startsWith("purchase-events/")).length, 0);
    assert.equal(calls.filter((call) => call.url.includes("api.resend.com")).length, 1, "one confirmation only");
    assert.equal(events.filter((call) => String(call.options.body).includes("purchase_completed")).length, 0);

    const order = JSON.parse(
      new TextDecoder().decode(env.REPORT_BUCKET.objects.get("orders/cs_test_ax177_paid.json").bytes)
    );
    assert.equal(order.status, "queued");
    assert.equal(order.amount, 7900);
  });

  // Production hooks reject test-mode events outright.
  const liveEnv = leadEnv({
    ANALYSIS_MODE: "async",
    CHECKOUT_LIVEMODE: "true",
    SLOPCHECK_PAYMENT_LINK_ID: CANONICAL_LINK,
  });
  const liveFetch = makeFetch();
  const testModeEvent = checkoutEvent({ eventId: "evt_ax177_test_on_live", sessionId: "cs_test_on_live" });
  const testModePayload = JSON.stringify(testModeEvent);
  const response = await app(liveFetch.fetch)(
    webhookRequest(testModePayload, await stripeHeader(testModePayload, SECRET, nowSeconds)),
    liveEnv
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ignored, true);
  assert.equal(liveFetch.calls.filter((call) => call.url.includes("api.resend.com")).length, 0);
});

test("hooks cron reconciles only live paid sessions once on the wrangler.hooks.jsonc schedule", async () => {
  const hooksConfig = JSON.parse(await readFile("wrangler.hooks.jsonc", "utf8"));
  const hooksCron = hooksConfig.triggers.crons[0];
  assert.equal(hooksCron, "*/5 * * * *");
  const env = leadEnv({
    ANALYSIS_MODE: "async",
    CHECKOUT_LIVEMODE: "true",
    STRIPE_SECRET_KEY: "rk_live_read_test",
    SLOPCHECK_PAYMENT_LINK_ID: CANONICAL_LINK,
  });
  const base = makeFetch();
  const baseSession = {
    status: "complete",
    mode: "payment",
    payment_status: "paid",
    payment_link: CANONICAL_LINK,
    amount_total: 7900,
    currency: "aud",
    payment_intent: "pi_ax177_recon",
    customer_details: { email: "ax177-observation@slopcheck-probe.net" },
    custom_fields: [{ key: "repo", type: "text", text: { value: "https://github.com/Axion-AU/slopcheck-probe" } }],
  };
  const testSession = { ...baseSession, id: "cs_test_ax177_recon", livemode: false };
  const liveSession = { ...baseSession, id: "cs_live_ax177_recon", livemode: true };
  const stripeRequests = [];
  const fetchImpl = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://api.stripe.com/v1/checkout/sessions")) {
      stripeRequests.push(href);
      return new Response(JSON.stringify({ data: [testSession, liveSession], has_more: false }), { status: 200 });
    }
    return base.fetch(url, options);
  };
  const cron = createScheduledHandler({
    fetchImpl,
    now: () => NOW,
    logger: { info() {}, warn() {}, error() {} },
  });

  await captureServerEvents(async (events) => {
    const first = await cron({ cron: hooksCron, scheduledTime: NOW.getTime() }, env);
    assert.equal(stripeRequests.length, 1, "the configured hooks cron must run reconciliation");
    assert.equal(first.reconciliation.ok, true);
    assert.equal(first.reconciliation.pages, 1);
    assert.equal(first.reconciliation.examined, 2);
    assert.equal(first.reconciliation.imported, 1);

    const keys = [...env.REPORT_BUCKET.objects.keys()];
    assert.deepEqual(keys.filter((key) => key.startsWith("orders/")), ["orders/cs_live_ax177_recon.json"]);
    assert.deepEqual(keys.filter((key) => key.startsWith("jobs/")), ["jobs/cs_live_ax177_recon.json"]);
    assert.deepEqual(keys.filter((key) => key.startsWith("purchase-events/")), [
      "purchase-events/cs_live_ax177_recon.json",
    ]);
    assert.equal(base.calls.filter((call) => call.url.includes("api.resend.com")).length, 1);
    assert.equal(events.filter((call) => String(call.options.body).includes("purchase_completed")).length, 1);

    const second = await cron({ cron: hooksCron, scheduledTime: NOW.getTime() }, env);
    assert.equal(second.reconciliation.ok, true);
    assert.equal(second.reconciliation.imported, 1);
    assert.deepEqual(
      [...env.REPORT_BUCKET.objects.keys()].filter((key) => key.startsWith("orders/")),
      ["orders/cs_live_ax177_recon.json"]
    );
    assert.equal(base.calls.filter((call) => call.url.includes("api.resend.com")).length, 1);
    assert.equal(events.filter((call) => String(call.options.body).includes("purchase_completed")).length, 1);

    const store = createOrderStore(env);
    const job = await claimNextJob({ store, workerId: "probe", now: () => NOW });
    assert.equal(job.id, "cs_live_ax177_recon");
    assert.equal(await claimNextJob({ store, workerId: "probe", now: () => NOW }), null, "only one job was queued");
  });
});

function runLeadFormScript(responses) {
  const listeners = {};
  const submitted = [];
  const submit = { disabled: false };
  const status = { textContent: "" };
  const form = {
    hidden: false,
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    querySelector(selector) {
      return selector === 'button[type="submit"]' ? submit : null;
    },
  };
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (id === "leadForm") return form;
      if (id === "leadStatus") return status;
      return null;
    },
    querySelector() {
      return null;
    },
  };
  class FakeFormData {
    constructor() {}
    [Symbol.iterator]() {
      return Object.entries({ repo: "Axion-AU/slopcheck-probe", email: "ax177-observation@slopcheck-probe.net", note: "" })[
        Symbol.iterator
      ]();
    }
  }
  const fetchStub = async (url, options = {}) => {
    submitted.push({ url: String(url), options, body: JSON.parse(options.body) });
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      async json() {
        return next.body;
      },
    };
  };
  const windowObj = { slopcheckFunnel: { utm: () => ({}) }, fetch: fetchStub };
  const sandbox = {
    window: windowObj,
    document,
    fetch: fetchStub,
    FormData: FakeFormData,
    setTimeout() {
      return 0;
    },
    performance: { now: () => 0 },
  };
  return readFile("public/instrument-scan.js", "utf8").then((script) => {
    vm.runInNewContext(script, sandbox, { filename: "public/instrument-scan.js" });
    return {
      form,
      status,
      submit,
      submitted,
      async submitForm() {
        return listeners.submit({ preventDefault() {} });
      },
    };
  });
}

test("the public invoice form acknowledges success only after durable storage and reuses its retry id", async () => {
  const success = await runLeadFormScript([
    { status: 200, body: { ok: true, lead_id: "sub_1", stored: true, durable_stored: true, email_sent: false } },
  ]);
  await success.submitForm();
  assert.equal(success.status.textContent, "Request received. We will reply with the invoice and delivery details.");
  assert.equal(success.form.hidden, true);
  assert.equal(success.submit.disabled, false);
  assert.equal(success.submitted.length, 1);
  assert.match(success.submitted[0].body.submission_id, /^[A-Za-z0-9_-]{16,100}$/);

  const retry = await runLeadFormScript([
    { status: 503, body: { ok: false, error: "storage_unavailable" } },
    { status: 200, body: { ok: true, lead_id: "sub_2", stored: true, durable_stored: true, email_sent: false } },
  ]);
  await retry.submitForm();
  assert.equal(retry.status.textContent, "We could not confirm receipt. You can use the email link below.");
  assert.equal(retry.form.hidden, false);
  await retry.submitForm();
  assert.equal(retry.status.textContent, "Request received. We will reply with the invoice and delivery details.");
  assert.equal(retry.form.hidden, true);
  assert.equal(retry.submitted.length, 2);
  assert.equal(retry.submitted[0].body.submission_id, retry.submitted[1].body.submission_id);

  const invalid = await runLeadFormScript([{ status: 400, body: { ok: false, error: "invalid_repo" } }]);
  await invalid.submitForm();
  assert.equal(invalid.status.textContent, "Enter a public GitHub repository URL or owner/repo.");
  assert.equal(invalid.form.hidden, false);
});
