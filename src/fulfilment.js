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
import { parseSourceRequest, composeProjectTree, splitZipProjects, sourceLabel, sanitiseProjectName } from "./repo/sources.js";
import { extractZip } from "./repo/zip.js";
import { buildReport, serialiseAssessment } from "./report/report.js";
import { renderReportPdf } from "./report/render.js";
import { buildDownloadUrl, signDownload } from "./report/link.js";
import { buildFailureEmail, buildOrderConfirmationEmail, buildReportEmail, sendEmail } from "./email/resend.js";
import { enqueueJob, completeJob, failJobAttempt, getJob, getJobRevision, ownsJobLease, deliveryKey } from "./jobs/queue.js";

export const LINK_TTL_SECONDS = 7 * 24 * 60 * 60;
const SCHEDULED_PREFIX = "scheduled-deliveries/";
const scheduledKey = (id) => `${SCHEDULED_PREFIX}${id}.json`;

/** Resolve configured delivery delay bounds (defaults to 30-90 minutes). */
export function resolveDeliveryWindow(env = {}) {
  const minSecRaw = env.DELIVERY_DELAY_MIN_SECONDS;
  const maxSecRaw = env.DELIVERY_DELAY_MAX_SECONDS;
  if (minSecRaw !== undefined && minSecRaw !== "" || maxSecRaw !== undefined && maxSecRaw !== "") {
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
  const minMin = minMinRaw !== undefined && minMinRaw !== "" ? Math.max(0, Number.parseFloat(minMinRaw) || 0) : 30;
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

/** Pull the repository URL and buyer email out of a Stripe checkout session. */
export function readSession(session) {
  const metadata = (session && session.metadata) || {};
  let raw = metadata.repo || metadata.repository || session.client_reference_id || "";

  const fields = Array.isArray(session && session.custom_fields) ? session.custom_fields : [];
  for (const field of fields) {
    const key = String((field && field.key) || "").toLowerCase();
    const value = field && field.text && field.text.value;
    if (value && (key.includes("repo") || key.includes("github") || key.includes("project") || key.includes("zip") || key.includes("upload"))) {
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

export function createFulfilment({ env = {}, fetchImpl = fetch, now = () => new Date(), logger = console, store, randomFn = null }) {
  const baseUrl = env.PUBLIC_BASE_URL || "https://slopcheck.axionventures.com.au";
  const signingSecret = env.REPORT_SIGNING_KEY || env.STRIPE_WEBHOOK_SECRET || "";

  async function finaliseArtifactsAndPrepareEmail(order, repo, report) {
    if (!order.email) throw new Error("The checkout session carried no buyer email address.");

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
      pdfFilename: `slopcheck-${repo.owner}-${repo.repo}.pdf`,
      backlogFilename: report.backlogMarkdown ? `slopcheck-${repo.owner}-${repo.repo}-backlog.md` : null,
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

    if (env.OPS_EMAIL) {
      sendEmail({
        apiKey: env.RESEND_API_KEY,
        to: env.OPS_EMAIL,
        subject: `Paid report delivered: ${report.meta.repository} (${order.id})`,
        text: `Repository: ${report.meta.repository}\nFindings: ${prepared.summary.findings}\nTickets: ${prepared.summary.tickets}\nAmount: ${order.amount || "unknown"} ${order.currency || ""}\nBuyer: ${order.email}\nOrder: ${order.id}`,
        fetchImpl,
      }).catch((error) => logger.warn && logger.warn("ops copy failed", error.message));
    }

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

      if (env.OPS_EMAIL) {
        sendEmail({
          apiKey: env.RESEND_API_KEY,
          to: env.OPS_EMAIL,
          subject: `Paid report delivered: ${rec.repository} (${orderId})`,
          text: `Repository: ${rec.repository}\nFindings: ${rec.opsSummary?.findings ?? 0}\nTickets: ${rec.opsSummary?.tickets ?? 0}\nAmount: ${order.amount || "unknown"} ${order.currency || ""}\nBuyer: ${order.email}\nOrder: ${orderId}\nScheduled: ${rec.scheduledDeliveryAt}`,
          fetchImpl,
        }).catch((error) => logger.warn && logger.warn("ops copy failed", error.message));
      }

      Object.assign(order, {
        status: "delivered",
        deliveredAt: now().toISOString(),
        failureReason: null,
        updatedAt: now().toISOString(),
      });
      await store.saveOrder(order);
      await store.deleteStored(key);
      logger.info && logger.info("scheduled delivery dispatched", { orderId, scheduledDeliveryAt: rec.scheduledDeliveryAt });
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

  async function loadSources(source) {
    if (source.kind === "repositories" && source.repos.length === 1) {
      const repo = source.repos[0];
      const compressed = await fetchRepository(
        { owner: repo.owner, repo: repo.repo, token: env.GITHUB_TOKEN, fetchImpl },
        env.REPO_LIMITS || {}
      );
      const tree = await extractTarGz(compressed, env.REPO_LIMITS || {});
      return {
        repo,
        tree,
        ref: "default branch",
        projects: null,
        duplicates: null,
        label: `${repo.owner}/${repo.repo}`,
      };
    }

    let projects;
    if (source.kind === "zip") {
      const stored = typeof store.getUpload === "function" ? await store.getUpload(source.uploadId) : null;
      if (!stored?.bytes?.length) {
        throw new RepoError(
          "upload_missing",
          "The uploaded ZIP is no longer available. Upload the projects again before paying."
        );
      }
      const flat = await extractZip(stored.bytes, env.REPO_LIMITS || {});
      projects = splitZipProjects(flat);
    } else {
      projects = [];
      for (const repo of source.repos) {
        const compressed = await fetchRepository(
          { owner: repo.owner, repo: repo.repo, token: env.GITHUB_TOKEN, fetchImpl },
          env.REPO_LIMITS || {}
        );
        const tree = await extractTarGz(compressed, env.REPO_LIMITS || {});
        projects.push({ name: sanitiseProjectName(`${repo.owner}-${repo.repo}`), tree });
      }
    }

    if (!projects.length) {
      throw new RepoError("empty_archive", "No project folders were found in the supplied source.");
    }

    const composed = composeProjectTree(projects);
    if (composed.tree.paths.length === 0) {
      throw new RepoError("empty_archive", "The supplied source contained no readable project files.");
    }

    const label = sourceLabel(source);
    return {
      repo: { owner: "combined", repo: sanitiseProjectName(label, "report") },
      tree: composed.tree,
      ref: projects.map((p) => p.tree.archiveSha256).filter(Boolean).slice(0, 1)[0] || "uploaded archive",
      projects: composed.projects,
      duplicates: composed.duplicates,
      label,
    };
  }

  async function deliver(order) {
    const source = parseSourceRequest(order.repository);
    if (!source) {
      throw new RepoError(
        "bad_repository",
        `The repository address provided at checkout ("${order.repository || "empty"}") is not a valid public GitHub repository URL.`
      );
    }
    if (source.kind === "invalid") throw new RepoError("bad_repository", source.reason);

    const loaded = await loadSources(source);
    const analysis = analyse({ meta: { truncated: loaded.tree.truncated, fullTree: true }, paths: loaded.tree.paths, files: loaded.tree.files });

    const report = buildReport({
      repo: loaded.repo,
      analysis,
      tree: loaded.tree,
      orderId: order.id,
      generatedAt: now(),
      ref: loaded.ref,
      projects: loaded.projects,
      duplicates: loaded.duplicates,
      projectLabel: loaded.label,
    });

    return finaliseAndEmail(order, loaded.repo, report);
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
    const source = parseSourceRequest(order.repository);
    if (!source || source.kind === "invalid") return { ok: false, status: 400, reason: "bad_repository" };
    const repo =
      source.kind === "repositories" && source.repos.length === 1
        ? source.repos[0]
        : { owner: "combined", repo: sanitiseProjectName(sourceLabel(source), "report") };
    const projectLabel = source.kind === "repositories" && source.repos.length === 1 ? null : sourceLabel(source);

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
      await store.createJson(key, { assessment, tree: payload.tree || null, projects: payload.projects || null, duplicates: payload.duplicates || null });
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
      projects: checkpoint.projects || null,
      duplicates: checkpoint.duplicates || null,
      projectLabel,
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
      await store.saveOrder(order);
      await completeJob({ store, jobId: orderId, workerId, now });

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
    const currentDate = now();
    const timestamp = currentDate.toISOString();
    const isAsync = env.ANALYSIS_MODE === "async";
    const schedule = isAsync ? computeScheduledDeliveryAt(currentDate, env, randomFn) : null;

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
      scheduledDeliveryAt: schedule ? schedule.scheduledDeliveryAt : null,
      deliveryWindow: schedule ? schedule.window.label : null,
      confirmationEmailSent: false,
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
      const source = parseSourceRequest(order.repository);
      if (!source) {
        return failOrderAndRefund(order, {
          code: "bad_repository",
          reason: `The repository address provided at checkout ("${order.repository || "empty"}") is not a valid public GitHub repository URL.`,
        });
      }
      if (source.kind === "invalid") {
        return failOrderAndRefund(order, { code: "bad_repository", reason: source.reason });
      }
      order.source = source.kind === "zip" ? { kind: "zip", uploadId: source.uploadId } : { kind: "repositories", repos: source.repos };
      await store.saveOrder(order);
      const job = await enqueueJob({ store, order, now });
      if (!order.confirmationEmailSent && order.email && env.RESEND_API_KEY) {
        const confirmMsg = buildOrderConfirmationEmail({
          repository: order.repository,
          orderId: order.id,
          deliveryWindowLabel: order.deliveryWindow || "30 to 90 minutes",
        });
        try {
          await sendEmail({
            apiKey: env.RESEND_API_KEY,
            idempotencyKey: `order-confirmation/${order.id}`,
            to: order.email,
            subject: confirmMsg.subject,
            text: confirmMsg.text,
            html: confirmMsg.html,
            fetchImpl,
          });
          order.confirmationEmailSent = true;
          order.confirmationEmailAt = now().toISOString();
        } catch (confirmErr) {
          order.confirmationEmailSent = false;
          order.confirmationEmailError = confirmErr && confirmErr.message ? confirmErr.message : "confirmation_failed";
          logger.warn && logger.warn("confirmation email failed", { orderId: order.id, error: order.confirmationEmailError });
        }
        await store.saveOrder(order);
      }
      logger.info && logger.info("job enqueued", { orderId: order.id, jobId: job.id, scheduledDeliveryAt: order.scheduledDeliveryAt });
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
