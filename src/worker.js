/* Cloudflare Worker entry point.
 *
 * Routes:
 *   POST /webhook/stripe             Stripe checkout.session.completed
 *   GET  /report/:orderId            Signed expiring PDF/MD download
 *   GET  /health                     Binding presence, no secret values
 *   GET  /internal/ops/status        Authenticated read-only order/job status summary
 *   POST /internal/jobs/claim        Runner job lease claim (bearer auth)
 *   POST /internal/jobs/:id/heartbeat  Runner lease heartbeat (bearer auth)
 *   POST /internal/jobs/:id/complete Finalise report & deliver emails (bearer auth)
 *   POST /internal/jobs/:id/fail     Retry or refund failed job (bearer auth)
 *   everything else                  Static site via ASSETS binding
 */

import { createOrderStore } from "./orders/store.js";
import { createFulfilment, resolveDeliveryWindow } from "./fulfilment.js";
import { claimNextJob, heartbeatJob, pinJobRevision } from "./jobs/queue.js";
import { constantTimeEqual, describeFailure, verifyStripeSignature } from "./webhook/signature.js";
import { verifyDownload } from "./report/link.js";
import { extractZip } from "./repo/zip.js";
import { splitZipProjects } from "./repo/sources.js";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

/** An uploaded ZIP only exists until the runner has read it, or this long. */
export const UPLOAD_TTL_SECONDS = 30 * 60;
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

