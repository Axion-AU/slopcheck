/* Fulfilment: one paid checkout in, one emailed PDF out.
 *
 * Called from the webhook route. Everything here is deterministic given the
 * repository content, the order id and the clock, so it can run under test with
 * a mocked fetch and an in-memory bucket.
 *
 * Failure policy, from the commercial model: the buyer is emailed within
 * minutes with what went wrong, the order is marked refundable, and a refund is
 * attempted automatically when a payment intent is present. No source code is
 * retained: only the PDF and a small order record are written.
 */

import { analyse } from "./analysis.js";
import { parseRepo } from "./analysis.js";
import { fetchRepository, extractTarGz, RepoError } from "./repo/tar.js";
import { buildReport } from "./report/report.js";
import { renderReportPdf } from "./report/render.js";
import { buildDownloadUrl, signDownload } from "./report/link.js";
import { buildFailureEmail, buildReportEmail, sendEmail } from "./email/resend.js";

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
  return "The repository could not be read or the report generator failed on its content.";
}

/**
 * @param {object} options
 * @param {object} options.env bindings
 * @param {Function} [options.fetchImpl]
 * @param {Function} [options.now] () => Date
 * @param {object} [options.logger]
 * @param {object} options.store from createOrderStore()
 */
export function createFulfilment({ env = {}, fetchImpl = fetch, now = () => new Date(), logger = console, store }) {
  const baseUrl = env.PUBLIC_BASE_URL || "https://shipreadiness.axionventures.com.au";
  const signingSecret = env.REPORT_SIGNING_KEY || env.STRIPE_WEBHOOK_SECRET || "";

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

    const pdf = renderReportPdf(report);
    const reportKey = await store.putReport(order.id, pdf);

    const expiresAt = Math.floor(now().getTime() / 1000) + LINK_TTL_SECONDS;
    const signature = await signDownload({ orderId: order.id, expiresAt, secret: signingSecret });
    const link = buildDownloadUrl({ baseUrl, orderId: order.id, expiresAt, signature });

    const message = buildReportEmail(report, {
      link,
      linkExpiresOn: new Date(expiresAt * 1000).toISOString().slice(0, 10),
    });

    if (!order.email) throw new Error("The checkout session carried no buyer email address.");

    await sendEmail({
      apiKey: env.RESEND_API_KEY,
      to: order.email,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: [{ filename: `shipreadiness-${repo.owner}-${repo.repo}.pdf`, bytes: pdf }],
      fetchImpl,
    });

    // Accounting copy. Failure here must not fail the order.
    if (env.OPS_EMAIL) {
      sendEmail({
        apiKey: env.RESEND_API_KEY,
        to: env.OPS_EMAIL,
        subject: `Paid report delivered: ${report.meta.repository} (${order.id})`,
        text: `Repository: ${report.meta.repository}\nScore: ${report.score}/100 ${report.grade.label}\nFindings: ${report.summary.totals.findings}\nAmount: ${order.amount || "unknown"} ${order.currency || ""}\nBuyer: ${order.email}\nOrder: ${order.id}`,
        fetchImpl,
      }).catch((error) => logger.warn("ops copy failed", error.message));
    }

    return {
      reportKey,
      downloadExpiresAt: expiresAt,
      score: report.score,
      findings: report.summary.totals.findings,
      pdfBytes: pdf.length,
    };
  }

  async function processCheckoutSession(session, { eventId = null } = {}) {
    const { rawRepo, email } = readSession(session);
    const id = orderIdFor(session);
    const timestamp = now().toISOString();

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
      status: "processing",
      storeDurable: store.durable,
    };
    await store.saveOrder(order);

    try {
      const result = await deliver(order);
      Object.assign(order, result, { status: "delivered", updatedAt: now().toISOString() });
      await store.saveOrder(order);
      logger.info && logger.info("order delivered", { orderId: order.id, repository: order.repository });
      return { ok: true, order };
    } catch (error) {
      const reason = plainReason(error);
      logger.error && logger.error("order failed", { orderId: order.id, reason, error: error.message });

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
        failureCode: error.code || "report_failed",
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
          // The refund still stands; this only affects whether the buyer was told.
          order.failureEmailSent = false;
          order.failureEmailError = emailError.message;
          logger.error && logger.error("failure email failed", { orderId: order.id, error: emailError.message });
        }
      }

      await store.saveOrder(order);
      return { ok: false, order, reason };
    }
  }

  return { processCheckoutSession, deliver };
}
