import { parseRepo } from "./analysis.js";
import { signDownload, verifyDownload } from "./report/link.js";

export const SHARE_PRICE = 1580;
const DISCLOSURE = "I can get 80% off a SlopCheck assessment for sharing.";
const VERDICTS = new Set(["Working well", "Fix now", "Targeted fixes", "Investigate", "Simplify", "Improve later"]);
const SHA = /^[a-f0-9]{40}$/;
const CHECKOUT_ID = /^cs_(?:test|live)_[A-Za-z0-9_]+$/;
const CHALLENGE_MS = 24 * 60 * 60 * 1000;

export function shareCheckoutKey(id) {
  return `share-checkouts/${id}.json`;
}

function reply(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function getJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(8000), ...options });
  if (!response.ok) throw new Error("Upstream service returned an error");
  return response.json();
}

async function verifyPublicSnapshot({ fetchImpl, rawRepo, tree }) {
  const repo = parseRepo(rawRepo);
  if (!repo || !SHA.test(tree || "")) return null;
  const uri = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
  const options = { headers: { Accept: "application/vnd.github+json", "User-Agent": "slopcheck-share" } };
  const metadata = await getJson(fetchImpl, uri, options);
  if (metadata.private !== false || !Number.isSafeInteger(metadata.id) || !parseRepo(metadata.full_name)) return null;
  const commit = await getJson(fetchImpl, `${uri}/commits/HEAD`, options);
  if (commit.commit?.tree?.sha !== tree || !SHA.test(commit.sha || "")) return null;
  return { repository: metadata.full_name, tree, commit: commit.sha, repositoryId: metadata.id };
}

async function verifyBlueskyPost({ fetchImpl, postUrl, challenge }) {
  const match = /^https:\/\/bsky\.app\/profile\/([a-z0-9.:-]+)\/post\/([a-z0-9]+)\/?$/i.exec(postUrl || "");
  if (!match) return null;
  const [, actor, key] = match;
  const base = "https://public.api.bsky.app/xrpc";
  const did = actor.startsWith("did:") ? actor : (await getJson(fetchImpl,
    `${base}/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`)).did;
  if (!/^did:[a-z]+:[a-z0-9.:%-]+$/i.test(did || "")) return null;
  const uri = `at://${did}/app.bsky.feed.post/${key}`;
  const result = await getJson(fetchImpl, `${base}/app.bsky.feed.getPostThread?depth=0&parentHeight=0&uri=${encodeURIComponent(uri)}`);
  const post = result.thread?.post;
  const record = post?.record;
  const links = record?.facets?.flatMap((facet) => facet.features || [])
    .filter((feature) => feature.$type === "app.bsky.richtext.facet#link")
    .map((feature) => feature.uri) || [];
  const indexedAt = Date.parse(post?.indexedAt || "");
  if (post?.uri !== uri || post.author?.did !== did || typeof record?.text !== "string" ||
      !record.text.includes(challenge.scoreLine) || !record.text.includes(DISCLOSURE) || !links.includes(challenge.shareUrl) ||
      !Number.isFinite(indexedAt) || indexedAt < challenge.createdAt) return null;
  return { did, postKey: key };
}

