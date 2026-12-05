/* Fulfilment: one paid checkout in, one emailed PDF + Markdown backlog out.
 *
 * Supports two execution modes controlled by env.ANALYSIS_MODE:
 *   - "inline" (default): runs static analysis inside the Worker directly
 *   - "async": enqueues a durable job in R2/KV for the isolated nexus-debian
 *     runner, then finalises delivery and emails when `/internal/jobs/:id/complete`
 *     posts normalised evidence and triage results.
 *
 * Failure policy stays identical across modes: unrecoverable failures trigger
 * automatic Stripe refund + explanatory buyer email; no source code is retained.
 */

import { analyse, parseRepo } from "./analysis.js";
import { fetchRepository, extractTarGz, RepoError } from "./repo/tar.js";
import { buildReport, serialiseAssessment } from "./report/report.js";
import { renderReportPdf } from "./report/render.js";
import { buildDownloadUrl, signDownload } from "./report/link.js";
import { buildFailureEmail, buildReportEmail, sendEmail } from "./email/resend.js";
import { enqueueJob, completeJob, failJobAttempt, getJob, getJobRevision, ownsJobLease, deliveryKey } from "./jobs/queue.js";

export const LINK_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Pull the repository URL and buyer email out of a Stripe checkout session. */
export function readSession(session) {
  const metadata = (session && session.metadata) || {};
  let raw = metadata.repo || metadata.repository || session.client_reference_id || "";

  const fields = Array.isArray(session && session.custom_fields) ? session.custom_fields : [];
  for (const field of fields) {
    const key = String((field && field.key) || "").toLowerCase();
    const value = field && field.text && field.text.value;
    if (value && (key.includes("repo") || key.includes("github"))) {
      raw = value;
      break;
    }
  }

  const email =
    (session && session.customer_details && session.customer_details.email) ||
    (session && session.customer_email) ||
    metadata.email ||
    null;

  return { rawRepo: typeof raw === "string" ? raw.trim() : "", email };
}

function orderIdFor(session) {
  return (session && (session.id || session.payment_intent)) || `order_${Date.now()}`;
}

/** Refund a payment intent. Best effort: the order stays refundable regardless. */
export async function refundPayment({ paymentIntent, apiKey, amount, fetchImpl = fetch }) {
  if (!apiKey) return { ok: false, reason: "no_key" };
  if (!paymentIntent) return { ok: false, reason: "no_payment_intent" };

  const form = new URLSearchParams({ payment_intent: paymentIntent });
  if (Number.isFinite(amount) && amount > 0) form.set("amount", String(amount));

  try {
    const response = await fetchImpl("https://api.stripe.com/v1/refunds", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": `assessment-refund/${paymentIntent}`,
      },
      body: form.toString(),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      return { ok: false, reason: `stripe_${response.status}`, detail: detail.slice(0, 200) };
    }
    const refund = await response.json().catch(() => ({}));
    return { ok: true, refundId: refund.id || null };
  } catch (error) {
    return { ok: false, reason: "network", detail: error.message };
  }
}

function plainReason(error) {
  if (error instanceof RepoError) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "The repository could not be read or the report generator failed on its content.";
}

