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
import { buildConfirmationEmail, buildFailureEmail, buildReportEmail, formatMoney, sendEmail } from "./email/resend.js";
import { enqueueJob, completeJob, failJobAttempt, getJob, getJobRevision, ownsJobLease, deliveryKey } from "./jobs/queue.js";

export const LINK_TTL_SECONDS = 7 * 24 * 60 * 60;
const SCHEDULED_PREFIX = "scheduled-deliveries/";
const scheduledKey = (id) => `${SCHEDULED_PREFIX}${id}.json`;

/** Resolve configured delivery delay bounds (defaults to 30-90 minutes).
 *  When CHECKOUT_LIVEMODE === "true", shortened test-second windows are ignored
 *  so sandbox delivery timings can never leak into production.
 */
export function resolveDeliveryWindow(env = {}) {
  const isLive = env.CHECKOUT_LIVEMODE === "true";
  const minSecRaw = env.DELIVERY_DELAY_MIN_SECONDS;
  const maxSecRaw = env.DELIVERY_DELAY_MAX_SECONDS;
  if (!isLive && ((minSecRaw !== undefined && minSecRaw !== "") || (maxSecRaw !== undefined && maxSecRaw !== ""))) {
    const minSec = Math.max(0, Number.parseFloat(minSecRaw ?? "0") || 0);
    const maxSec = Math.max(minSec, Number.parseFloat(maxSecRaw ?? String(minSec)) || 0);
    const label =
      maxSec === 0
        ? "under 1 minute"
        : minSec === maxSec
          ? `${minSec} second${minSec === 1 ? "" : "s"}`
          : `${minSec} to ${maxSec} seconds`;
    return { minMs: Math.round(minSec * 1000), maxMs: Math.round(maxSec * 1000), label };
  }

  const minMinRaw = env.DELIVERY_DELAY_MIN_MINUTES;
  const maxMinRaw = env.DELIVERY_DELAY_MAX_MINUTES;
  const parsedMin = minMinRaw !== undefined && minMinRaw !== "" ? Math.max(0, Number.parseFloat(minMinRaw) || 0) : 30;
  const minMin = isLive ? Math.max(30, parsedMin) : parsedMin;
  const maxMin = maxMinRaw !== undefined && maxMinRaw !== "" ? Math.max(minMin, Number.parseFloat(maxMinRaw) || 0) : Math.max(minMin, 90);
  const label =
    maxMin === 0
      ? "under 1 minute"
      : minMin === maxMin
        ? `${minMin} minute${minMin === 1 ? "" : "s"}`
        : `${minMin} to ${maxMin} minutes`;
  return { minMs: Math.round(minMin * 60_000), maxMs: Math.round(maxMin * 60_000), label };
}

/** Sample a uniform random timestamp inside the configured delivery window. */
export function computeScheduledDeliveryAt(confirmedAt, env = {}, randomFn = null) {
  const window = resolveDeliveryWindow(env);
  const u =
    typeof randomFn === "function"
      ? Math.min(1, Math.max(0, Number(randomFn()) || 0))
      : crypto.getRandomValues(new Uint32Array(1))[0] / 0x1_0000_0000;
  const delayMs = Math.round(window.minMs + u * (window.maxMs - window.minMs));
  const baseMs = confirmedAt instanceof Date ? confirmedAt.getTime() : Date.parse(confirmedAt || Date.now());
  return {
    scheduledDeliveryAt: new Date(baseMs + delayMs).toISOString(),
    delayMs,
    window,
  };
}

/** Parse submitted sources (single URL, multi-URL list, or intake:<id> token). */
export function parseSubmittedSources(rawInput) {
  const raw = typeof rawInput === "string" ? rawInput.trim() : "";
  if (!raw) return { raw: "", repositories: [], intakeId: null, invalidEntries: [] };

  const tokens = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let intakeId = null;
  const repositories = [];
  const invalidEntries = [];
  const seen = new Set();

  for (const tok of tokens) {
    const intakeMatch = tok.match(/^intake:([A-Za-z0-9_-]{8,64})$/i);
    if (intakeMatch) {
      intakeId = intakeMatch[1];
      continue;
    }
    const parsed = parseRepo(tok);
    if (parsed) {
      const slug = `${parsed.owner}/${parsed.repo}`;
      if (!seen.has(slug.toLowerCase())) {
        seen.add(slug.toLowerCase());
        repositories.push({ ...parsed, slug, url: `https://github.com/${slug}` });
      }
    } else {
      invalidEntries.push(tok);
    }
  }

  return { raw, repositories, intakeId, invalidEntries };
}