async function createCheckout({ fetchImpl, env, challenge, claimKey }) {
  const cancelUrl = new URL("/", env.PUBLIC_BASE_URL);
  cancelUrl.searchParams.set("repo", challenge.repository);
  const form = new URLSearchParams({
    mode: "payment",
    success_url: new URL("/thanks/", env.PUBLIC_BASE_URL).toString(),
    cancel_url: cancelUrl.toString(),
    "adaptive_pricing[enabled]": "false",
    "line_items[0][price]": env.SHARE_STRIPE_STANDARD_PRICE,
    "line_items[0][quantity]": "1",
    "discounts[0][coupon]": env.SHARE_STRIPE_COUPON,
    "metadata[repo]": challenge.repository,
    "metadata[share_campaign]": "assessment-share-v1",
  });
  const session = await getJson(fetchImpl, "https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.SHARE_STRIPE_CHECKOUT_KEY}`,
      "Idempotency-Key": claimKey,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
  const hosted = new URL(session.url);
  if (!CHECKOUT_ID.test(session.id || "") || hosted.origin !== "https://checkout.stripe.com" ||
      session.livemode !== (env.CHECKOUT_LIVEMODE === "true") || session.currency !== "aud" ||
      session.amount_subtotal !== 7900 || session.amount_total !== SHARE_PRICE ||
      session.total_details?.amount_discount !== 7900 - SHARE_PRICE || !Number.isInteger(session.expires_at)) throw new Error("Unexpected Stripe Checkout configuration");
  return { id: session.id, url: session.url, expiresAt: session.expires_at * 1000 };
}

export function sharePromotionEnabled(env, store) {
  return env.SHARE_PROMOTION_ENABLED === "true" && store.durableReports &&
    Boolean(env.SHARE_STRIPE_STANDARD_PRICE && env.SHARE_STRIPE_COUPON && env.SHARE_STRIPE_CHECKOUT_KEY &&
      env.PUBLIC_BASE_URL && env.SHARE_SIGNING_KEY && ["true", "false"].includes(env.CHECKOUT_LIVEMODE));
}

export async function handleSharePromotion(request, { env, store, fetchImpl, seed }) {
  const enabled = sharePromotionEnabled(env, store);
  if (request.method === "GET") return reply({ enabled });
  if (!enabled) return reply({ error: "Share checkout is currently unavailable." }, 503);
  if (request.method !== "POST") return reply({ error: "Use POST." }, 405);
  if (request.headers.get("Origin") !== new URL(env.PUBLIC_BASE_URL).origin) return reply({ error: "Invalid origin." }, 403);

  let body;
  try { body = await request.json(); } catch { return reply({ error: "Invalid request." }, 400); }
  const now = seed.getTime();
  try {
    if (body?.action === "start") {
      if (!VERDICTS.has(body.verdict) || !Number.isInteger(body.files) || body.files < 1 || body.files > 250) {
        return reply({ error: "Run a public assessment before sharing." }, 400);
      }
      const snapshot = await verifyPublicSnapshot({ fetchImpl, rawRepo: body.repository, tree: body.tree });
      if (!snapshot) return reply({ error: "The repository changed or could not be verified. Run a fresh public scan." }, 409);
      const id = crypto.randomUUID();
      const link = new URL("/", env.PUBLIC_BASE_URL);
      link.searchParams.set("ref", id);
      const shareUrl = link.toString();
      const scoreLine = `My SlopCheck assessment: ${body.verdict}. ${body.files} files inspected.`;
      const challenge = { ...snapshot, id, createdAt: now, shareUrl, scoreLine };
      const payload = btoa(JSON.stringify(challenge));
      const expiresAt = Math.floor((now + CHALLENGE_MS) / 1000);
      const signature = await signDownload({ orderId: `share:${payload}`, expiresAt, secret: env.SHARE_SIGNING_KEY });
      return reply({
        token: `${expiresAt}.${payload}.${signature}`,
        expiresAt: expiresAt * 1000,
        text: `${scoreLine}\n${DISCLOSURE}\n${shareUrl}`,
      });
    }

    if (body?.action !== "verify" || typeof body.token !== "string" || body.token.length > 2048) {
      return reply({ error: "Invalid request." }, 400);
    }
    const [expiry, payload, signature] = body.token.split(".");
    const verified = await verifyDownload({
      orderId: `share:${payload}`,
      expiresAt: Number(expiry),
      signature,
      secret: env.SHARE_SIGNING_KEY,
      nowSeconds: Math.floor(now / 1000),
    });
    if (!verified.ok) return reply({ error: "Start a new share from your latest assessment." }, 404);
    const challenge = JSON.parse(atob(payload));
    const post = await verifyBlueskyPost({ fetchImpl, postUrl: body.post, challenge });
    if (!post) return reply({ error: "Use the public Bluesky post link and keep the disclosure and SlopCheck link in the post." }, 422);

    const postDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${post.did}/${post.postKey}`));
    const postHash = Array.from(new Uint8Array(postDigest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const postKey = `share-posts/${postHash}.json`;
    const claimKey = `share-claims/${challenge.tree}.json`;
    await store.createJson(postKey, { challengeId: challenge.id });
    if ((await store.getStoredJson(postKey))?.challengeId !== challenge.id) return reply({ error: "This post has already been used." }, 409);

    await store.createJson(claimKey, { challengeId: challenge.id, startedAt: now });
    const claim = await store.getStoredJson(claimKey);
    if (claim?.challengeId !== challenge.id) return reply({ error: "This assessment has already qualified. Run a new assessment after a source change." }, 409);
    if (claim.checkout?.expiresAt > now) return reply({ checkout: claim.checkout.url, expiresAt: claim.checkout.expiresAt });
    if (claim.checkout || now - claim.startedAt >= CHALLENGE_MS) {
      return reply({ error: "This checkout expired." }, 409);
    }
    const checkout = await createCheckout({ fetchImpl, env, challenge, claimKey });
    await store.createJson(shareCheckoutKey(checkout.id), {
      repository: challenge.repository,
      revision: challenge.commit,
    });
    const version = await store.getVersionedJson(claimKey);
    if (!version.value.checkout) await store.replaceJson(claimKey, { ...version.value, checkout }, version.version);
    return reply({ checkout: checkout.url, expiresAt: checkout.expiresAt });
  } catch {
    return reply({ error: "Verification or checkout is temporarily unavailable. Try again." }, 502);
  }
}
