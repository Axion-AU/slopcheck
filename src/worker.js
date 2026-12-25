/* Cloudflare Worker entry point.
 *
 * Routes:
 *   POST /webhook/stripe             Stripe checkout.session.completed
 *   GET  /report/:orderId            Signed expiring PDF/MD download
 *   GET  /health                     Binding presence, no secret values
 *   GET  /internal/ops/status        Authenticated read-only order/job status summary
 *   GET  /internal/ops/leads         Authenticated read-only invoice lead records
 *   POST /internal/jobs/claim        Runner job lease claim (bearer auth)
 *   POST /internal/jobs/:id/heartbeat  Runner lease heartbeat (bearer auth)
 *   POST /internal/jobs/:id/complete Finalise report & deliver emails (bearer auth)
 *   POST /internal/jobs/:id/fail     Retry or refund failed job (bearer auth)
 *   everything else                  Static site via ASSETS binding
 */

import { readAssessmentActivity, refreshAssessmentActivity } from "./assessment-activity.js";
import { handleSharePromotion, SHARE_PRICE, shareCheckoutKey } from "./share-promotion.js";
import { parseRepo } from "./analysis.js";
import { analyseProjectRelationships, evaluateCommercialEligibility } from "./project/relationships.js";
import { detectArchiveRepositories, buildRepoTreeFromEntries } from "./ingestion/source.js";
import { parseZipArchive, ZipSecurityError } from "./ingestion/zip.js";
import { createOrderStore } from "./orders/store.js";
import { createFulfilment, resolveDeliveryWindow } from "./fulfilment.js";
import { claimNextJob, heartbeatJob, pinJobRevision } from "./jobs/queue.js";
import { constantTimeEqual, describeFailure, verifyStripeSignature } from "./webhook/signature.js";
import { verifyDownload } from "./report/link.js";
import { assessPublishedUrl, fetchPublishedSiteSource, UrlSecurityError } from "./engine/url-assessment.js";
import { redactSecret } from "./engine/schema.js";
import { CANONICAL_PAYMENT_LINK_ID, isValidCheckoutAmount } from "./stripe/contract.js";
import { reconcilePaidSessions } from "./stripe/reconcile.js";
import { sendEmail } from "./email/resend.js";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const MAX_INTAKE_BYTES = 30 * 1024 * 1024;
const INTAKE_TTL_MS = 2 * 60 * 60 * 1000;

export const REMOVED_PATH_PREFIXES = [
  "/findings",
  "/teardowns",
  "/care",
  "/check",
  "/ai-code-review",
  "/technical-due-diligence",
  "/vibe-coding-risks",
  "/nextjs-code-review",
  "/lovable-app-review",
  "/bolt-app-review",
];

function isRemovedPath(path) {
  return REMOVED_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function removedPageResponse(path) {
  const html = `<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Page removed | SlopCheck</title>
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<main class="wrap narrow" style="padding:4rem 1.25rem;">
  <h1>This page has been removed</h1>
  <p>The page at <code>${path.replace(/[<>&"]/g, "")}</code> is no longer published on SlopCheck.</p>
  <p><a class="btn" href="/">Run the free SlopCheck scanner</a> <a class="btn ghost" href="/report/">View the paid assessment</a></p>
</main>
</body>
</html>
`;
  return new Response(html, {
    status: 410,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "public, max-age=300",
    },
  });
}

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extraHeaders } });
}

function methodAllowed(request, allowed) {
  return allowed.includes(request.method);
}

function verifyRunnerAuth(request, expectedToken) {
  if (typeof expectedToken !== "string" || expectedToken.length === 0) return false;
  const auth = request.headers.get("authorization") || "";
  const prefix = "Bearer ";
  if (!auth.startsWith(prefix)) return false;
  const provided = auth.slice(prefix.length);
  return constantTimeEqual(provided, expectedToken);
}

