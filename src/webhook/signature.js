/* Stripe webhook signature verification.
 *
 * Implements the scheme Stripe documents: the Stripe-Signature header carries a
 * timestamp `t` and one or more HMAC-SHA256 signatures `v1` over
 * `${t}.${raw_request_body}`, keyed with the endpoint signing secret.
 *
 * Three ways a request is rejected here:
 *   - the header is missing or malformed
 *   - the timestamp is outside the tolerance window (default 5 minutes), which
 *     is what stops a captured request being replayed later
 *   - no v1 signature matches, compared in constant time
 *
 * Replay of a *recent* event is handled separately by event id in the order
 * store, because the timestamp window alone cannot stop a fast replay.
 */

const encoder = new TextEncoder();

export const DEFAULT_TOLERANCE_SECONDS = 300;

/** Parse `t=...,v1=...,v1=...` into its parts. */
export function parseSignatureHeader(header) {
  if (typeof header !== "string" || header.trim() === "") {
    return { ok: false, reason: "missing_header" };
  }
  const result = { ok: true, timestamp: null, signatures: [], scheme: null };
  for (const part of header.split(",")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key === "t") {
      if (!/^\d+$/.test(value)) return { ok: false, reason: "malformed_timestamp" };
      result.timestamp = Number.parseInt(value, 10);
    } else if (key === "v1") {
      result.signatures.push(value);
    } else if (key === "v0") {
      result.scheme = "v0";
    }
  }
  if (result.timestamp === null) return { ok: false, reason: "missing_timestamp" };
  if (result.signatures.length === 0) {
    return { ok: false, reason: result.scheme === "v0" ? "unsupported_scheme" : "missing_signature" };
  }
  return result;
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0) return null;
  if (!/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function bytesToHex(bytes) {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/**
 * Compare two byte strings without an early exit on the first difference.
 * Lengths are folded into the result instead of returning early, so the time
 * taken does not depend on where the first wrong byte is.
 */
export function constantTimeEqual(a, b) {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i++) {
    diff |= (a[i % (a.length || 1)] || 0) ^ (b[i % (b.length || 1)] || 0);
  }
  return diff === 0;
}

export async function computeSignature(secret, signedPayload) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(signedPayload));
  return bytesToHex(new Uint8Array(signature));
}

/**
 * @param {object} input
 * @param {string} input.payload raw request body, exactly as received
 * @param {string} input.header Stripe-Signature header value
 * @param {string} input.secret endpoint signing secret (whsec_...)
 * @param {number} [input.nowSeconds] override for tests
 * @param {number} [input.toleranceSeconds]
 * @returns {Promise<{ok: boolean, reason?: string, timestamp?: number}>}
 */
export async function verifyStripeSignature({
  payload,
  header,
  secret,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
}) {
  if (typeof secret !== "string" || secret === "") {
    // A missing secret must fail closed, never fall open.
    return { ok: false, reason: "missing_secret" };
  }

  const parsed = parseSignatureHeader(header);
  if (!parsed.ok) return parsed;

  const age = Math.abs(nowSeconds - parsed.timestamp);
  if (age > toleranceSeconds) {
    return { ok: false, reason: "timestamp_out_of_tolerance", timestamp: parsed.timestamp };
  }

  const expected = await computeSignature(secret, `${parsed.timestamp}.${payload}`);
  const expectedBytes = hexToBytes(expected);

  let matched = false;
  for (const candidate of parsed.signatures) {
    const candidateBytes = hexToBytes(candidate);
    if (!candidateBytes) continue;
    // Evaluate every candidate so the loop does not leak which one matched.
    if (constantTimeEqual(expectedBytes, candidateBytes)) matched = true;
  }

  return matched ? { ok: true, timestamp: parsed.timestamp } : { ok: false, reason: "signature_mismatch" };
}

/** Error text safe to put in a 400 response: no secret material, no body echo. */
export function describeFailure(reason) {
  switch (reason) {
    case "missing_header":
      return "Missing Stripe-Signature header.";
    case "malformed_timestamp":
    case "missing_timestamp":
      return "Malformed Stripe-Signature header.";
    case "missing_signature":
      return "No v1 signature in the Stripe-Signature header.";
    case "unsupported_scheme":
      return "Only v1 signatures are accepted.";
    case "timestamp_out_of_tolerance":
      return "Signature timestamp is outside the accepted window.";
    case "signature_mismatch":
      return "Signature does not match the request body.";
    case "missing_secret":
      return "Webhook signing secret is not configured.";
    default:
      return "Signature verification failed.";
  }
}
