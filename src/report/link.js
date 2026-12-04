/* Signed, expiring download links.
 *
 * R2 has no presigned URL feature on a Worker binding, and minting S3 keys just
 * for this would add a credential to hold. Instead the Worker signs the link
 * itself: HMAC-SHA256 over `v1|orderId|expiresAt`, verified on the download
 * route. The signature is a capability for one report and nothing else.
 */

const encoder = new TextEncoder();

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(signature);
}

export async function signDownload({ orderId, expiresAt, secret }) {
  if (!secret) throw new Error("signDownload requires a signing secret");
  const signature = await hmac(secret, `v1|${orderId}|${expiresAt}`);
  return bytesToBase64Url(signature);
}

export function buildDownloadUrl({ baseUrl, orderId, expiresAt, signature }) {
  const base = baseUrl.replace(/\/+$/, "");
  const query = `exp=${expiresAt}&sig=${encodeURIComponent(signature)}`;
  return `${base}/report/${encodeURIComponent(orderId)}?${query}`;
}

export async function verifyDownload({ orderId, expiresAt, signature, secret, nowSeconds }) {
  if (!secret) return { ok: false, reason: "not_configured" };
  if (!orderId || !Number.isFinite(expiresAt) || !signature) return { ok: false, reason: "malformed" };
  if (expiresAt < nowSeconds) return { ok: false, reason: "expired" };

  const expected = await hmac(secret, `v1|${orderId}|${expiresAt}`);
  let provided;
  try {
    provided = base64UrlToBytes(signature);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const length = Math.max(expected.length, provided.length);
  let diff = expected.length ^ provided.length;
  for (let i = 0; i < length; i++) {
    diff |= (expected[i % expected.length] || 0) ^ (provided[i % (provided.length || 1)] || 0);
  }
  return diff === 0 ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}
