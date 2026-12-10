import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcilePaidSessions } from "../src/stripe/reconcile.js";
import { createOrderStore } from "../src/orders/store.js";
import { MemoryBucket, makeEnv } from "./helpers.js";

const LINK = "plink_1UjBewFT12KWgNTDGCfmmIBQ";
const paid = { id: "cs_live_paid1", payment_intent: "pi_test_fixture", status: "complete", mode: "payment", payment_status: "paid", livemode: true, payment_link: LINK, amount_total: 7900, currency: "aud" };

test("scheduled Stripe reconciliation imports only completed paid sessions and saves its pagination cursor", async () => {
  const env = makeEnv({ STRIPE_SECRET_KEY: "rk_live_read_test" });
  const store = createOrderStore(env);
  const imported = [];
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), authorization: options.headers.Authorization });
    return new Response(JSON.stringify({
      data: [paid, { ...paid, id: "cs_live_unpaid", payment_status: "unpaid" }],
      has_more: true,
    }));
  };

  const result = await reconcilePaidSessions({ env, store, fetchImpl, processSession: async (session) => { imported.push(session.id); return { ok: true, order: { id: session.id, status: "queued" } }; }, maxPages: 1 });

  assert.equal(result.ok, true);
  assert.deepEqual(imported, [paid.id]);
  assert.match(requests[0].url, /payment_link=plink_1UjBewFT12KWgNTDGCfmmIBQ/);
  assert.equal(requests[0].authorization, "Bearer rk_live_read_test");
  const cursor = JSON.parse(await (await env.REPORT_BUCKET.get("stripe/reconciliation.json")).text());
  assert.equal(cursor.startingAfter, "cs_live_unpaid");
});

test("reconciliation leaves cursor unchanged when the Stripe API key is missing", async () => {
  const env = makeEnv({ STRIPE_SECRET_KEY: undefined });
  const store = createOrderStore(env);
  const result = await reconcilePaidSessions({ env, store, fetchImpl: async () => { throw new Error("must not call Stripe"); }, processSession: async () => {} });
  assert.deepEqual(result, { ok: false, reason: "missing_stripe_api_key" });
});

test("reconciliation does not advance its cursor on Stripe API errors", async () => {
  const bucket = new MemoryBucket();
  const env = makeEnv({ STRIPE_SECRET_KEY: "rk_live_read_test", REPORT_BUCKET: bucket });
  const store = createOrderStore(env);
  await store.putStoredJson("stripe/reconciliation.json", { startingAfter: "cs_live_previous" });
  const result = await reconcilePaidSessions({ env, store, fetchImpl: async () => new Response("forbidden", { status: 403 }), processSession: async () => {} });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "stripe_api_error");
  assert.equal((await store.getStoredJson("stripe/reconciliation.json")).startingAfter, "cs_live_previous");
});

test("reconciliation does not advance the cursor when a paid session cannot be processed", async () => {
  const bucket = new MemoryBucket();
  const env = makeEnv({ STRIPE_SECRET_KEY: "rk_live_read_test", REPORT_BUCKET: bucket });
  const store = createOrderStore(env);
  await store.putStoredJson("stripe/reconciliation.json", { startingAfter: "cs_live_previous" });

  const result = await reconcilePaidSessions({
    env,
    store,
    fetchImpl: async () => new Response(JSON.stringify({ data: [paid], has_more: false })),
    processSession: async () => ({ ok: false, reason: "storage_unavailable" }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "session_processing_failed");
  assert.equal((await store.getStoredJson("stripe/reconciliation.json")).startingAfter, "cs_live_previous");
});

test("reconciliation checks newest sessions before continuing a historical pagination cursor", async () => {
  const env = makeEnv({ STRIPE_SECRET_KEY: "rk_live_read_test" });
  const store = createOrderStore(env);
  await store.putStoredJson("stripe/reconciliation.json", { startingAfter: "cs_live_old_cursor" });
  const recent = { ...paid, id: "cs_live_recent" };
  const older = { ...paid, id: "cs_live_older" };
  const requests = [];
  const imported = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(String(url));
    requests.push(parsed.searchParams.get("starting_after"));
    const data = parsed.searchParams.has("starting_after") ? [older] : [recent];
    return new Response(JSON.stringify({ data, has_more: true }));
  };

  const result = await reconcilePaidSessions({
    env,
    store,
    fetchImpl,
    processSession: async (session) => { imported.push(session.id); return { ok: true, order: { id: session.id, status: "queued" } }; },
    maxPages: 1,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(requests, [null, "cs_live_old_cursor"]);
  assert.deepEqual(imported, [recent.id, older.id]);
  assert.equal((await store.getStoredJson("stripe/reconciliation.json")).startingAfter, older.id);
});