function newUploadId(now) {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(12)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${now.getTime().toString(36)}-${random}`;
}

function uploadCreatedAt(uploadId) {
  const prefix = String(uploadId || "").split("-")[0];
  const parsed = Number.parseInt(prefix, 36);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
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
  if (asyncOrder) {
    if (!store.durableReports || !env.RUNNER_AUTH_TOKEN || !env.RESEND_API_KEY || !env.STRIPE_SECRET_KEY ||
        !env.SLOPCHECK_PAYMENT_LINK_ID || !["true", "false"].includes(env.CHECKOUT_LIVEMODE)) {
      return json({ error: "Checkout attribution is not configured." }, 503);
    }
    if (session.payment_link !== env.SLOPCHECK_PAYMENT_LINK_ID || event.livemode !== (env.CHECKOUT_LIVEMODE === "true") ||
        session.mode !== "payment" || session.payment_status !== "paid" || session.currency !== "aud" ||
        session.amount_total !== 7900 || !/^cs_(?:test|live)_[A-Za-z0-9_]+$/.test(session.id || "") ||
        !/^pi_[A-Za-z0-9_]+$/.test(session.payment_intent || "")) {
      return json({ received: true, ignored: true });
    }
  }
  if (asyncOrder ? await store.eventSeen(event.id) : !await store.claimEvent(event.id)) {
    return json({ received: true, duplicate: true, id: event.id });
  }

  const work = fulfilment
    .processCheckoutSession(session, { eventId: event.id })
    .catch((error) => {
      console.error("webhook fulfilment crashed", error && error.message);
      return null;
    });

  if (ctx && typeof ctx.waitUntil === "function" && env.ANALYSIS_MODE !== "async") {
    ctx.waitUntil(work);
    return json({ received: true, id: event.id });
  }

  const result = await work;
  if (asyncOrder && !result) return json({ error: "Order storage is temporarily unavailable." }, 503);
  if (asyncOrder) await store.claimEvent(event.id);
  return json({
    received: true,
    id: event.id,
    processed: result ? result.order.status : "error",
  });
}

async function handleUpload(request, { env, store, now }) {
  if (!methodAllowed(request, ["POST"])) return json({ error: "Use POST to upload a ZIP file." }, 405, { Allow: "POST" });
  if (!store.durableReports) return json({ error: "Uploads are not configured on this deployment." }, 503);

  const declared = Number.parseInt(request.headers.get("content-length") || "0", 10);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    return json(
      { error: `The ZIP is larger than the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit. Export without node_modules or build output.` },
      413
    );
  }
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!/application\/(?:zip|x-zip-compressed|octet-stream)/.test(contentType)) {
    return json({ error: "Send the .zip file itself as the request body (Content-Type: application/zip)." }, 415);
  }

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0) return json({ error: "The upload was empty." }, 400);
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return json(
      { error: `The ZIP is larger than the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit. Export without node_modules or build output.` },
      413
    );
  }

  let tree;
  try {
    tree = await extractZip(bytes, env.REPO_LIMITS || {});
  } catch (error) {
    return json({ error: error && error.message ? error.message : "This file is not a usable ZIP archive." }, 400);
  }

  const projects = splitZipProjects(tree);
  if (projects.length === 0) {
    return json({ error: "The ZIP contains no project folders. Put each project in its own folder inside the ZIP." }, 400);
  }

  const uploadId = newUploadId(now());
  await store.putUpload(uploadId, bytes);
  const expiresAt = new Date(now().getTime() + UPLOAD_TTL_SECONDS * 1000).toISOString();
  return json({
    ok: true,
    uploadId,
    reference: `zip:${uploadId}`,
    expiresAt,
    files: tree.treeFiles,
    projects: projects.map((project) => ({
      name: project.name,
      files: project.tree.paths.length,
      readable: Object.keys(project.tree.files).length,
    })),
    rejected: tree.omissions && tree.omissions.rejected ? tree.omissions.rejected : 0,
  });
}

async function handleInternalSource(request, path, { env, store, now }) {
  if (!verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN)) {
    return json({ error: "Unauthorised runner token." }, 401);
  }
  const match = path.match(/^\/internal\/source\/([A-Za-z0-9_-]{12,80})(\/consumed)?$/);
  if (!match) return json({ error: "Unknown source route." }, 404);
  const [, uploadId, consumed] = match;

  if (consumed) {
    if (!methodAllowed(request, ["POST"])) return json({ error: "Method not allowed." }, 405);
    await store.deleteUpload(uploadId);
    return json({ ok: true, deleted: true });
  }

  if (!methodAllowed(request, ["GET"])) return json({ error: "Method not allowed." }, 405);
  const created = uploadCreatedAt(uploadId);
  if (!created || now().getTime() - created > UPLOAD_TTL_SECONDS * 1000) {
    await store.deleteUpload(uploadId).catch(() => {});
    return json({ error: "The uploaded archive has expired. Ask the buyer for the files again." }, 410);
  }
  const stored = await store.getUpload(uploadId);
  if (!stored?.bytes?.length) return json({ error: "The uploaded archive is no longer available." }, 404);
  return new Response(stored.bytes, {
    status: 200,
    headers: { "Content-Type": "application/zip", "Cache-Control": "no-store" },
  });
}

async function sweepExpiredUploads({ env, store, now }) {
  if (!env.REPORT_BUCKET) return { deleted: 0 };
  const keys = await store.listUploadKeys();
  let deleted = 0;
  for (const key of keys) {
    const uploadId = key.replace(/^uploads\//, "").replace(/\.zip$/, "");
    const created = uploadCreatedAt(uploadId);
    if (created && now().getTime() - created > UPLOAD_TTL_SECONDS * 1000) {
      await store.deleteUpload(uploadId);
      deleted++;
    }
  }
  return { deleted };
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
    ok: true,
    analysisMode: env.ANALYSIS_MODE === "async" ? "async" : "inline",
    deliveryWindow: { minMs: deliveryWindow.minMs, maxMs: deliveryWindow.maxMs, label: deliveryWindow.label },
    configured: {
      stripeWebhookSecret: !!env.STRIPE_WEBHOOK_SECRET,
      stripeSecretKey: !!env.STRIPE_SECRET_KEY,
      resendApiKey: !!env.RESEND_API_KEY,
      reportBucket: !!env.REPORT_BUCKET,
      orderKv: !!env.ORDERS,
      githubToken: !!env.GITHUB_TOKEN,
      signingKey: !!(env.REPORT_SIGNING_KEY || env.STRIPE_WEBHOOK_SECRET),
      runnerAuthToken: !!env.RUNNER_AUTH_TOKEN,
    },
    capabilities: {
      zipUploads: !!env.REPORT_BUCKET,
      multiProject: true,
      maxProjects: 4,
    },
    storeDurable: store.durable,
  });
}

async function handleOpsStatus(request, { env, store }) {
  if (!methodAllowed(request, ["GET"])) return json({ error: "Method not allowed." }, 405);
  if (!verifyRunnerAuth(request, env.RUNNER_AUTH_TOKEN)) {
    return json({ error: "Unauthorised runner token." }, 401);
  }
  const orderKeys = await store.listKeys("orders/");
  const jobKeys = await store.listStoredKeys("jobs/");
  const scheduledKeys = await store.listStoredKeys("scheduled-deliveries/");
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
  return json({
    ok: true,
    totalOrders: orderKeys.length,
    totalJobs: jobKeys.length,
    pendingScheduledDeliveries: scheduledKeys.length,
    countsByStatus,
    recentOrders: orders.slice(0, 20),
  });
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

    if (path === "/webhook/stripe") {
      return handleWebhook(request, { env, store, fulfilment, ctx, seed });
    }

    if (path === "/upload") {
      return handleUpload(request, { env, store, now });
    }

    if (path === "/health") {
      return handleHealth(env, store);
    }

    if (path === "/internal/ops/status") {
      return handleOpsStatus(request, { env, store });
    }

    if (path === "/internal/ops/dispatch-due") {
      return handleOpsDispatchDue(request, { env, fulfilment });
    }

    if (path.startsWith("/internal/source/")) {
      return handleInternalSource(request, path, { env, store, now });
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
    const swept = await sweepExpiredUploads({ env, store, now }).catch(() => ({ deleted: 0 }));
    if (swept.deleted > 0) logger.info && logger.info("expired uploads removed", swept);
    return fulfilment.dispatchDueDeliveries();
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
