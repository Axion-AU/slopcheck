/* Shared test fixtures: a real tarball built from the fixture repo, an
 * in-memory R2 bucket, and a fetch that answers only the three hosts the
 * fulfilment path talks to.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";

import { computeSignature } from "../src/webhook/signature.js";

const FIXTURE_DIR = resolve(import.meta.dirname ?? ".", "fixtures/messy-repo");

let cachedTar = null;

/** Pack the fixture repo the way codeload does: one top-level directory. */
export function fixtureTarball() {
  if (cachedTar) return cachedTar;
  const work = mkdtempSync(join(tmpdir(), "slopcheck-test-"));
  const archive = join(work, "repo.tar.gz");
  try {
    execFileSync("tar", ["-czf", archive, "-C", resolve(FIXTURE_DIR, ".."), basename(FIXTURE_DIR)]);
    cachedTar = new Uint8Array(readFileSync(archive));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return cachedTar;
}

export class MemoryBucket {
  constructor() {
    this.objects = new Map();
    this.puts = 0;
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
    this.puts++;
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
      objects: [...this.objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .sort()
        .map((key) => ({ key })),
      truncated: false,
      cursor: undefined,
    };
  }
}

export function makeEnv(overrides = {}) {
  return {
    STRIPE_WEBHOOK_SECRET: "whsec_test_secret",
    STRIPE_SECRET_KEY: "sk_test_secret",
    RESEND_API_KEY: "re_test_key",
    REPORT_SIGNING_KEY: "sign_test_key",
    GITHUB_TOKEN: "gh_test_token",
    PUBLIC_BASE_URL: "https://slopcheck.test",
    REPORT_BUCKET: new MemoryBucket(),
    ...overrides,
  };
}

/**
 * Canned fetch. Records every request so a test can assert what was sent and
 * to whom, without any network access.
 */
export function makeFetch({ tarBytes, repoStatus = 200, resendStatus = 200, refundStatus = 200 } = {}) {
  const calls = [];

  async function fetchImpl(url, options = {}) {
    const href = typeof url === "string" ? url : url.url;
    const record = {
      url: href,
      method: (options && options.method) || "GET",
      headers: (options && options.headers) || {},
      body: options && options.body,
      json: null,
    };
    if (typeof record.body === "string" && record.body.startsWith("{")) {
      try {
        record.json = JSON.parse(record.body);
      } catch {
        record.json = null;
      }
    }
    calls.push(record);

    if (href.startsWith("https://codeload.github.com/")) {
      if (repoStatus !== 200) return new Response("not found", { status: repoStatus });
      return new Response(tarBytes ?? fixtureTarball(), {
        status: 200,
        headers: { "content-type": "application/gzip" },
      });
    }
    if (href.startsWith("https://api.resend.com/emails")) {
      if (resendStatus !== 200) {
        return new Response(JSON.stringify({ message: "domain not verified" }), { status: resendStatus });
      }
      return new Response(JSON.stringify({ id: "email_test_1" }), { status: 200 });
    }
    if (href.startsWith("https://api.stripe.com/v1/refunds")) {
      if (refundStatus !== 200) return new Response(JSON.stringify({ error: { message: "no such payment" } }), { status: refundStatus });
      return new Response(JSON.stringify({ id: "re_test_1", status: "succeeded" }), { status: 200 });
    }
    return new Response("unexpected host", { status: 599 });
  }

  return { fetch: fetchImpl, calls };
}

/** Build the header Stripe would send for this body and secret. */
export async function stripeHeader(payload, secret, timestamp) {
  const signature = await computeSignature(secret, `${timestamp}.${payload}`);
  return `t=${timestamp},v1=${signature}`;
}

export function checkoutEvent({
  eventId = "evt_test_1",
  sessionId = "cs_test_1",
  repo = "https://github.com/example/messy-repo",
  email = "buyer@example.com",
  type = "checkout.session.completed",
} = {}) {
  return {
    id: eventId,
    type,
    livemode: false,
    data: {
      object: {
        id: sessionId,
        object: "checkout.session",
        amount_total: 7900,
        mode: "payment",
        payment_status: "paid",
        payment_link: "plink_sandbox",
        currency: "aud",
        payment_intent: "pi_test_1",
        customer_details: { email },
        custom_fields: [{ key: "repo", type: "text", text: { value: repo } }],
      },
    },
  };
}

export function webhookRequest(payload, header) {
  return new Request("https://slopcheck.test/webhook/stripe", {
    method: "POST",
    headers: { "content-type": "application/json", ...(header ? { "stripe-signature": header } : {}) },
    body: payload,
  });
}