async function readJsonBody(request) {
  try {
    const text = await request.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return null;
  }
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
  const base = (env.PUBLIC_BASE_URL || "https://slopcheck.axionventures.com.au").replace(/\/+$/, "");
  let hostname = "slopcheck.axionventures.com.au";
  try {
    hostname = new URL(base).hostname;
  } catch {
    /* keep the default */
  }
  try {
    const response = await fetch(env.UMAMI_URL.replace(/\/+$/, "") + "/api/send", {
      method: "POST",
      signal: AbortSignal.timeout(2500),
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

function validEmail(value) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

/**
 * Record a live paid order in analytics exactly once. The marker in the
 * durable store makes a retried webhook or a later reconciliation pass a no-op.
 * Test-mode sessions never reach this function; callers gate on livemode.
 */
async function emitPurchaseCompletedOnce({ store, env, orderId, session, seed, offer = "payment_link" }) {
  if (!env.UMAMI_URL || !env.UMAMI_WEBSITE_ID) return false;
  const recorded = await store.createJson(`purchase-events/${orderId}.json`, {
    recordedAt: seed.toISOString(),
  });
  if (!recorded) return false;
  await emitServerEvent(env, "purchase_completed", {
    amount_minor: session.amount_total,
    price: session.amount_total / 100,
    currency: String(session.currency || "aud").toUpperCase(),
    rail: "stripe",
    offer,
  });
  return true;
}

/**
 * No-card invoice request. Validates, rate-limits per IP and stores the lead
 * in the durable report store first, with a short-lived KV cache copy. A
 * client-supplied submission_id makes a retried delivery idempotent; without
 * durable storage the request fails closed rather than acknowledging a lead
 * that cannot be read later. It sends no customer email: Stripe owns payment
 * receipts and SlopCheck's two customer transactional messages are report
 * delivery and failure. It notifies the Axion ops inbox so a request is not
 * dependent on someone opening the KV namespace. The mailto form action
 * remains the fallback when this endpoint is unreachable.
 */
async function handleLead(request, { env, ctx, seed, fetchImpl, store }) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method" }, 405, { Allow: "POST" });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  const email = String(body.email || "").trim();
  const parsed = parseRepo(String(body.repo || "").slice(0, 512));
  const note = String(body.note || "").slice(0, 2000);
  if (email.length > 254 || !validEmail(email)) return json({ ok: false, error: "invalid_email" }, 400);
  if (!parsed) return json({ ok: false, error: "invalid_repo" }, 400);
  const repo = `${parsed.owner}/${parsed.repo}`;
  const submissionId = body.submission_id === undefined || body.submission_id === null
    ? ""
    : String(body.submission_id).trim();
  if (submissionId && !/^[A-Za-z0-9_-]{16,100}$/.test(submissionId)) {
    return json({ ok: false, error: "invalid_submission_id" }, 400);
  }

  const leadKv = env.LEADS;
  if (!leadKv) return json({ ok: false, error: "not_configured" }, 503);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const day = seed.toISOString().slice(0, 10);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day}:${ip}`));
  const rateKey = `rl:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const count = Number(await leadKv.get(rateKey)) || 0;
  if (count >= 10) return json({ ok: false, error: "rate_limited" }, 429);

  if (!store.durableReports) {
    return json({ ok: false, error: "storage_unavailable" }, 503);
  }

  let id;
  if (submissionId) {
    const submissionDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(submissionId));
    const hex = Array.from(new Uint8Array(submissionDigest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    id = `sub_${hex.slice(0, 32)}`;
  } else {
    id = crypto.randomUUID();
  }
  const lead = { id, email, repo, note, source: "slopcheck", createdAt: seed.toISOString() };

  let created = true;
  try {
    if (submissionId) {
      created = await store.createJson(`leads/${id}.json`, lead);
    } else {
      await store.putStoredJson(`leads/${id}.json`, lead);
    }
  } catch (error) {
    console.error("lead storage failed", error && error.message);
    return json({ ok: false, error: "storage_unavailable" }, 503);
  }
  if (!created) {
    return json({
      ok: true,
      lead_id: id,
      stored: true,
      durable_stored: true,
      duplicate: true,
      email_sent: false,
    }, 200);
  }

  try {
    await leadKv.put(rateKey, String(count + 1), { expirationTtl: 86400 });
    await leadKv.put(`lead:${id}`, JSON.stringify(lead), { expirationTtl: 30 * 86400 });
  } catch (error) {
    // The durable record is authoritative; a failed cache write must not hide the lead.
    console.error("lead cache write failed", error && error.message);
  }

  const notifyTo = env.LEAD_NOTIFY_EMAIL || "hello@axionventures.com.au";
  if (env.RESEND_API_KEY && notifyTo) {
    const notice = sendEmail({
      apiKey: env.RESEND_API_KEY,
      to: notifyTo,
      subject: `SlopCheck invoice request: ${repo}`,
      idempotencyKey: `lead-notification/${id}`,
      text: [
        "A new SlopCheck invoice request arrived.",
        "",
        `Lead: ${id}`,
        `Email: ${email}`,
        `Repository: ${repo}`,
        `Note: ${note || "(none)"}`,
        `Received: ${lead.createdAt}`,
        "",
        "Reply to the requester with an invoice and the delivery window, then record the outcome.",
        "The authoritative record is in the private report store and is available through the authenticated /internal/ops/leads endpoint. The short-lived KV copy expires after 30 days.",
      ].join("\n"),
      fetchImpl,
    }).catch((error) => {
      console.error("lead notification failed", error && error.message);
    });
    if (ctx?.waitUntil) ctx.waitUntil(notice);
    else await notice;
  }

  if (request.headers.get("DNT") !== "1" && request.headers.get("Sec-GPC") !== "1") {
    const event = emitServerEvent(env, "invoice_request_submitted", { rail: "invoice" });
    if (ctx?.waitUntil) ctx.waitUntil(event);
    else await event;
  }
  return json({ ok: true, lead_id: id, stored: true, durable_stored: true, email_sent: false }, 200);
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

  if (!["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) {
    return json({ received: true, ignored: true, type: event.type });
  }

  const session = event.data?.object;
  if (!session) return json({ error: "Checkout event has no session." }, 400);
  const asyncOrder = env.ANALYSIS_MODE === "async";
  let shareCheckout = null;
  if (asyncOrder) {
    if (!store.durableReports) {
      return json({ error: "Durable order storage is unavailable." }, 503);
    }
    if (event.livemode !== (env.CHECKOUT_LIVEMODE !== "false") ||
        session.mode !== "payment" || session.payment_status !== "paid" || !isValidCheckoutAmount(session) ||
        !/^cs_(?:test|live)_[A-Za-z0-9_]+$/.test(session.id || "") ||
        !/^pi_[A-Za-z0-9_]+$/.test(session.payment_intent || "")) {
      return json({ received: true, ignored: true });
    }
    const paymentLinkId = event.livemode ? CANONICAL_PAYMENT_LINK_ID : env.SLOPCHECK_PAYMENT_LINK_ID;
    if (!paymentLinkId || session.payment_link !== paymentLinkId) {
      shareCheckout = session.metadata?.share_campaign === "assessment-share-v1" && !session.payment_link &&
        session.amount_total === SHARE_PRICE && await store.getStoredJson(shareCheckoutKey(session.id));
      if (!shareCheckout || shareCheckout.repository !== session.metadata.repo) {
        return json({ received: true, ignored: true });
      }
    }
  }
  if (asyncOrder ? await store.eventSeen(event.id) : !await store.claimEvent(event.id)) {
    return json({ received: true, duplicate: true, id: event.id });
  }

  const work = fulfilment
    .processCheckoutSession(session, { eventId: event.id, revision: shareCheckout?.revision })
    .then(async (result) => {
      if (asyncOrder && result?.ok && event.livemode === true) {
        const eventWork = emitPurchaseCompletedOnce({
          store,
          env,
          orderId: result.order.id,
          session,
          seed,
          offer: shareCheckout ? "share" : "payment_link",
        }).catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(eventWork);
        else await eventWork;
      }
      return result;
    })
    .catch((error) => {
      console.error("webhook fulfilment crashed", error && error.message);
      return null;
    });

  if (ctx && typeof ctx.waitUntil === "function" && env.ANALYSIS_MODE !== "async") {
    ctx.waitUntil(work);
    return json({ received: true, id: event.id });
  }

  const result = await work;
  if (asyncOrder && result?.order?.id !== session.id) return json({ error: "Order storage is temporarily unavailable." }, 503);
  if (asyncOrder) await store.claimEvent(event.id);
  return json({
    received: true,
    id: event.id,
    processed: result?.order?.status || "error",
  });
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

  const format = (url.searchParams.get("format") || "pdf").toLowerCase();
  if (format === "json") {
    const evidence = await store.getEvidence(orderId);
    if (!evidence) return json({ error: "No evidence file is stored for this order." }, 404);
    return new Response(evidence.bytes, {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="slopcheck-${orderId}-evidence.json"`,
        "Cache-Control": "private, max-age=300",
      },
    });
  }
  if (format === "md" || format === "markdown") {
    const backlog = typeof store.getBacklog === "function" ? await store.getBacklog(orderId) : null;
    if (!backlog) return json({ error: "No backlog is stored for this order." }, 404);
    return new Response(backlog.bytes, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="slopcheck-${orderId}-backlog.md"`,
        "Cache-Control": "private, max-age=300",
      },
    });
  }

  const report = await store.getReport(orderId);
  if (!report) return json({ error: "No report is stored for this order." }, 404);

  return new Response(report.bytes, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="slopcheck-${orderId}.pdf"`,
      "Cache-Control": "private, max-age=300",
    },
  });
}

async function handleInternalJobs(request, path, { env, store, fulfilment, now }) {
  if (!methodAllowed(request, ["POST"])) return json({ error: "Method not allowed." }, 405);
  if (!verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN)) {
    return json({ error: "Unauthorised runner token." }, 401);
  }

  const body = await readJsonBody(request);
  if (body === null) return json({ error: "Invalid JSON body." }, 400);

  if (path === "/internal/jobs/claim") {
    if (!body.workerId || typeof body.workerId !== "string") {
      return json({ error: "workerId is required." }, 400);
    }
    const job = await claimNextJob({
      store,
      workerId: body.workerId,
      supportedProfiles: Array.isArray(body.supportedProfiles) ? body.supportedProfiles : null,
      leaseSeconds: Number.isFinite(body.leaseSeconds) ? body.leaseSeconds : 300,
      now,
    });
    return json({ ok: true, job });
  }

  const match = path.match(/^\/internal\/jobs\/([A-Za-z0-9_.:-]+)\/(heartbeat|pin|complete|fail)$/);
  if (!match) return json({ error: "Unknown internal route." }, 404);
  const [, jobId, action] = match;

  if (action === "pin") {
    const result = await pinJobRevision({ store, jobId, workerId: body.workerId, revision: body.revision, now });
    return json(result, result.ok ? 200 : 409);
  }

  if (action === "heartbeat") {
    const res = await heartbeatJob({ store, jobId, workerId: body.workerId, now });
    return json(res, res.ok ? 200 : 409);
  }

  if (action === "complete") {
    const res = await fulfilment.completeOrderFromRunner({
      orderId: jobId,
      workerId: body.workerId || null,
      payload: body,
    });
    return json(res, res.ok ? 200 : res.status || 400);
  }

  const failRes = await fulfilment.failOrderFromRunner({
    orderId: jobId,
    workerId: body.workerId || null,
    code: body.code || "runner_failed",
    message: body.message || "Analysis job failed",
    retryable: body.retryable !== false,
  });
  return json(failRes, failRes.ok ? 200 : failRes.status || 400);
}

function handleHealth(env, store) {
  const deliveryWindow = resolveDeliveryWindow(env);
  return json({
    // Truthful health: without a durable report backend intake and webhook
    // handling fail closed (503), so ok must not report healthy.
    ok: !!store.durableReports,
    role: env.ASSETS ? "public" : "hooks",
    analysisMode: env.ANALYSIS_MODE === "async" ? "async" : "inline",
    deliveryWindow: { minMs: deliveryWindow.minMs, maxMs: deliveryWindow.maxMs, label: deliveryWindow.label },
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
      runnerAuthToken: !!env.RUNNER_AUTH_TOKEN,
    },
    storeDurable: store.durable,
    durableReports: !!store.durableReports,
  });
}

async function handleApiIntake(request, { store, now }) {
  if (!methodAllowed(request, ["POST"])) return json({ error: "Use POST for private intake." }, 405, { Allow: "POST" });
  if (!store.durableReports) return json({ error: "Intake storage is unavailable." }, 503);

  const contentType = request.headers.get("content-type") || "";
  let archiveBytes = null;
  let urls = [];
  let clarification = "";
  let tierId = "slopcheck";

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    if (!form) return json({ error: "Malformed form upload." }, 400);
    const metaRaw = form.get("metadata");
    if (typeof metaRaw === "string" && metaRaw.trim()) {
      try {
        const meta = JSON.parse(metaRaw);
        urls = Array.isArray(meta.urls) ? meta.urls.map((u) => String(u).trim()).filter(Boolean) : [];
        clarification = typeof meta.clarification === "string" ? meta.clarification.trim().slice(0, 1200) : "";
        if (typeof meta.tierId === "string") tierId = meta.tierId;
      } catch {
        return json({ error: "Invalid intake metadata JSON." }, 400);
      }
    }
    const file = form.get("archive");
    if (file && typeof file.arrayBuffer === "function") {
      if (file.size > MAX_INTAKE_BYTES) {
        return json({ error: `Archive exceeds the ${Math.round(MAX_INTAKE_BYTES / 1024 / 1024)} MB intake limit.` }, 413);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > MAX_INTAKE_BYTES) {
        return json({ error: `Archive exceeds the ${Math.round(MAX_INTAKE_BYTES / 1024 / 1024)} MB intake limit.` }, 413);
      }
      if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || (bytes[2] !== 0x03 && bytes[2] !== 0x05)) {
        return json({ error: "Uploaded intake archive must be a valid ZIP file." }, 400);
      }
      archiveBytes = bytes;
    }
  } else {
    const body = await readJsonBody(request);
    if (!body) return json({ error: "Invalid JSON intake payload." }, 400);
    urls = Array.isArray(body.urls) ? body.urls.map((u) => String(u).trim()).filter(Boolean) : [];
    clarification = typeof body.clarification === "string" ? body.clarification.trim().slice(0, 1200) : "";
    if (typeof body.tierId === "string") tierId = body.tierId;
  }

  if (!archiveBytes && urls.length === 0) {
    return json({ error: "Provide at least one repository URL or ZIP archive." }, 400);
  }
  if (urls.length > 10) {
    return json({ error: "A single SlopCheck assessment supports up to 10 repository URLs." }, 400);
  }

  // Server-side ZIP validation & multi-repo commercial eligibility guard
  if (archiveBytes) {
    try {
      const parsedZip = await parseZipArchive(archiveBytes, { maxCompressedBytes: MAX_INTAKE_BYTES });
      const detected = detectArchiveRepositories(parsedZip, "uploaded-archive");
      if (detected.groups.length > 1) {
        const repoSummaries = detected.groups.map((grp) => {
          const built = buildRepoTreeFromEntries({
            name: grp.name,
            paths: grp.paths,
            entries: grp.entries,
            limits: { maxFiles: 250, maxTotalBytes: 2 * 1024 * 1024 },
          });
          return { id: grp.id, name: grp.name, paths: built.paths, files: built.files };
        });
        const clarifications = {};
        if (clarification) {
          for (let i = 0; i < repoSummaries.length; i++) {
            for (let j = i + 1; j < repoSummaries.length; j++) {
              const pairKey = [repoSummaries[i].name, repoSummaries[j].name].sort().join("<->");
              clarifications[pairKey] = clarification;
            }
          }
        }
        const rel = analyseProjectRelationships(repoSummaries, { clarifications });
        const eligibility = evaluateCommercialEligibility(rel, { clarificationNote: clarification });
        if (!eligibility.eligible) {
          return json(
            {
              ok: false,
              code: eligibility.code,
              error: eligibility.reason,
              clusters: eligibility.clusters || rel.clusters,
              unrelatedRepos: eligibility.unrelatedRepos || rel.unrelatedRepos,
            },
            422
          );
        }
      }
    } catch (err) {
      if (err instanceof ZipSecurityError || /zip|archive|deflate|traversal|symlink/i.test(err?.message || "")) {
        return json({ ok: false, code: "invalid_zip", error: err.message }, 400);
      }
      return json({ ok: false, code: "invalid_zip", error: "Uploaded ZIP archive could not be parsed cleanly." }, 400);
    }
  }

  const intakeId = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  const createdAt = now().toISOString();
  const expiresAt = new Date(now().getTime() + INTAKE_TTL_MS).toISOString();
  await store.putIntake(intakeId, {
    archiveBytes,
    metadata: {
      intakeId,
      tierId,
      urls,
      clarification: clarification || null,
      hasArchive: Boolean(archiveBytes),
      archiveBytes: archiveBytes ? archiveBytes.length : 0,
      createdAt,
      expiresAt,
    },
  });

  return json({
    ok: true,
    intakeId,
    checkoutToken: `intake:${intakeId}`,
    expiresAt,
  });
}

async function handleInternalIntake(request, intakeId, { env, store }) {
  if (!verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN)) {
    return json({ error: "Unauthorised runner token." }, 401);
  }
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(intakeId)) {
    return json({ error: "Invalid intake identifier." }, 400);
  }
  if (request.method === "DELETE") {
    await store.deleteIntake(intakeId);
    return json({ ok: true, deleted: true });
  }
  if (request.method !== "GET") {
    return json({ error: "Method not allowed." }, 405);
  }
  const meta = await store.getIntakeMeta(intakeId);
  if (!meta) return json({ error: "Intake not found." }, 404);
  const url = new URL(request.url);
  if (url.searchParams.get("part") === "archive") {
    const archive = await store.getIntakeArchive(intakeId);
    if (!archive) return json({ error: "No archive stored for this intake." }, 404);
    return new Response(archive.bytes, {
      status: 200,
      headers: { "Content-Type": "application/zip", "Cache-Control": "no-store" },
    });
  }
  return json({ ok: true, metadata: meta });
}

async function handleUrlAssess(request, { env, fetchImpl, seed }) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method" }, 405, { Allow: "POST" });
  }
  const body = await readJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, code: "bad_json", error: "Send JSON with a url field." }, 400);
  }
  const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
  if (!rawUrl) {
    return json({ ok: false, code: "invalid_url", error: "Enter a public http:// or https:// website URL." }, 400);
  }

  if (env.LEADS) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const hourBucket = seed.toISOString().slice(0, 13);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`url:${hourBucket}:${ip}`));
    const rateKey = `urlrl:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    const count = Number(await env.LEADS.get(rateKey)) || 0;
    if (count >= 20) {
      return json({
        ok: false,
        code: "rate_limited",
        error: "Rate limit reached for URL surface checks (20 per hour). Try again shortly or use Local ZIP mode.",
      }, 429);
    }
    await env.LEADS.put(rateKey, String(count + 1), { expirationTtl: 3600 });
  }

  try {
    const result = await assessPublishedUrl(rawUrl, { fetchImpl });
    return json(result, 200);
  } catch (err) {
    if (err instanceof UrlSecurityError) {
      const status = err.code === "timeout" ? 504 : err.code === "fetch_failed" ? 502 : 400;
      return json({ ok: false, code: err.code, error: err.message }, status);
    }
    return json({ ok: false, code: "url_assess_failed", error: "Could not assess that published URL." }, 502);
  }
}

async function handleSitePreview(request, { env, fetchImpl, seed }) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method" }, 405, { Allow: "POST" });
  }
  const body = await readJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, code: "bad_json", error: "Send JSON with a url field." }, 400);
  }
  const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
  if (!rawUrl) {
    return json({ ok: false, code: "invalid_url", error: "Enter a public http:// or https:// website URL." }, 400);
  }

  if (env.LEADS) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const hourBucket = seed.toISOString().slice(0, 13);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`site:${hourBucket}:${ip}`));
    const rateKey = `siterl:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    const count = Number(await env.LEADS.get(rateKey)) || 0;
    if (count >= 30) {
      return json({
        ok: false,
        code: "rate_limited",
        error: "Rate limit reached for public page previews (30 per hour). Try again shortly or use Local ZIP mode.",
      }, 429);
    }
    await env.LEADS.put(rateKey, String(count + 1), { expirationTtl: 3600 });
  }

  try {
    const result = await fetchPublishedSiteSource(rawUrl, { fetchImpl });
    return json(result, 200);
  } catch (err) {
    if (err instanceof UrlSecurityError) {
      const status = err.code === "timeout" ? 504 : err.code === "fetch_failed" ? 502 : err.code === "not_html" ? 415 : 400;
      return json({ ok: false, code: err.code, error: err.message }, status);
    }
    return json({ ok: false, code: "site_preview_failed", error: "Could not read that public page." }, 502);
  }
}

const FEEDBACK_KINDS = new Set([
  "false_positive",
  "legitimate_exception",
  "unclear_advice",
  "missing_issue",
  "useful_fix",
]);

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(input)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function enforceDailyRateLimit(env, prefix, ip, seed, limit) {
  if (!env.LEADS) return { ok: true };
  const day = seed.toISOString().slice(0, 10);
  const hash = await sha256Hex(`${prefix}:${day}:${ip}`);
  const rateKey = `${prefix}:${hash}`;
  const count = Number(await env.LEADS.get(rateKey)) || 0;
  if (count >= limit) return { ok: false };
  await env.LEADS.put(rateKey, String(count + 1), { expirationTtl: 86400 });
  return { ok: true };
}

async function handleFeedback(request, { env, store, seed }) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method" }, 405, { Allow: "POST" });
  }
  const body = await readJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  // Never accept raw source files, archives, or embedded code payloads
  for (const forbidden of ["files", "source", "code", "content", "archive", "bytes"]) {
    if (Object.hasOwn(body, forbidden)) {
      return json({ ok: false, error: "raw_source_not_allowed" }, 400);
    }
  }

  const kind = typeof body.kind === "string" ? body.kind.trim() : "";
  const scope = body.scope === "report" ? "report" : "finding";
  const tier = body.tier === "paid" ? "paid" : "free";
  const ruleId = typeof body.ruleId === "string" ? body.ruleId.trim() : "";
  const ruleVersion = typeof body.ruleVersion === "string" ? body.ruleVersion.trim().slice(0, 40) : "1.0.0";
  const findingId = typeof body.findingId === "string" ? body.findingId.trim().slice(0, 64) : null;
  const revision = typeof body.revision === "string" ? body.revision.trim().slice(0, 64) : null;
  const evidenceRef = typeof body.evidenceRef === "string"
    ? redactSecret(body.evidenceRef.replace(/[\r\n]+/g, " ").trim()).slice(0, 160)
    : null;
  const note = typeof body.note === "string"
    ? redactSecret(body.note.trim()).slice(0, 500)
    : "";
  const orderId = tier === "paid" && typeof body.orderId === "string"
    ? body.orderId.trim().slice(0, 64)
    : null;

  if (!FEEDBACK_KINDS.has(kind)) {
    return json({ ok: false, error: "invalid_feedback_kind" }, 400);
  }
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(ruleId)) {
    return json({ ok: false, error: "invalid_rule_id" }, 400);
  }

  if (!env.LEADS && !store.durableReports) {
    return json({ ok: false, error: "not_configured" }, 503);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const rl = await enforceDailyRateLimit(env, "fbrl", ip, seed, 30);
  if (!rl.ok) return json({ ok: false, error: "rate_limited" }, 429);

  const feedbackId = crypto.randomUUID();
  const deleteToken = crypto.randomUUID().replace(/-/g, "");
  const deleteTokenHash = await sha256Hex(deleteToken);
  const createdAt = seed.toISOString();
  const day = createdAt.slice(0, 10);

  const record = {
    feedbackId,
    kind,
    scope,
    tier,
    ruleId,
    ruleVersion,
    findingId,
    revision,
    evidenceRef,
    note,
    orderId,
    triageStatus: "pending_review",
    createdAt,
    deleteTokenHash,
  };

  if (env.LEADS) {
    await env.LEADS.put(`feedback:${feedbackId}`, JSON.stringify(record), { expirationTtl: 90 * 86400 });
  }
  if (store.durableReports || !env.LEADS) {
    await store.putStoredJson(`feedback/${day}/${feedbackId}.json`, record);
    await store.putStoredJson(`feedback-index/${feedbackId}.json`, { key: `feedback/${day}/${feedbackId}.json`, deleteTokenHash });
  }

  return json({
    ok: true,
    stored: true,
    feedbackId,
    deleteToken,
    triageStatus: "pending_review",
  }, 200);
}

async function handleFeedbackDelete(request, feedbackId, { env, store }) {
  if (request.method !== "DELETE") {
    return json({ ok: false, error: "method" }, 405, { Allow: "DELETE" });
  }
  if (!/^[A-Za-z0-9-]{8,64}$/.test(feedbackId)) {
    return json({ ok: false, error: "invalid_id" }, 400);
  }
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : (request.headers.get("x-feedback-token") || "").trim();
  if (!token) return json({ ok: false, error: "missing_token" }, 401);
  const tokenHash = await sha256Hex(token);

  let found = false;
  if (env.LEADS) {
    const raw = await env.LEADS.get(`feedback:${feedbackId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!constantTimeEqual(parsed.deleteTokenHash || "", tokenHash)) {
        return json({ ok: false, error: "unauthorised" }, 403);
      }
      if (typeof env.LEADS.delete === "function") await env.LEADS.delete(`feedback:${feedbackId}`);
      else await env.LEADS.put(`feedback:${feedbackId}`, JSON.stringify({ deleted: true }), { expirationTtl: 60 });
      found = true;
    }
  }
  const idx = await store.getStoredJson(`feedback-index/${feedbackId}.json`);
  if (idx) {
    if (!constantTimeEqual(idx.deleteTokenHash || "", tokenHash)) {
      return json({ ok: false, error: "unauthorised" }, 403);
    }
    await store.deleteStored(idx.key);
    await store.deleteStored(`feedback-index/${feedbackId}.json`);
    found = true;
  }

  if (!found) return json({ ok: false, error: "not_found" }, 404);
  return json({ ok: true, deleted: true, feedbackId });
}

