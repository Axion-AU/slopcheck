import { test } from "node:test";
import assert from "node:assert/strict";

import { createApp } from "../src/worker.js";
import { makeEnv } from "./helpers.js";

function memoryKv() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

test("POST /api/feedback validates schema, redacts secrets, rate-limits, and supports deletion", async () => {
  const env = makeEnv({ LEADS: memoryKv() });
  const app = createApp({ now: () => new Date("2026-12-09T09:00:00Z") });

  // Reject raw source submission
  const badSource = await app(new Request("https://slopcheck.test/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.10" },
    body: JSON.stringify({ kind: "false_positive", ruleId: "unsafe-html", files: { "a.js": "code" } }),
  }), env);
  assert.equal(badSource.status, 400);

  const syntheticToken = "sk_" + "live_1234567890abcdefghijklmn";

  // Valid submission redacts any accidentally pasted secret token in note
  const okRes = await app(new Request("https://slopcheck.test/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.10" },
    body: JSON.stringify({
      kind: "false_positive",
      scope: "finding",
      tier: "free",
      ruleId: "secret-pattern",
      ruleVersion: "4.2.0",
      findingId: "sc_deadbeef",
      revision: "abc1234",
      evidenceRef: "src/config.js:12",
      note: `False positive on ${syntheticToken} test fixture`,
    }),
  }), env);
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.triageStatus, "pending_review");
  assert.ok(okBody.feedbackId);
  assert.ok(okBody.deleteToken);

  const storedRaw = env.LEADS.map.get(`feedback:${okBody.feedbackId}`);
  assert.ok(storedRaw);
  assert.equal(storedRaw.includes(syntheticToken), false, "secret redacted before persistence");

  // Delete with wrong token fails 403, right token deletes 200
  const wrongDel = await app(new Request(`https://slopcheck.test/api/feedback/${okBody.feedbackId}`, {
    method: "DELETE",
    headers: { authorization: "Bearer wrong-token" },
  }), env);
  assert.equal(wrongDel.status, 403);

  const okDel = await app(new Request(`https://slopcheck.test/api/feedback/${okBody.feedbackId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${okBody.deleteToken}` },
  }), env);
  assert.equal(okDel.status, 200);
  assert.equal(env.LEADS.map.has(`feedback:${okBody.feedbackId}`), false);

  // Rate limit after 30 submissions in a day
  for (let i = 0; i < 29; i++) {
    const r = await app(new Request("https://slopcheck.test/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.10" },
      body: JSON.stringify({ kind: "useful_fix", ruleId: "unsafe-html" }),
    }), env);
    assert.equal(r.status, 200);
  }
  const limited = await app(new Request("https://slopcheck.test/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.10" },
    body: JSON.stringify({ kind: "useful_fix", ruleId: "unsafe-html" }),
  }), env);
  assert.equal(limited.status, 429);
});

test("POST /api/corpus-optin enforces explicit consent, public GitHub only, deduplication, and withdrawal", async () => {
  const env = makeEnv({ LEADS: memoryKv() });
  const app = createApp({ now: () => new Date("2026-12-09T09:00:00Z") });

  // Missing consent rejected
  const noConsent = await app(new Request("https://slopcheck.test/api/corpus-optin", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.20" },
    body: JSON.stringify({ repo: "expressjs/express", commitSha: "abc1234", consent: false }),
  }), env);
  assert.equal(noConsent.status, 400);

  // ZIP / non-GitHub rejected
  const zipRejected = await app(new Request("https://slopcheck.test/api/corpus-optin", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.20" },
    body: JSON.stringify({ repo: "local/archive", sourceKind: "zip", commitSha: "HEAD", consent: true }),
  }), env);
  assert.equal(zipRejected.status, 400);

  // Valid opt-in submission stored & deduplicated
  const sha = "a".repeat(40);
  const first = await app(new Request("https://slopcheck.test/api/corpus-optin", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.20" },
    body: JSON.stringify({
      repo: "https://github.com/expressjs/express",
      commitSha: sha,
      sourceKind: "github",
      consent: true,
      languages: ["javascript"],
      appType: "api-server",
      coverageSummary: { inspectedFiles: 120, eligibleFiles: 120, truncated: false },
    }),
  }), env);
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.stored, true);
  assert.equal(firstBody.duplicate, false);
  assert.ok(firstBody.withdrawalToken);

  const dup = await app(new Request("https://slopcheck.test/api/corpus-optin", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.21" },
    body: JSON.stringify({ repo: "expressjs/express", commitSha: sha, consent: true }),
  }), env);
  assert.equal(dup.status, 200);
  assert.equal((await dup.json()).duplicate, true);

  // Withdrawal removes record
  const withdraw = await app(new Request(`https://slopcheck.test/api/corpus-optin?repo=expressjs/express&sha=${sha}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${firstBody.withdrawalToken}` },
  }), env);
  assert.equal(withdraw.status, 200);
  assert.equal((await withdraw.json()).withdrawn, true);
  assert.equal(env.LEADS.map.has(`corpus:expressjs/express@${sha}`), false);
});
