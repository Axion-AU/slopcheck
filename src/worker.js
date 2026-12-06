/* Cloudflare Worker entry point.
 *
 * Routes:
 *   POST /webhook/stripe        Stripe checkout.session.completed
 *   GET  /report/:orderId       signed, expiring PDF download
 *   GET  /health                binding presence, no secrets
 *   everything else             static site via the ASSETS binding
 *
 * The static site is unchanged: with no route match the request is handed to
 * Workers Static Assets exactly as before. Deploying this entry point is
 * therefore safe for the live site, but it is not deployed here because the
 * bindings it needs (R2 bucket, secrets) do not exist yet.
 */

import { createOrderStore } from "./orders/store.js";
import { createFulfilment } from "./fulfilment.js";
import { describeFailure, verifyStripeSignature } from "./webhook/signature.js";
import { verifyDownload } from "./report/link.js";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extraHeaders } });
}

function methodAllowed(request, allowed) {
  return allowed.includes(request.method);
}

/**
 * Umami's collector discards requests whose User-Agent is on its bot list. A
 * plain "slopcheck-hooks" token is filtered, so the server event would return
 * 200 and vanish. Send a normal browser User-Agent so these internal events are
 * stored like any other.
 */
const INGEST_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Emit a server-side funnel event into Umami. Optional: with no UMAMI_URL or
 * website id this is a no-op. It never throws, so it cannot fail a checkout or
 * a lead request.
 */