async function handleCorpusOptIn(request, { env, store, seed }) {
  if (request.method === "DELETE") {
    const url = new URL(request.url);
    const body = await readJsonBody(request);
    const rawRepo = url.searchParams.get("repo") || body?.repo || "";
    const commitSha = String(url.searchParams.get("sha") || body?.commitSha || "HEAD").trim();
    const auth = request.headers.get("authorization") || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : String(body?.withdrawalToken || "").trim();
    const parsed = parseRepo(String(rawRepo));
    if (!parsed || !/^(?:[a-f0-9]{7,40}|HEAD)$/i.test(commitSha)) {
      return json({ ok: false, error: "invalid_submission" }, 400);
    }
    if (!token) return json({ ok: false, error: "missing_token" }, 401);

    const dedupeKey = `${parsed.owner.toLowerCase()}/${parsed.repo.toLowerCase()}@${commitSha.toLowerCase()}`;
    const existing = (env.LEADS ? JSON.parse((await env.LEADS.get(`corpus:${dedupeKey}`)) || "null") : null)
      || await store.getStoredJson(`corpus/${dedupeKey}.json`);
    if (!existing) return json({ ok: false, error: "not_found" }, 404);

    const isRunner = verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN);
    const tokenHash = await sha256Hex(token);
    if (!isRunner && !constantTimeEqual(existing.withdrawalTokenHash || "", tokenHash)) {
      return json({ ok: false, error: "unauthorised" }, 403);
    }
    if (env.LEADS) {
      if (typeof env.LEADS.delete === "function") await env.LEADS.delete(`corpus:${dedupeKey}`);
      else await env.LEADS.put(`corpus:${dedupeKey}`, "", { expirationTtl: 60 });
    }
    await store.deleteStored(`corpus/${dedupeKey}.json`);
    return json({ ok: true, withdrawn: true, repository: `${parsed.owner}/${parsed.repo}`, commitSha });
  }

  if (request.method !== "POST") {
    return json({ ok: false, error: "method" }, 405, { Allow: "POST, DELETE" });
  }

  const body = await readJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  if (body.consent !== true) {
    return json({ ok: false, error: "consent_required" }, 400);
  }
  if (body.sourceKind && body.sourceKind !== "github") {
    return json({ ok: false, error: "public_github_only" }, 400);
  }
  for (const forbidden of ["files", "source", "code", "findings", "email", "archive"]) {
    if (Object.hasOwn(body, forbidden)) {
      return json({ ok: false, error: "minimised_metadata_only" }, 400);
    }
  }

  const parsed = parseRepo(String(body.repo || ""));
  const commitSha = String(body.commitSha || "").trim();
  if (!parsed) {
    return json({ ok: false, error: "invalid_repo" }, 400);
  }
  if (!/^(?:[a-f0-9]{7,40}|HEAD)$/i.test(commitSha)) {
    return json({ ok: false, error: "invalid_revision" }, 400);
  }

  if (!env.LEADS && !store.durableReports) {
    return json({ ok: false, error: "not_configured" }, 503);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const rl = await enforceDailyRateLimit(env, "corprl", ip, seed, 30);
  if (!rl.ok) return json({ ok: false, error: "rate_limited" }, 429);

  const canonicalRepo = `${parsed.owner}/${parsed.repo}`;
  const dedupeKey = `${parsed.owner.toLowerCase()}/${parsed.repo.toLowerCase()}@${commitSha.toLowerCase()}`;
  const existing = (env.LEADS ? JSON.parse((await env.LEADS.get(`corpus:${dedupeKey}`)) || "null") : null)
    || await store.getStoredJson(`corpus/${dedupeKey}.json`);
  if (existing && !existing.withdrawn) {
    return json({
      ok: true,
      duplicate: true,
      stored: false,
      repository: canonicalRepo,
      commitSha,
    }, 200);
  }

  const languages = Array.isArray(body.languages)
    ? body.languages.filter((l) => typeof l === "string").map((l) => l.trim().slice(0, 32)).filter(Boolean).slice(0, 10)
    : [];
  const appType = typeof body.appType === "string" ? body.appType.trim().slice(0, 64) : "software";
  const cov = body.coverageSummary && typeof body.coverageSummary === "object" ? body.coverageSummary : {};
  const coverageSummary = {
    inspectedFiles: Number.isFinite(cov.inspectedFiles) ? Math.max(0, Math.round(cov.inspectedFiles)) : 0,
    eligibleFiles: Number.isFinite(cov.eligibleFiles) ? Math.max(0, Math.round(cov.eligibleFiles)) : 0,
    truncated: Boolean(cov.truncated),
  };

  const withdrawalToken = crypto.randomUUID().replace(/-/g, "");
  const withdrawalTokenHash = await sha256Hex(withdrawalToken);
  const record = {
    id: crypto.randomUUID(),
    repository: canonicalRepo,
    url: `https://github.com/${canonicalRepo}`,
    commitSha,
    consent: true,
    consentedAt: seed.toISOString(),
    languages,
    appType,
    coverageSummary,
    reviewStatus: "queued_for_eligibility",
    withdrawalTokenHash,
  };

  if (env.LEADS) {
    await env.LEADS.put(`corpus:${dedupeKey}`, JSON.stringify(record), { expirationTtl: 180 * 86400 });
  }
  if (store.durableReports || !env.LEADS) {
    await store.putStoredJson(`corpus/${dedupeKey}.json`, record);
  }

  return json({
    ok: true,
    duplicate: false,
    stored: true,
    repository: canonicalRepo,
    commitSha,
    withdrawalToken,
  }, 200);
}

