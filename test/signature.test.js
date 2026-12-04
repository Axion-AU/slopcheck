import { test } from "node:test";
import assert from "node:assert/strict";

import {
  computeSignature,
  constantTimeEqual,
  parseSignatureHeader,
  verifyStripeSignature,
} from "../src/webhook/signature.js";
import { stripeHeader } from "./helpers.js";

const SECRET = "whsec_test_secret";
const NOW = 1_800_000_000;
const PAYLOAD = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });

test("a correctly signed payload is accepted", async () => {
  const header = await stripeHeader(PAYLOAD, SECRET, NOW);
  const result = await verifyStripeSignature({
    payload: PAYLOAD,
    header,
    secret: SECRET,
    nowSeconds: NOW,
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.timestamp, NOW);
});

test("a body changed after signing is rejected", async () => {
  const header = await stripeHeader(PAYLOAD, SECRET, NOW);
  const tampered = PAYLOAD.replace("evt_1", "evt_2");
  const result = await verifyStripeSignature({
    payload: tampered,
    header,
    secret: SECRET,
    nowSeconds: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "signature_mismatch");
});

test("a signature made with a different secret is rejected", async () => {
  const header = await stripeHeader(PAYLOAD, "whsec_other_secret", NOW);
  const result = await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET, nowSeconds: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "signature_mismatch");
});

test("a timestamp older than the tolerance window is rejected", async () => {
  const old = NOW - 301;
  const header = await stripeHeader(PAYLOAD, SECRET, old);
  const result = await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET, nowSeconds: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "timestamp_out_of_tolerance");
});

test("a timestamp in the future beyond tolerance is rejected", async () => {
  const future = NOW + 400;
  const header = await stripeHeader(PAYLOAD, SECRET, future);
  const result = await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET, nowSeconds: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "timestamp_out_of_tolerance");
});

test("a signature inside the window is accepted at the boundary", async () => {
  const header = await stripeHeader(PAYLOAD, SECRET, NOW - 300);
  const result = await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET, nowSeconds: NOW });
  assert.equal(result.ok, true, result.reason);
});

test("a missing header is rejected without throwing", async () => {
  const result = await verifyStripeSignature({ payload: PAYLOAD, header: null, secret: SECRET, nowSeconds: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_header");
});

test("a header with no timestamp is rejected", async () => {
  const result = await verifyStripeSignature({
    payload: PAYLOAD,
    header: "v1=abc123",
    secret: SECRET,
    nowSeconds: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_timestamp");
});

test("a v0-only header is rejected as an unsupported scheme", async () => {
  const result = await verifyStripeSignature({
    payload: PAYLOAD,
    header: `t=${NOW},v0=deadbeef`,
    secret: SECRET,
    nowSeconds: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "unsupported_scheme");
});

test("a missing secret fails closed", async () => {
  const header = await stripeHeader(PAYLOAD, SECRET, NOW);
  const result = await verifyStripeSignature({ payload: PAYLOAD, header, secret: "", nowSeconds: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_secret");
});

test("any matching v1 signature accepts the payload", async () => {
  const good = await computeSignature(SECRET, `${NOW}.${PAYLOAD}`);
  const header = `t=${NOW},v1=${"0".repeat(64)},v1=${good}`;
  const result = await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET, nowSeconds: NOW });
  assert.equal(result.ok, true, result.reason);
});

test("a non-hex signature is skipped rather than throwing", async () => {
  const header = `t=${NOW},v1=not-hex`;
  const result = await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET, nowSeconds: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "signature_mismatch");
});

test("parseSignatureHeader collects every v1 value", () => {
  const parsed = parseSignatureHeader("t=123,v1=aa,v1=bb");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.signatures, ["aa", "bb"]);
  assert.equal(parsed.timestamp, 123);
});

test("constantTimeEqual is true only for identical byte strings", () => {
  const a = new Uint8Array([1, 2, 3]);
  assert.equal(constantTimeEqual(a, new Uint8Array([1, 2, 3])), true);
  assert.equal(constantTimeEqual(a, new Uint8Array([1, 2, 4])), false);
  assert.equal(constantTimeEqual(a, new Uint8Array([1, 2])), false);
  assert.equal(constantTimeEqual(new Uint8Array([]), new Uint8Array([])), true);
});