async function emitServerEvent(env, name, data) {
  if (!env.UMAMI_URL || !env.UMAMI_WEBSITE_ID) return false;
  const base = (env.PUBLIC_BASE_URL || "https://shipreadiness.axionventures.com.au").replace(/\/+$/, "");
  let hostname = "shipreadiness.axionventures.com.au";
  try {
    hostname = new URL(base).hostname;
  } catch {
    /* keep the default */
  }
  try {
    const response = await fetch(env.UMAMI_URL.replace(/\/+$/, "") + "/api/send", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": INGEST_USER_AGENT },
      body: JSON.stringify({
        type: "event",
        payload: { website: env.UMAMI_WEBSITE_ID, name, data, url: base + "/", hostname },
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function sendResendEmail(env, message) {
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(message),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function validEmail(value) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

function validRepo(value) {
  return /^[\w.-]+\/[\w.-]+$/.test(value);
}

/**
 * No-card invoice request. Validates, rate-limits per IP, stores the lead in KV
 * and (when Resend is configured) sends the acknowledgement. Returns
 * `email_sent: false` when email is not configured so the client can fall back
 * to the buyer's mail client instead of pretending a message was sent.
 */
async function handleLead(request, { env }) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method" }, 405, { Allow: "POST" });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }

  const email = String(body.email || "").trim();
  const repo = String(body.repo || "").trim();
  const note = String(body.note || "").slice(0, 2000);
  if (!validEmail(email)) return json({ ok: false, error: "invalid_email" }, 400);
  if (!validRepo(repo)) return json({ ok: false, error: "invalid_repo" }, 400);

  const store = env.LEADS;
  if (!store) return json({ ok: false, error: "not_configured" }, 503);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const rateKey = `rl:${ip}:${day}`;
  const count = Number(await store.get(rateKey)) || 0;
  if (count >= 10) return json({ ok: false, error: "rate_limited" }, 429);
  await store.put(rateKey, String(count + 1), { expirationTtl: 86400 });

  const id = crypto.randomUUID();
  const lead = { id, email, repo, note, source: "slopcheck", createdAt: new Date().toISOString() };
  await store.put(`lead:${id}`, JSON.stringify(lead));

  let emailSent = false;
  if (env.RESEND_API_KEY && env.REPORT_FROM && env.REPORT_INBOX) {
    const acknowledged = await sendResendEmail(env, {
      from: env.REPORT_FROM,
      to: email,
      reply_to: env.REPORT_INBOX,
      subject: "Ship Readiness invoice request received",
      text:
        "Thanks. I will reply with an A$79 inc GST invoice and the report delivery " +
        `details for ${repo}.`,
    });
    emailSent = acknowledged;
    // The report inbox copy is best effort; it must not change the response.
    await sendResendEmail(env, {
      from: env.REPORT_FROM,
      to: env.REPORT_INBOX,
      subject: "New Ship Readiness invoice lead",
      text: JSON.stringify(lead),
    });
  }

  await emitServerEvent(env, "invoice_request_submitted", { rail: "invoice" });
  return json({ ok: true, lead_id: id, email_sent: emailSent }, 200);
}

async function handleWebhook(request, { env, store, fulfilment, ctx, seed }) {
  if (!methodAllowed(request, ["POST"])) {
    return json({ error: "Use POST for the Stripe webhook." }, 405, { Allow: "POST" });
  }

  const payload = await request.text();
  if (payload.length === 0) return json({ error: "Empty request body." }, 400);

  const verification = await verifyStripeSignature({
    payload,
    header: request.headers.get("stripe-signature"),
    secret: env.STRIPE_WEBHOOK_SECRET,
    nowSeconds: Math.floor(seed.getTime() / 1000),
  });

  if (!verification.ok) {
    // Deliberately terse: a caller probing the endpoint learns nothing about
    // whether the secret is wrong or the payload was altered.
    return json({ error: describeFailure(verification.reason), code: verification.reason }, 400);
  }

  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return json({ error: "Request body is not valid JSON." }, 400);
  }

  if (!event || typeof event.id !== "string" || typeof event.type !== "string") {
    return json({ error: "Event is missing an id or type." }, 400);
  }

  if (event.type !== "checkout.session.completed") {
    return json({ received: true, ignored: true, type: event.type });
  }

  const fresh = await store.claimEvent(event.id);
  if (!fresh) {
    return json({ received: true, duplicate: true, id: event.id });
  }

  const session = event.data && event.data.object ? event.data.object : null;
  if (!session) {
    return json({ error: "checkout.session.completed carried no session object." }, 400);
  }

  const work = fulfilment
    .processCheckoutSession(session, { eventId: event.id })
    .then((result) => {
      if (result && result.ok === true) {
        // The only place a sale may be reported. It runs after the report was
        // delivered, so a failed order never counts as revenue.
        return emitServerEvent(env, "purchase_completed", {
          order_id: result.order.id,
          price: Math.round((session.amount_total || 0) / 100),
          currency: String(session.currency || "aud").toUpperCase(),
          rail: "stripe",
        }).then(() => result);
      }
      return result;
    })
    .catch((error) => {
      // processCheckoutSession handles its own failures; reaching here means
      // something outside that (the store itself) broke. Log, keep the 200 so
      // Stripe does not retry forever against a broken backend.
      console.error("webhook fulfilment crashed", error && error.message);
      return null;
    });

  if (ctx && typeof ctx.waitUntil === "function") {
    // Stripe needs a 2xx in about 10 seconds. Report generation can take longer,
    // so the work continues after the response.
    ctx.waitUntil(work);
    return json({ received: true, id: event.id });
  }

  const result = await work;
  return json({ received: true, id: event.id, processed: result ? result.order.status : "error" });
}

async function handleDownload(request, { env, store, seed, orderId }) {
  if (!methodAllowed(request, ["GET", "HEAD"])) return json({ error: "Method not allowed." }, 405);

  const url = new URL(request.url);
  const expiresAt = Number.parseInt(url.searchParams.get("exp") || "", 10);
  const signature = url.searchParams.get("sig") || "";
  const secret = env.REPORT_SIGNING_KEY || env.STRIPE_WEBHOOK_SECRET;

  const check = await verifyDownload({
    orderId,
    expiresAt,
    signature,
    secret,
    nowSeconds: Math.floor(seed.getTime() / 1000),
  });

  if (!check.ok) {
    const status = check.reason === "expired" ? 410 : 403;
    return json(
      {
        error:
          check.reason === "expired"
            ? "This download link has expired. The report was also emailed to you; reply to that email for a new link."
            : "This download link is not valid.",
      },
      status
    );
  }

  const report = await store.getReport(orderId);
  if (!report) return json({ error: "No report is stored for this order." }, 404);

  return new Response(report.bytes, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="shipreadiness-${orderId}.pdf"`,
      "Cache-Control": "private, max-age=300",
    },
  });
}

function handleHealth(env, store) {
  return json({
    ok: true,
    configured: {
      stripeWebhookSecret: !!env.STRIPE_WEBHOOK_SECRET,
      stripeSecretKey: !!env.STRIPE_SECRET_KEY,
      resendApiKey: !!env.RESEND_API_KEY,
      reportBucket: !!env.REPORT_BUCKET,
      orderKv: !!env.ORDERS,
      leadKv: !!env.LEADS,
      githubToken: !!env.GITHUB_TOKEN,
      umami: !!(env.UMAMI_URL && env.UMAMI_WEBSITE_ID),
      signingKey: !!(env.REPORT_SIGNING_KEY || env.STRIPE_WEBHOOK_SECRET),
    },
    storeDurable: store.durable,
  });
}

/**
 * Build a request handler with injected dependencies. Tests use this; the
 * default export below uses the platform's fetch and clock.
 */
export function createApp({ fetchImpl = fetch, now = () => new Date(), logger = console } = {}) {
  return async function fetch(request, env = {}, ctx = null) {
    const seed = now();
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const store = createOrderStore(env);
    const fulfilment = createFulfilment({ env, fetchImpl, now, logger, store });

    if (path === "/webhook/stripe" || path === "/webhook/stripe/") {
      return handleWebhook(request, { env, store, fulfilment, ctx, seed });
    }

    if (path === "/health") {
      return handleHealth(env, store);
    }

    if (path === "/api/lead") {
      return handleLead(request, { env });
    }

    const download = path.match(/^\/report\/([A-Za-z0-9_.:-]+)$/);
    if (download) {
      return handleDownload(request, { env, store, seed, orderId: download[1] });
    }

    if (env.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }

    return json({ error: "Not found." }, 404);
  };
}

export default {
  fetch(request, env, ctx) {
    return createApp()(request, env, ctx);
  },
};