async function handleOpsStatus(request, { env, store }) {
  if (!methodAllowed(request, ["GET"])) return json({ error: "Method not allowed." }, 405);
  if (!verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN)) {
    return json({ error: "Unauthorised runner token." }, 401);
  }
  const orderKeys = await store.listKeys("orders/");
  const jobKeys = await store.listStoredKeys("jobs/");
  const scheduledKeys = await store.listStoredKeys("scheduled-deliveries/");
  const leadKeys = await store.listStoredKeys("leads/");
  const orders = [];
  for (const key of orderKeys.slice(-50)) {
    const rec = await store.getJson(key);
    if (!rec) continue;
    orders.push({
      id: rec.id,
      repository: rec.repository,
      status: rec.status,
      amount: rec.amount ?? null,
      currency: rec.currency ?? null,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      scheduledDeliveryAt: rec.scheduledDeliveryAt || null,
      deliveredAt: rec.deliveredAt || null,
      confirmationEmailSent: Boolean(rec.confirmationEmailSent),
      failureCode: rec.failureCode || null,
      refundId: rec.refundId || null,
      ticketCount: rec.tickets ?? null,
    });
  }
  orders.sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")));
  const countsByStatus = {};
  for (const o of orders) {
    countsByStatus[o.status || "unknown"] = (countsByStatus[o.status || "unknown"] || 0) + 1;
  }
  const recentOrders = orders.slice(0, 20);
  return json({
    ok: true,
    totalOrders: orderKeys.length,
    totalJobs: jobKeys.length,
    totalLeads: leadKeys.length,
    pendingScheduledDeliveries: scheduledKeys.length,
    countsByStatus,
    recentOrders,
  });
}