/** Pull the repository URL(s), optional intake token, clarification, and buyer email out of a Stripe checkout session. */
export function readSession(session) {
  const metadata = (session && session.metadata) || {};
  let raw = metadata.repo || metadata.repositories || metadata.repository || session?.client_reference_id || "";
  let intakeId = typeof metadata.intake_id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(metadata.intake_id)
    ? metadata.intake_id
    : null;
  let clarification = typeof metadata.clarification === "string" ? metadata.clarification.trim() : "";

  const fields = Array.isArray(session && session.custom_fields) ? session.custom_fields : [];
  for (const field of fields) {
    const key = String((field && field.key) || "").toLowerCase();
    const value = field && field.text && field.text.value;
    if (!value) continue;
    if (key.includes("repo") || key.includes("github") || key.includes("intake") || key.includes("source")) {
      raw = value;
    } else if (key.includes("clarif") || key.includes("note")) {
      clarification = String(value).trim();
    }
  }

  const parsed = parseSubmittedSources(raw);
  if (!intakeId && parsed.intakeId) intakeId = parsed.intakeId;
  const repositories = parsed.repositories.map((r) => r.url);

  const email =
    (session && session.customer_details && session.customer_details.email) ||
    (session && session.customer_email) ||
    metadata.email ||
    null;

  return {
    rawRepo: typeof raw === "string" ? raw.trim() : "",
    repositories,
    intakeId,
    clarification: clarification || null,
    invalidEntries: parsed.invalidEntries,
    email,
  };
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

export function createFulfilment({ env = {}, fetchImpl = fetch, now = () => new Date(), logger = console, store, randomFn = null }) {
  const baseUrl = env.PUBLIC_BASE_URL || "https://slopcheck.axionventures.com.au";
  const signingSecret = env.REPORT_SIGNING_KEY || env.STRIPE_WEBHOOK_SECRET || "";

  async function finaliseArtifactsAndPrepareEmail(order, repo, report) {
    if (!order.email) throw new Error("The checkout session carried no buyer email address.");

    const slugBase = repo && repo.owner && repo.repo
      ? `${repo.owner}-${repo.repo}`
      : String(report.meta?.repository || order.id || "system")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48) || "system";

    const pdf = renderReportPdf(report);
    const pdfHead = new TextDecoder("latin1").decode(pdf.subarray(0, 8));
    if (!pdf || pdf.length < 100 || !pdfHead.startsWith("%PDF-1.")) {
      throw new Error("Generated PDF report failed structural validation.");
    }
    const reportKey = await store.putReport(order.id, pdf);
    const backlogKey =
      typeof store.putBacklog === "function" && report.backlogMarkdown
        ? await store.putBacklog(order.id, report.backlogMarkdown)
        : null;

    const evidenceKey = report.adjudicated
      ? await store.putEvidence(order.id, serialiseAssessment(report))
      : null;
    const anchorMs = Math.max(Date.parse(order.scheduledDeliveryAt || order.createdAt), Date.parse(order.createdAt));
    const expiresAt = Math.floor(anchorMs / 1000) + LINK_TTL_SECONDS;
    const signature = await signDownload({ orderId: order.id, expiresAt, secret: signingSecret });
    const link = buildDownloadUrl({ baseUrl, orderId: order.id, expiresAt, signature });
    const backlogLink = `${link}&format=md`;

    const message = buildReportEmail(report, {
      link,
      backlogLink,
      evidenceLink: evidenceKey ? `${link}&format=json` : null,
      linkExpiresOn: new Date(expiresAt * 1000).toISOString().slice(0, 10),
    });

    return {
      pdf,
      message,
      pdfFilename: `slopcheck-${slugBase}.pdf`,
      backlogFilename: report.backlogMarkdown ? `slopcheck-${slugBase}-backlog.md` : null,
      summary: {
        reportKey,
        backlogKey,
        evidenceKey,
        downloadExpiresAt: expiresAt,
        score: report.score,
        findings: report.summary.totals.findings,
        tickets: report.backlog ? report.backlog.tickets.length : 0,
        pdfBytes: pdf.length,
      },
    };
  }

  // Persist only the confirmation fields onto a freshly loaded order record.
  // The runner can claim and complete the job while the confirmation send is
  // in flight; saving the pre-send in-memory order would overwrite its
  // status and completion fields with the stale snapshot.
  async function persistConfirmationFields(order, fields) {
    try {
      const updated = await store.updateOrder(order.id, (current) => {
        if (current.confirmationEmailSent && !fields.confirmationEmailSent) return null;
        Object.assign(current, fields);
        if (fields.confirmationEmailSent) delete current.confirmationEmailError;
        return current;
      });
      if (updated) Object.assign(order, updated);
    } catch (saveError) {
      logger.error && logger.error("confirmation persist failed", { orderId: order.id, error: saveError.message });
    }
  }

  // Async orders sit queued for the delivery window before the report email
  // arrives, so the buyer gets this confirmation at checkout instead of
  // silence. Inline mode delivers synchronously in the webhook request, so
  // the report email itself is the confirmation there. Best effort only: a
  // failed confirmation never blocks or refunds fulfilment, and the stored
  // flag (plus a stable Resend idempotency key) prevents duplicates on
  // Stripe webhook redelivery.
  async function sendConfirmationEmail(order) {
    if (order.confirmationEmailSent) return;
    if (!order.email) {
      logger.warn && logger.warn("confirmation email skipped: no buyer email", { orderId: order.id });
      return;
    }
    const slugs = (order.repositories || [])
      .map((url) => {
        const parsed = parseRepo(url);
        return parsed ? `${parsed.owner}/${parsed.repo}` : String(url);
      })
      .filter(Boolean);
    const parsedRepo = parseRepo(order.repository);
    const repository =
      slugs.join(", ") ||
      (order.intakeId ? "your uploaded archive" : parsedRepo ? `${parsedRepo.owner}/${parsedRepo.repo}` : "your repository");
    const message = buildConfirmationEmail({
      repository,
      amount: order.amount,
      currency: order.currency || "aud",
      deliveryWindow: order.deliveryWindow || resolveDeliveryWindow(env).label,
    });
    let confirmationTimer;
    try {
      const timeoutMs = Number(env.CONFIRMATION_EMAIL_TIMEOUT_MS || 10000);
      const controller = new AbortController();
      // A referenced timer, not AbortSignal.timeout: the latter's timer is
      // unref'd, so a short-lived runtime can drain the event loop before it fires.
      confirmationTimer = setTimeout(() => controller.abort(), timeoutMs);
      await sendEmail({
        apiKey: env.RESEND_API_KEY,
        idempotencyKey: `confirmation/${order.id}`,
        to: order.email,
        subject: message.subject,
        text: message.text,
        html: message.html,
        fetchImpl,
        signal: controller.signal,
      });
    } catch (emailError) {
      await persistConfirmationFields(order, { confirmationEmailError: emailError.message });
      logger.error && logger.error("confirmation email failed", { orderId: order.id, error: emailError.message });
      return;
    } finally {
      if (confirmationTimer) clearTimeout(confirmationTimer);
    }
    await persistConfirmationFields(order, {
      confirmationEmailSent: true,
      confirmationSentAt: now().toISOString(),
    });
    logger.info && logger.info("confirmation_email_sent", { event: "confirmation_email_sent", orderId: order.id });
  }

  async function finaliseAndEmail(order, repo, report) {
    const prepared = await finaliseArtifactsAndPrepareEmail(order, repo, report);
    const attachments = [
      { filename: prepared.pdfFilename, bytes: prepared.pdf, contentType: "application/pdf" },
    ];
    if (report.backlogMarkdown && prepared.backlogFilename) {
      attachments.push({
        filename: prepared.backlogFilename,
        bytes: new TextEncoder().encode(report.backlogMarkdown),
        contentType: "text/markdown",
      });
    }

    await sendEmail({
      apiKey: env.RESEND_API_KEY,
      idempotencyKey: `assessment/${order.id}`,
      to: order.email,
      subject: prepared.message.subject,
      text: prepared.message.text,
      html: prepared.message.html,
      attachments,
      fetchImpl,
    });

    logger.info && logger.info("report_delivered", {
      event: "report_delivered",
      orderId: order.id,
      repository: report.meta.repository,
      findings: prepared.summary.findings,
      tickets: prepared.summary.tickets,
      amountFormatted: formatMoney(order.amount, order.currency),
      mode: "inline",
    });

    return prepared.summary;
  }

  async function dispatchScheduledDelivery(orderId) {
    const key = scheduledKey(orderId);
    const record = await store.getVersionedJson(key);
    const rec = record?.value;
    if (!rec) return { ok: false, status: "missing" };

    const nowMs = now().getTime();
    if (rec.scheduledDeliveryAt && Date.parse(rec.scheduledDeliveryAt) > nowMs) {
      return { ok: false, status: "not_due", scheduledDeliveryAt: rec.scheduledDeliveryAt };
    }
    if (rec.status === "sending" && rec.leaseExpiresAt && Date.parse(rec.leaseExpiresAt) > nowMs) {
      return { ok: false, status: "in_flight" };
    }
    if ((rec.attempts || 0) >= 10) {
      return { ok: false, status: "exhausted" };
    }

    const claimed = await store.replaceJson(
      key,
      {
        ...rec,
        status: "sending",
        attempts: (rec.attempts || 0) + 1,
        leaseExpiresAt: new Date(nowMs + 60_000).toISOString(),
        updatedAt: now().toISOString(),
      },
      record.version
    );
    if (!claimed) return { ok: false, status: "contended" };

    const order = await store.getOrder(orderId);
    if (!order || order.status === "delivered" || order.status === "refunded") {
      await store.deleteStored(key);
      return { ok: true, status: "already_finalised" };
    }

    try {
      const pdfObj = await store.getReport(orderId);
      if (!pdfObj?.bytes?.length) throw new Error("Stored PDF deliverable missing from bucket.");
      const attachments = [
        { filename: rec.pdfFilename || `slopcheck-${orderId}.pdf`, bytes: pdfObj.bytes, contentType: "application/pdf" },
      ];
      if (rec.backlogFilename && typeof store.getBacklog === "function") {
        const mdObj = await store.getBacklog(orderId);
        if (mdObj?.bytes?.length) {
          attachments.push({ filename: rec.backlogFilename, bytes: mdObj.bytes, contentType: "text/markdown" });
        }
      }

      await sendEmail({
        apiKey: env.RESEND_API_KEY,
        idempotencyKey: `assessment/${orderId}`,
        to: order.email,
        subject: rec.subject,
        text: rec.text,
        html: rec.html,
        attachments,
        fetchImpl,
      });

      Object.assign(order, {
        status: "delivered",
        deliveredAt: now().toISOString(),
        failureReason: null,
        updatedAt: now().toISOString(),
      });
      await store.saveOrder(order);
      await store.deleteStored(key);
      logger.info && logger.info("report_delivered", {
        event: "report_delivered",
        orderId,
        repository: rec.repository,
        findings: rec.opsSummary?.findings ?? 0,
        tickets: rec.opsSummary?.tickets ?? 0,
        amountFormatted: formatMoney(order.amount, order.currency),
        scheduledDeliveryAt: rec.scheduledDeliveryAt,
        mode: "scheduled",
      });
      return { ok: true, status: "delivered", order };
    } catch (deliveryError) {
      const reason = deliveryError && deliveryError.message ? deliveryError.message : "delivery_failed";
      Object.assign(order, {
        status: "delivery_failed",
        failureReason: reason,
        updatedAt: now().toISOString(),
      });
      await store.saveOrder(order);

      const latest = await store.getVersionedJson(key);
      if (latest?.value) {
        await store.replaceJson(
          key,
          {
            ...latest.value,
            status: "pending",
            leaseExpiresAt: null,
            lastError: reason.slice(0, 400),
            updatedAt: now().toISOString(),
          },
          latest.version
        );
      }
      logger.error && logger.error("scheduled delivery failed", { orderId, error: reason });
      return { ok: false, status: "delivery_failed", reason, order };
    }
  }

  async function dispatchDueDeliveries() {
    const keys = await store.listStoredKeys(SCHEDULED_PREFIX);
    let dispatched = 0;
    let skipped = 0;
    let failed = 0;

    for (const key of keys) {
      const orderId = key.slice(SCHEDULED_PREFIX.length).replace(/\.json$/i, "");
      if (!orderId) continue;
      const res = await dispatchScheduledDelivery(orderId);
      if (res.ok && res.status === "delivered") dispatched++;
      else if (res.status === "delivery_failed") failed++;
      else skipped++;
    }
    return { ok: failed === 0, total: keys.length, dispatched, skipped, failed };
  }

  async function failOrderAndRefund(order, { reason, code = "report_failed" }) {
    logger.error && logger.error("order failed", { orderId: order.id, reason, code });
    if (order.intakeId && typeof store.deleteIntake === "function") {
      await store.deleteIntake(order.intakeId).catch(() => {});
    }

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
        reason,
        refunded,
        refundNote: note,
        amount: order.amount,
        currency: order.currency,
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

    logger.error && logger.error("order_failed", {
      event: "order_failed",
      orderId: order.id,
      code,
      refunded,
      refundId: order.refundId,
      amountFormatted: formatMoney(order.amount, order.currency),
      failureEmailSent: Boolean(order.failureEmailSent),
    });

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
    const parsedRepo = parseRepo(order.repository);
    const repo = parsedRepo || (order.intakeId || (order.repositories && order.repositories.length > 0)
      ? { owner: "system", repo: order.repositories?.length > 1 ? `${order.repositories.length}-repos` : (order.intakeId || order.id) }
      : null);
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
      const prepared = await finaliseArtifactsAndPrepareEmail(order, repo, report);
      const dueAt = order.scheduledDeliveryAt || now().toISOString();
      await store.createJson(scheduledKey(order.id), {
        orderId: order.id,
        repository: report.meta.repository,
        email: order.email,
        scheduledDeliveryAt: dueAt,
        status: "pending",
        leaseExpiresAt: null,
        attempts: 0,
        subject: prepared.message.subject,
        text: prepared.message.text,
        html: prepared.message.html,
        pdfFilename: prepared.pdfFilename,
        backlogFilename: prepared.backlogFilename,
        opsSummary: {
          findings: prepared.summary.findings,
          tickets: prepared.summary.tickets,
        },
        createdAt: now().toISOString(),
      });

      Object.assign(order, prepared.summary, {
        status: "ready_for_delivery",
        completedAt: now().toISOString(),
        updatedAt: now().toISOString(),
      });
      await store.updateOrder(orderId, (current) => {
        Object.assign(current, prepared.summary, {
          status: "ready_for_delivery",
          completedAt: order.completedAt,
          updatedAt: order.updatedAt,
        });
        return current;
      });
      await completeJob({ store, jobId: orderId, workerId, now });
      if (order.intakeId && typeof store.deleteIntake === "function") {
        await store.deleteIntake(order.intakeId).catch(() => {});
      }

      if (Date.parse(dueAt) <= now().getTime()) {
        const dispatchRes = await dispatchScheduledDelivery(order.id);
        if (!dispatchRes.ok && dispatchRes.status === "delivery_failed") {
          return { ok: false, status: 502, reason: dispatchRes.reason, order: dispatchRes.order };
        }
        return { ok: true, order: dispatchRes.order || order, result: prepared.summary };
      }

      return { ok: true, scheduled: true, order, result: prepared.summary };
    } catch (deliveryError) {
      order.status = "delivery_failed";
      order.failureReason = deliveryError && deliveryError.message ? deliveryError.message : "delivery_failed";
      order.updatedAt = now().toISOString();
      await store.updateOrder(order.id, (current) => {
        Object.assign(current, {
          status: "delivery_failed",
          failureReason: order.failureReason,
          updatedAt: order.updatedAt,
        });
        return current;
      });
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

  async function processCheckoutSession(session, { eventId = null, revision = null } = {}) {
    const { rawRepo, repositories, intakeId, clarification, invalidEntries, email } = readSession(session);
    const id = orderIdFor(session);
    const currentDate = now();
    const timestamp = currentDate.toISOString();
    const isAsync = env.ANALYSIS_MODE === "async";
    const schedule = isAsync ? computeScheduledDeliveryAt(currentDate, env, randomFn) : null;
    const subtotal = session && Number.isInteger(session.amount_subtotal)
      ? session.amount_subtotal
      : (session && Number.isFinite(session.amount_total) ? session.amount_total : null);
    const discount = session && Number.isInteger(session.total_details?.amount_discount)
      ? session.total_details.amount_discount
      : (subtotal !== null && session && Number.isFinite(session.amount_total) ? Math.max(0, subtotal - session.amount_total) : 0);

    const order = {
      id,
      eventId,
      revision,
      repository: rawRepo,
      repositories,
      intakeId,
      clarification,
      email,
      amount: session && Number.isFinite(session.amount_total) ? session.amount_total : null,
      amountSubtotal: subtotal,
      amountDiscount: discount,
      currency: session && session.currency ? session.currency : null,
      paymentIntent: (session && session.payment_intent) || null,
      createdAt: timestamp,
      updatedAt: timestamp,
      status: isAsync ? "queued" : "processing",
      scheduledDeliveryAt: schedule ? schedule.scheduledDeliveryAt : null,
      deliveryWindow: schedule ? schedule.window.label : null,
      confirmationEmailSent: false,
      storeDurable: store.durable,
    };
    if (isAsync) {
      if (!await store.createJson(`orders/${order.id}.json`, order)) {
        const existing = await store.getOrder(order.id);
        if (!existing) return { ok: false, reason: "existing_order_unreadable" };
        if (existing.status !== "queued") return { ok: true, order: existing };
        Object.assign(order, existing);
      }
    } else {
      await store.saveOrder(order);
    }

    if (isAsync) {
      let intakeMeta = null;
      if (order.intakeId && typeof store.getIntakeMeta === "function") {
        intakeMeta = await store.getIntakeMeta(order.intakeId);
        if (!intakeMeta) {
          return failOrderAndRefund(order, {
            code: "intake_missing",
            reason: `The uploaded private intake package ("${order.intakeId}") was not found or expired before assessment.`,
          });
        }
        if (Array.isArray(intakeMeta.urls) && intakeMeta.urls.length > 0 && order.repositories.length === 0) {
          order.repositories = intakeMeta.urls;
        }
        if (intakeMeta.clarification && !order.clarification) {
          order.clarification = intakeMeta.clarification;
        }
      }

      const hasValidSource = (order.repositories && order.repositories.length > 0) || Boolean(intakeMeta);
      if (!hasValidSource || invalidEntries.length > 0) {
        return failOrderAndRefund(order, {
          code: "bad_repository",
          reason: `The repository address provided at checkout ("${order.repository || "empty"}") is not a valid public GitHub repository URL or intake token.`,
        });
      }
      if ((order.repositories || []).length > 10) {
        return failOrderAndRefund(order, {
          code: "repository_limit_exceeded",
          reason: "A single SlopCheck system assessment supports up to 10 repositories.",
        });
      }
      const job = await enqueueJob({ store, order, now });
      if (!job) return { ok: false, reason: "job_unavailable" };
      await sendConfirmationEmail(order);
      logger.info && logger.info("order_queued", {
        event: "order_queued",
        orderId: order.id,
        jobId: job.id,
        repository: order.repository,
        repositories: order.repositories,
        amountFormatted: formatMoney(order.amount, order.currency),
        scheduledDeliveryAt: order.scheduledDeliveryAt,
        deliveryWindow: order.deliveryWindow,
      });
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
    dispatchScheduledDelivery,
    dispatchDueDeliveries,
  };
}