export function createFulfilment({ env = {}, fetchImpl = fetch, now = () => new Date(), logger = console, store }) {
  const baseUrl = env.PUBLIC_BASE_URL || "https://slopcheck.axionventures.com.au";
  const signingSecret = env.REPORT_SIGNING_KEY || env.STRIPE_WEBHOOK_SECRET || "";

  async function finaliseAndEmail(order, repo, report) {
    if (!order.email) throw new Error("The checkout session carried no buyer email address.");

    const pdf = renderReportPdf(report);
    const reportKey = await store.putReport(order.id, pdf);
    const backlogKey =
      typeof store.putBacklog === "function" && report.backlogMarkdown
        ? await store.putBacklog(order.id, report.backlogMarkdown)
        : null;

    const evidenceKey = report.adjudicated
      ? await store.putEvidence(order.id, serialiseAssessment(report))
      : null;
    const expiresAt = Math.floor(Date.parse(order.createdAt) / 1000) + LINK_TTL_SECONDS;
    const signature = await signDownload({ orderId: order.id, expiresAt, secret: signingSecret });
    const link = buildDownloadUrl({ baseUrl, orderId: order.id, expiresAt, signature });
    const backlogLink = `${link}&format=md`;

    const message = buildReportEmail(report, {
      link,
      backlogLink,
      evidenceLink: evidenceKey ? `${link}&format=json` : null,
      linkExpiresOn: new Date(expiresAt * 1000).toISOString().slice(0, 10),
    });

    const attachments = [
      { filename: `slopcheck-${repo.owner}-${repo.repo}.pdf`, bytes: pdf, contentType: "application/pdf" },
    ];
    if (report.backlogMarkdown) {
      attachments.push({
        filename: `slopcheck-${repo.owner}-${repo.repo}-backlog.md`,
        bytes: new TextEncoder().encode(report.backlogMarkdown),
        contentType: "text/markdown",
      });
    }

    await sendEmail({
      apiKey: env.RESEND_API_KEY,
      idempotencyKey: `assessment/${order.id}`,
      to: order.email,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments,
      fetchImpl,
    });

    if (env.OPS_EMAIL) {
      sendEmail({
        apiKey: env.RESEND_API_KEY,
        to: env.OPS_EMAIL,
        subject: `Paid report delivered: ${report.meta.repository} (${order.id})`,
        text: `Repository: ${report.meta.repository}\nFindings: ${report.summary.totals.findings}\nTickets: ${report.backlog ? report.backlog.tickets.length : 0}\nAmount: ${order.amount || "unknown"} ${order.currency || ""}\nBuyer: ${order.email}\nOrder: ${order.id}`,
        fetchImpl,
      }).catch((error) => logger.warn && logger.warn("ops copy failed", error.message));
    }

    return {
      reportKey,
      backlogKey,
      evidenceKey,
      downloadExpiresAt: expiresAt,
      score: report.score,
      findings: report.summary.totals.findings,
      tickets: report.backlog ? report.backlog.tickets.length : 0,
      pdfBytes: pdf.length,
    };
  }

  async function failOrderAndRefund(order, { reason, code = "report_failed" }) {
    logger.error && logger.error("order failed", { orderId: order.id, reason, code });

    const refund = await refundPayment({
      paymentIntent: order.paymentIntent,
      apiKey: env.STRIPE_SECRET_KEY,
      amount: order.amount,
      fetchImpl,
    });

    const refunded = refund.ok === true;
    const note = refunded
      ? null
      : refund.reason === "no_key"
      ? "The refund will be issued by Axion Ventures directly."
      : "The refund will be issued manually and confirmed by email.";

    Object.assign(order, {
      status: refunded ? "refunded" : "refund_pending",
      failureReason: reason,
      failureCode: code,
      refundId: refund.ok ? refund.refundId : null,
      refundError: refund.ok ? null : `${refund.reason}${refund.detail ? `: ${refund.detail}` : ""}`,
      updatedAt: now().toISOString(),
    });

    if (order.email) {
      const message = buildFailureEmail({
        repository: order.repository || "your repository",
        orderId: order.id,
        reason,
        refunded,
        refundNote: note,
      });
      try {
        await sendEmail({
          apiKey: env.RESEND_API_KEY,
          to: order.email,
          subject: message.subject,
          text: message.text,
          html: message.html,
          fetchImpl,
        });
        order.failureEmailSent = true;
      } catch (emailError) {
        order.failureEmailSent = false;
        order.failureEmailError = emailError.message;
        logger.error && logger.error("failure email failed", { orderId: order.id, error: emailError.message });
      }
    }

    await store.saveOrder(order);
    return { ok: false, order, reason };
  }

  async function deliver(order) {
    const repo = parseRepo(order.repository);
    if (!repo) {
      throw new RepoError(
        "bad_repository",
        `The repository address provided at checkout ("${order.repository || "empty"}") is not a valid public GitHub repository URL.`
      );
    }

    const compressed = await fetchRepository(
      { owner: repo.owner, repo: repo.repo, token: env.GITHUB_TOKEN, fetchImpl },
      env.REPO_LIMITS || {}
    );
    const tree = await extractTarGz(compressed, env.REPO_LIMITS || {});
    const analysis = analyse({ meta: { truncated: tree.truncated, fullTree: true }, paths: tree.paths, files: tree.files });

    const report = buildReport({
      repo,
      analysis,
      tree,
      orderId: order.id,
      generatedAt: now(),
      ref: "default branch",
    });

    return finaliseAndEmail(order, repo, report);
  }

  async function completeOrderFromRunner({ orderId, workerId = null, payload }) {
    const order = await store.getOrder(orderId);
    if (!order) return { ok: false, status: 404, reason: "order_not_found" };
    if (order.status === "delivered") {
      await completeJob({ store, jobId: orderId, workerId, now });
      return { ok: true, alreadyDelivered: true, order };
    }

    const job = await getJob(store, orderId);
    if (!ownsJobLease(job, workerId, now)) return { ok: false, status: 409, reason: "lease_lost" };
    const repo = parseRepo(order.repository);
    if (!repo) return { ok: false, status: 400, reason: "bad_repository" };

    const key = deliveryKey(orderId);
    let checkpoint = await store.getStoredJson(key);
    if (!checkpoint) {
      const assessment = payload?.assessment;
      if (!assessment?.profile || !assessment.triaged) {
        return { ok: false, status: 400, reason: "invalid_assessment_payload" };
      }
      const revision = await getJobRevision(store, orderId);
      if (revision && assessment.commitSha !== revision) {
        return { ok: false, status: 409, reason: "revision_mismatch" };
      }
      await store.createJson(key, { assessment, tree: payload.tree || null });
      checkpoint = await store.getStoredJson(key);
    }
    const { assessment } = checkpoint;
    const treeSummary = checkpoint.tree || { paths: Object.keys(assessment.profile.fileRoles || {}), files: {} };
    const coveragePaths = Number.isFinite(treeSummary.treeFiles) ? treeSummary.treeFiles : (treeSummary.paths || []).length;
    const analysedCount = Number.isFinite(treeSummary.analysedFiles) ? treeSummary.analysedFiles : coveragePaths;

    const syntheticTree = {
      paths: Array.isArray(treeSummary.paths) ? treeSummary.paths : Object.keys(assessment.profile.fileRoles || {}),
      files: treeSummary.files || {},
      treeFiles: coveragePaths,
      analysedFiles: analysedCount,
      omissions: treeSummary.omissions,
      snapshot: treeSummary.snapshot,
      truncated: Boolean(treeSummary.truncated),
      bytesRead: Number(treeSummary.bytesRead || 0),
    };

    const report = buildReport({
      repo,
      tree: syntheticTree,
      orderId: order.id,
      generatedAt: new Date(order.createdAt),
      ref: (assessment && assessment.commitSha) || "default branch",
      assessment,
    });

    try {
      const result = await finaliseAndEmail(order, repo, report);
      Object.assign(order, result, { status: "delivered", updatedAt: now().toISOString() });
      await store.saveOrder(order);
      await completeJob({ store, jobId: orderId, workerId, now });
      return { ok: true, order, result };
    } catch (deliveryError) {
      // Artefacts may already be saved; mark delivery error so retryable re-attempt does not lose order
      order.status = "delivery_failed";
      order.failureReason = deliveryError && deliveryError.message ? deliveryError.message : "delivery_failed";
      order.updatedAt = now().toISOString();
      await store.saveOrder(order);
      return { ok: false, status: 502, reason: order.failureReason, order };
    }
  }

  async function failOrderFromRunner({ orderId, workerId = null, code = "runner_failed", message = "Analysis failed", retryable = true }) {
    const order = await store.getOrder(orderId);
    if (!order) return { ok: false, status: 404, reason: "order_not_found" };

    const res = await failJobAttempt({ store, jobId: orderId, workerId, code, message, retryable, now });
    if (!res.ok) return { ok: false, status: 409, reason: res.reason };

    if (res.exhausted) {
      await failOrderAndRefund(order, { reason: message, code });
    } else {
      order.status = "retrying";
      order.lastError = message;
      order.updatedAt = now().toISOString();
      await store.saveOrder(order);
    }
    return { ok: true, job: res.job, exhausted: res.exhausted, order };
  }

  async function processCheckoutSession(session, { eventId = null } = {}) {
    const { rawRepo, email } = readSession(session);
    const id = orderIdFor(session);
    const timestamp = now().toISOString();
    const isAsync = env.ANALYSIS_MODE === "async";

    const order = {
      id,
      eventId,
      repository: rawRepo,
      email,
      amount: session && Number.isFinite(session.amount_total) ? session.amount_total : null,
      currency: session && session.currency ? session.currency : null,
      paymentIntent: (session && session.payment_intent) || null,
      createdAt: timestamp,
      updatedAt: timestamp,
      status: isAsync ? "queued" : "processing",
      storeDurable: store.durable,
    };
    if (isAsync) {
      if (!await store.createJson(`orders/${order.id}.json`, order)) {
        const existing = await store.getOrder(order.id);
        if (existing.status !== "queued") return { ok: true, order: existing };
        Object.assign(order, existing);
      }
    } else {
      await store.saveOrder(order);
    }

    if (isAsync) {
      const repo = parseRepo(order.repository);
      if (!repo) {
        return failOrderAndRefund(order, {
          code: "bad_repository",
          reason: `The repository address provided at checkout ("${order.repository || "empty"}") is not a valid public GitHub repository URL.`,
        });
      }
      const job = await enqueueJob({ store, order, now });
      logger.info && logger.info("job enqueued", { orderId: order.id, jobId: job.id });
      return { ok: true, queued: true, order, job };
    }

    try {
      const result = await deliver(order);
      Object.assign(order, result, { status: "delivered", updatedAt: now().toISOString() });
      await store.saveOrder(order);
      logger.info && logger.info("order delivered", { orderId: order.id, repository: order.repository });
      return { ok: true, order };
    } catch (error) {
      return failOrderAndRefund(order, {
        reason: plainReason(error),
        code: error.code || "report_failed",
      });
    }
  }

  return {
    processCheckoutSession,
    deliver,
    completeOrderFromRunner,
    failOrderFromRunner,
  };
}