async function handleOpsLeads(request, { env, store }) {
  if (!methodAllowed(request, ["GET"])) return json({ error: "Method not allowed." }, 405);
  if (!verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN)) {
    return json({ error: "Unauthorised runner token." }, 401);
  }
  const keys = await store.listStoredKeys("leads/");
  const leads = [];
  for (const key of keys) {
    const record = await store.getStoredJson(key);
    if (record) leads.push(record);
  }
  leads.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return json({
    ok: true,
    totalLeads: keys.length,
    returnedLeads: leads.length,
    leads,
  });
}

async function cleanupExpiredLeads(store, now) {
  if (!store.durableReports) return 0;
  const keys = await store.listStoredKeys("leads/");
  let removed = 0;
  for (const key of keys) {
    const record = await store.getStoredJson(key);
    const created = Date.parse(record?.createdAt || "");
    if (!Number.isFinite(created) || now.getTime() - created > 30 * 86400 * 1000) {
      await store.deleteStored(key);
      removed += 1;
    }
  }
  return removed;
}

async function handleOpsDispatchDue(request, { env, fulfilment }) {
  if (!methodAllowed(request, ["POST"])) return json({ error: "Method not allowed." }, 405);
  if (!verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN)) {
    return json({ error: "Unauthorised runner token." }, 401);
  }
  const result = await fulfilment.dispatchDueDeliveries();
  return json(result, result.ok ? 200 : 502);
}

