import { test } from "node:test";
import assert from "node:assert/strict";

import { createOrderStore } from "../src/orders/store.js";
import { MemoryBucket } from "./helpers.js";

test("MemoryBackend returns uniform bytes and contentType for reports, orders, and backlogs", async () => {
  const store = createOrderStore({});
  assert.equal(store.durable, false);

  assert.equal(await store.claimEvent("evt_1"), true);
  assert.equal(await store.claimEvent("evt_1"), false);

  await store.saveOrder({ id: "ord_1", status: "delivered", score: 42 });
  assert.deepEqual(await store.getOrder("ord_1"), { id: "ord_1", status: "delivered", score: 42 });

  const pdfBytes = new Uint8Array([37, 80, 68, 70]);
  await store.putReport("ord_1", pdfBytes);
  const report = await store.getReport("ord_1");
  assert.ok(report.bytes instanceof Uint8Array);
  assert.deepEqual([...report.bytes], [37, 80, 68, 70]);
  assert.equal(report.contentType, "application/pdf");

  await store.putBacklog("ord_1", "# Backlog\n");
  const backlog = await store.getBacklog("ord_1");
  assert.equal(new TextDecoder().decode(backlog.bytes), "# Backlog\n");
  assert.equal(backlog.contentType, "text/markdown; charset=utf-8");
});

test("updateOrder retries a conflicting write instead of overwriting concurrent fields", async () => {
  const store = createOrderStore({});
  await store.saveOrder({ id: "ord_cas", status: "queued", confirmationEmailSent: false });

  let firstAttempt = true;
  const updated = await store.updateOrder("ord_cas", async (current) => {
    if (firstAttempt) {
      firstAttempt = false;
      // The runner completes between this read and the conditional write.
      const runner = await store.getOrder("ord_cas");
      runner.status = "ready_for_delivery";
      runner.completedAt = "2026-12-18T00:00:00.000Z";
      await store.saveOrder(runner);
    }
    current.confirmationEmailSent = true;
    return current;
  });

  assert.equal(updated.status, "ready_for_delivery");
  assert.equal(updated.confirmationEmailSent, true);
  const stored = await store.getOrder("ord_cas");
  assert.equal(stored.status, "ready_for_delivery", "runner status survives the retry");
  assert.equal(stored.completedAt, "2026-12-18T00:00:00.000Z");
  assert.equal(stored.confirmationEmailSent, true, "confirmation survives the retry");
});

test("R2Backend decodes getOrder() JSON from stored bytes and reads report/backlog", async () => {
  const bucket = new MemoryBucket();
  const store = createOrderStore({ REPORT_BUCKET: bucket });
  assert.equal(store.durable, true);

  await store.saveOrder({ id: "ord_r2", status: "processing" });
  const loaded = await store.getOrder("ord_r2");
  assert.deepEqual(loaded, { id: "ord_r2", status: "processing" });

  await store.putReport("ord_r2", new Uint8Array([1, 2, 3]));
  const report = await store.getReport("ord_r2");
  assert.deepEqual([...report.bytes], [1, 2, 3]);
  assert.equal(report.contentType, "application/pdf");

  await store.putBacklog("ord_r2", "# R2 Backlog");
  const backlog = await store.getBacklog("ord_r2");
  assert.equal(new TextDecoder().decode(backlog.bytes), "# R2 Backlog");
});

test("KVBackend works with R2 report storage", async () => {
  const kvMap = new Map();
  const ORDERS = {
    async get(key) {
      return kvMap.has(key) ? kvMap.get(key) : null;
    },
    async put(key, value) {
      kvMap.set(key, value);
    },
  };
  const bucket = new MemoryBucket();
  const store = createOrderStore({ ORDERS, REPORT_BUCKET: bucket });
  assert.equal(store.durable, true);

  assert.equal(await store.claimEvent("evt_kv"), true);
  assert.equal(await store.claimEvent("evt_kv"), false);

  await store.saveOrder({ id: "ord_kv", status: "delivered" });
  assert.deepEqual(await store.getOrder("ord_kv"), { id: "ord_kv", status: "delivered" });
});
