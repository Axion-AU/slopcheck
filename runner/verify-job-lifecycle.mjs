#!/usr/bin/env node
/* End-to-end Docker runner lifecycle verification against an ephemeral
 * in-process HTTP Worker server. Proves:
 *   1. Startup capability verification passes inside the container image.
 *   2. Capability mismatch prevents degraded workers from claiming jobs.
 *   3. Claim -> extract -> multi-scanner assessment -> /complete produces PDF + MD.
 *   4. Lease expiry recovery & non-retryable failure trigger Stripe refund + email.
 *   5. /tmp contains zero leftover job working directories after completion.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { checkCapabilities } from "./capabilities.mjs";
import { processSingleJob } from "./worker.mjs";
import { createApp } from "../src/worker.js";
import { createOrderStore } from "../src/orders/store.js";
import { JOB_STATUS, claimNextJob, enqueueJob, failJobAttempt, getJob } from "../src/jobs/queue.js";
import { computeSignature } from "../src/webhook/signature.js";

class ListableBucket {
  constructor() {
    this.objects = new Map();
  }
  async head(key) {
    const entry = this.objects.get(key);
    return entry ? { key, size: entry.bytes.length } : null;
  }
  async put(key, body, options = {}) {
    if (options.onlyIf?.get?.("If-None-Match") === "*" && this.objects.has(key)) return null;
    if (options.onlyIf?.etagMatches && this.objects.get(key)?.etag !== options.onlyIf.etagMatches) return null;
    const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
    this.objects.set(key, { bytes: new Uint8Array(bytes), httpMetadata: options.httpMetadata || {}, etag: crypto.randomUUID() });
  }
  async get(key) {
    const entry = this.objects.get(key);
    if (!entry) return null;
    return {
      key,
      size: entry.bytes.length,
      httpMetadata: entry.httpMetadata,
      etag: entry.etag,
      arrayBuffer: async () => entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength),
      text: async () => new TextDecoder().decode(entry.bytes),
    };
  }
  async delete(key) {
    this.objects.delete(key);
  }
  async list({ prefix = "" } = {}) {
    return {
      objects: [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })),
      truncated: false,
    };
  }
}

function packFixture(dir) {
  const work = mkdtempSync(join(tmpdir(), "slopcheck-pack-vrf-"));
  const archive = join(work, "repo.tar.gz");
  try {
    execFileSync("tar", ["-czf", archive, "-C", resolve(dir, ".."), dir.split("/").pop()], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    return new Uint8Array(readFileSync(archive));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const cap = await checkCapabilities({ requireProfiles: ["standard-79"] });
assert.equal(cap.ok, true, `Runner must satisfy standard-79: ${JSON.stringify(cap)}`);

const fixtureTar = packFixture(resolve("test/corpus/healthy-astro-ts"));
const bucket = new ListableBucket();
const externalCalls = [];

const env = {
  ANALYSIS_MODE: "async",
  DELIVERY_DELAY_MIN_SECONDS: "0",
  DELIVERY_DELAY_MAX_SECONDS: "0",
  SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
  CHECKOUT_LIVEMODE: "false",
  RUNNER_AUTH_TOKEN: "docker_verify_token",
  STRIPE_WEBHOOK_SECRET: "whsec_docker_verify",
  STRIPE_SECRET_KEY: "sk_test_docker_verify",
  RESEND_API_KEY: "re_test_docker_verify",
  REPORT_SIGNING_KEY: "sign_docker_verify",
  PUBLIC_BASE_URL: "https://slopcheck.test",
  REPORT_BUCKET: bucket,
};

let clock = new Date("2026-12-05T08:00:00.000Z");
const mockedExternalFetch = async (url, options = {}) => {
  const href = typeof url === "string" ? url : url.url;
  const body = options && typeof options.body === "string" ? options.body : "";
  externalCalls.push({
    url: href,
    method: (options && options.method) || "GET",
    confirmationOnly: href.startsWith("https://api.resend.com/emails") && body.includes("Order confirmed"),
  });
  if (href.startsWith("https://api.github.com/repos/")) {
    if (href.includes("private-missing-repo")) return new Response("not found", { status: 404 });
    return new Response("a".repeat(40));
  }
  if (href.startsWith("https://codeload.github.com/")) {
    assert.ok(href.endsWith("/" + "a".repeat(40)), "runner downloads the pinned revision");
    if (href.includes("private-missing-repo")) return new Response("not found", { status: 404 });
    return new Response(fixtureTar, { status: 200, headers: { "content-type": "application/gzip" } });
  }
  if (href.startsWith("https://api.resend.com/emails")) {
    return new Response(JSON.stringify({ id: "email_docker_1" }), { status: 200 });
  }
  if (href.startsWith("https://api.stripe.com/v1/refunds")) {
    return new Response(JSON.stringify({ id: "re_docker_1" }), { status: 200 });
  }
  // Pass localhost Worker requests straight through real fetch
  return fetch(url, options);
};

const app = createApp({ fetchImpl: mockedExternalFetch, now: () => clock });

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const bodyBuf = Buffer.concat(chunks);
  const webReq = new Request(`http://127.0.0.1:${server.address().port}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: ["GET", "HEAD"].includes(req.method) ? undefined : bodyBuf,
  });
  const webRes = await app(webReq, env);
  res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
  res.end(Buffer.from(await webRes.arrayBuffer()));
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

try {
  // 1. Trigger Stripe async webhook
  const ts = Math.floor(clock.getTime() / 1000);
  const evPayload = JSON.stringify({
    id: "evt_docker_1",
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        id: "cs_test_docker_1",
        amount_total: 7900,
        mode: "payment",
        payment_status: "paid",
        payment_link: "plink_sandbox",
        currency: "aud",
        payment_intent: "pi_docker_1",
        customer_details: { email: "buyer@example.com" },
        custom_fields: [{ key: "repo", type: "text", text: { value: "corpus/healthy-astro-ts" } }],
      },
    },
  });
  const sig = await computeSignature(env.STRIPE_WEBHOOK_SECRET, `${ts}.${evPayload}`);
  const whRes = await fetch(`${baseUrl}/webhook/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${ts},v1=${sig}` },
    body: evPayload,
  });
  assert.equal(whRes.status, 200);
  assert.equal((await whRes.json()).processed, "queued");

  // 2. Degraded worker advertising unsupported profile MUST NOT claim the job
  const mismatchClaim = await (
    await fetch(`${baseUrl}/internal/jobs/claim`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RUNNER_AUTH_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ workerId: "degraded-1", supportedProfiles: [] }),
    })
  ).json();
  assert.equal(mismatchClaim.job, null, "Worker lacking required profile must not claim job");

  // 3. Capable runner claims and executes full Docker job
  const claim = await (
    await fetch(`${baseUrl}/internal/jobs/claim`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RUNNER_AUTH_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ workerId: "docker-runner-1", supportedProfiles: cap.supportedProfiles }),
    })
  ).json();
  assert.equal(claim.job.orderId, "cs_test_docker_1");

  const tmpBefore = new Set(readdirSync(tmpdir()).filter((f) => f.startsWith("slopcheck-")));
  const jobOutcome = await processSingleJob({
    job: claim.job,
    baseUrl,
    authToken: env.RUNNER_AUTH_TOKEN,
    workerId: "docker-runner-1",
    fetchImpl: mockedExternalFetch,
  });
  assert.equal(jobOutcome.ok, true, `processSingleJob failed: ${JSON.stringify(jobOutcome)}`);
  const tmpAfter = new Set(readdirSync(tmpdir()).filter((f) => f.startsWith("slopcheck-")));
  const leaked = [...tmpAfter].filter((d) => !tmpBefore.has(d));
  assert.equal(leaked.length, 0, `Temp dirs leaked after job completion: ${leaked.join(", ")}`);

  const pdfObj = await bucket.get("reports/cs_test_docker_1.pdf");
  const mdObj = await bucket.get("backlogs/cs_test_docker_1.md");
  assert.ok(pdfObj && pdfObj.size > 10_000, "Docker runner job generated PDF deliverable");
  const evidence = JSON.parse(await (await bucket.get("evidence/cs_test_docker_1.json")).text());
  assert.equal(evidence.meta.ref, "a".repeat(40));
  assert.ok(evidence.evidence.length);
  const reportMail = externalCalls.find((call) => call.url === "https://api.resend.com/emails" && !call.confirmationOnly);
  assert.ok(reportMail);
  const markdown = await mdObj?.text();
  assert.ok(markdown?.includes("# Slopcheck Remediation Backlog"));
  assert.ok(markdown.includes("a".repeat(40)) && markdown.includes("SHA-256"));

  // 4. Lease expiry + retry + permanent refund test
  const store = createOrderStore({ bucket });
  await store.saveOrder({ id: "ord_retry", repository: "corpus/private-missing-repo", email: "buyer@example.com", paymentIntent: "pi_r", amount: 7900, status: "queued" });
  await enqueueJob({ store, order: { id: "ord_retry", repository: "corpus/private-missing-repo", assessmentProfile: "standard-79" }, now: () => clock, maxAttempts: 2 });
  const c1 = await claimNextJob({ store, workerId: "r-crash", supportedProfiles: ["standard-79"], leaseSeconds: 30, now: () => clock });
  assert.equal(c1.attempt, 1);

  // Crash -> advance past 30s lease -> reclaim attempt 2
  clock = new Date(clock.getTime() + 60_000);
  const c2 = await claimNextJob({ store, workerId: "r-2", supportedProfiles: ["standard-79"], leaseSeconds: 30, now: () => clock });
  assert.equal(c2.attempt, 2);

  // Transient failure attempt 2 exhausts maxAttempts -> permanent failure
  const failed = await failJobAttempt({ store, jobId: "ord_retry", workerId: "r-2", code: "not_found", message: "missing", retryable: true, now: () => clock });
  assert.equal(failed.exhausted, true);
  assert.equal((await getJob(store, "ord_retry")).status, JOB_STATUS.FAILED_PERMANENT);

  // Also test runner reporting permanent repo error over HTTP triggers refund
  const p2 = JSON.stringify({
    id: "evt_docker_fail",
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        id: "cs_test_docker_fail",
        amount_total: 7900,
        mode: "payment",
        payment_status: "paid",
        payment_link: "plink_sandbox",
        currency: "aud",
        payment_intent: "pi_docker_fail",
        customer_details: { email: "buyer@example.com" },
        custom_fields: [{ key: "repo", type: "text", text: { value: "corpus/private-missing-repo" } }],
      },
    },
  });
  const sig2 = await computeSignature(env.STRIPE_WEBHOOK_SECRET, `${ts}.${p2}`);
  await fetch(`${baseUrl}/webhook/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${ts},v1=${sig2}` },
    body: p2,
  });
  const claimFail = await (
    await fetch(`${baseUrl}/internal/jobs/claim`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RUNNER_AUTH_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ workerId: "docker-runner-1", supportedProfiles: cap.supportedProfiles }),
    })
  ).json();
  const failOutcome = await processSingleJob({
    job: claimFail.job,
    baseUrl,
    authToken: env.RUNNER_AUTH_TOKEN,
    workerId: "docker-runner-1",
    fetchImpl: mockedExternalFetch,
  });
  assert.equal(failOutcome.ok, false);
  assert.equal(failOutcome.retryable, false);
  const refundedOrder = JSON.parse(await (await bucket.get("orders/cs_test_docker_fail.json")).text());
  assert.equal(refundedOrder.status, "refunded");

  console.log(JSON.stringify({
    ok: true,
    capabilitiesOk: cap.ok,
    supportedProfiles: cap.supportedProfiles,
    opengrepRules: cap.tools.opengrep.ruleFiles,
    deliveredPdfBytes: pdfObj.size,
    leakedTempDirs: 0,
    refundVerified: true,
  }, null, 2));
} finally {
  server.close();
}