export function createApp({ fetchImpl = fetch, now = () => new Date(), logger = console } = {}) {
  return async function fetch(request, env = {}, ctx = null) {
    const seed = now();
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const store = createOrderStore(env);
    const fulfilment = createFulfilment({ env, fetchImpl, now, logger, store });

    if (isRemovedPath(path)) {
      return removedPageResponse(path);
    }

    if (path === "/api/intake") {
      return handleApiIntake(request, { store, now });
    }

    if (path === "/webhook/stripe") {
      return handleWebhook(request, { env, store, fulfilment, ctx, seed });
    }

    if (path === "/health") {
      return handleHealth(env, store);
    }

    if (path === "/api/assessment-activity") {
      if (request.method !== "GET") return json({ error: "Use GET." }, 405, { Allow: "GET" });
      const reportsGenerated = await readAssessmentActivity(store);
      return json({ reportsGenerated }, 200, { "Cache-Control": reportsGenerated === null ? "no-store" : "public, max-age=300" });
    }

    if (path === "/api/share-promotion") {
      return handleSharePromotion(request, { env, store, fetchImpl, seed });
    }

    if (path === "/api/lead") {
      return handleLead(request, { env, ctx, seed, fetchImpl, store });
    }

    if (path === "/api/url-assess") {
      return handleUrlAssess(request, { env, fetchImpl, seed });
    }

    if (path === "/api/site-preview") {
      return handleSitePreview(request, { env, fetchImpl, seed });
    }

    if (path === "/api/feedback") {
      return handleFeedback(request, { env, store, seed });
    }

    const fbDeleteMatch = path.match(/^\/api\/feedback\/([A-Za-z0-9-]+)$/);
    if (fbDeleteMatch) {
      return handleFeedbackDelete(request, fbDeleteMatch[1], { env, store });
    }

    if (path === "/api/corpus-optin") {
      return handleCorpusOptIn(request, { env, store, seed });
    }

    if (path === "/internal/ops/status") {
      return handleOpsStatus(request, { env, store });
    }

    if (path === "/internal/ops/leads") {
      return handleOpsLeads(request, { env, store });
    }

    if (path === "/internal/ops/dispatch-due") {
      return handleOpsDispatchDue(request, { env, fulfilment });
    }

    const intakeMatch = path.match(/^\/internal\/intake\/([A-Za-z0-9_-]+)$/);
    if (intakeMatch) {
      return handleInternalIntake(request, intakeMatch[1], { env, store });
    }

    if (path.startsWith("/internal/jobs/")) {
      return handleInternalJobs(request, path, { env, store, fulfilment, now });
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

export function createScheduledHandler({ fetchImpl = fetch, now = () => new Date(), logger = console } = {}) {
  return async function scheduled(_controller, env = {}) {
    const store = createOrderStore(env);
    const fulfilment = createFulfilment({ env, fetchImpl, now, logger, store });
    const scheduledAt = new Date(_controller?.scheduledTime ?? now());
    let reconciliation = null;
    // The hooks Worker runs on the "*/5 * * * *" cron in wrangler.hooks.jsonc;
    // the public and sandbox Workers use "* * * * *" and are excluded by the
    // ASSETS and CHECKOUT_LIVEMODE guards. Run reconciliation on every hooks tick.
    if (_controller?.cron && !env.ASSETS && env.CHECKOUT_LIVEMODE === "true") {
      try {
        reconciliation = await reconcilePaidSessions({
          env,
          store,
          fetchImpl,
          now,
          processSession: async (session) => {
            const result = await fulfilment.processCheckoutSession(session);
            if (result?.ok && result.order?.id === session.id) {
              await emitPurchaseCompletedOnce({
                store,
                env,
                orderId: result.order.id,
                session,
                seed: scheduledAt,
              }).catch(() => {});
            }
            return result;
          },
        });
        if (!reconciliation.ok) logger.warn("Stripe reconciliation incomplete", reconciliation.reason, reconciliation.httpStatus ?? null);
      } catch (error) {
        logger.warn("Stripe reconciliation failed", error?.message ?? null);
        reconciliation = { ok: false, reason: "reconciliation_failed" };
      }
      // Fall through: the hooks Worker owns the order lifecycle (webhook intake
      // and runner completion), so it must also dispatch due deliveries rather
      // than depending solely on the public Worker's separate cron.
    }
    const deliveries = await fulfilment.dispatchDueDeliveries();
    if (env.ASSETS && store.durableReports && scheduledAt.getUTCMinutes() === 7) {
      await refreshAssessmentActivity(store);
      await cleanupExpiredLeads(store, scheduledAt);
    }
    return reconciliation ? { ...deliveries, reconciliation } : deliveries;
  };
}

export default {
  fetch(request, env, ctx) {
    return createApp()(request, env, ctx);
  },
  scheduled(controller, env, ctx) {
    const work = createScheduledHandler()(controller, env).catch((err) => {
      console.error("scheduled dispatch error", err && err.message);
      return null;
    });
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
    return work;
  },
};
