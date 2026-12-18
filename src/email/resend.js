/* Resend email delivery and the three customer messages the fulfilment path sends:
 *   1. Order confirmation email (queued async orders: payment received, delivery window)
 *   2. Report delivery email (PDF + Markdown backlog attached + signed links)
 *   3. Assessment failure email (clear reason + Stripe refund status)
 *
 * Payment receipts and refund receipts are delegated to Stripe.
 * Copy rules, same as the site: no claim that the code is secure or safe, no
 * apology theatre, no internal session IDs, and clear next steps.
 */

const RESEND_ENDPOINT = "https://api.resend.com/emails";
export const DEFAULT_FROM = "Slopcheck <reports@mail.axionventures.com.au>";
export const REPLY_TO = "reports@axionventures.com.au";

export class EmailError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "EmailError";
    this.status = status;
  }
}

function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * @param {object} input
 * @param {string} input.apiKey
 * @param {string} input.to
 * @param {string} input.subject
 * @param {string} input.text
 * @param {string} [input.html]
 * @param {Array<{filename: string, bytes: Uint8Array, contentType?: string}>} [input.attachments]
 * @param {Function} [input.fetchImpl]
 * @param {AbortSignal} [input.signal] bounds the request so a stalled provider cannot hold the caller
 */
export async function sendEmail({
  apiKey,
  to,
  subject,
  text,
  html,
  attachments = [],
  idempotencyKey,
  from = DEFAULT_FROM,
  fetchImpl = fetch,
  signal,
}) {
  if (!apiKey) throw new EmailError("RESEND_API_KEY is not configured", 0);
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
    throw new EmailError(`Cannot send to an invalid address: ${to || "(empty)"}`, 0);
  }

  const body = {
    from,
    to: [to],
    subject,
    text,
    reply_to: REPLY_TO,
  };
  if (html) body.html = html;
  if (attachments.length) {
    body.attachments = attachments.map((file) => ({
      filename: file.filename,
      content: toBase64(file.bytes),
      content_type: file.contentType || "application/pdf",
    }));
  }

  let response;
  try {
    response = await fetchImpl(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    throw new EmailError(`Resend request failed: ${error.message}`, 0);
  }

  if (!response.ok) {
    let detail = "";
    try {
      const payload = await response.json();
      detail = payload && payload.message ? `: ${payload.message}` : "";
    } catch {
      // A non-JSON error body tells us nothing useful; the status is enough.
    }
    throw new EmailError(`Resend returned ${response.status}${detail}`, response.status);
  }

  return response.json().catch(() => ({}));
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function paragraph(text) {
  return `<p style="margin:0 0 14px;font:15px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#2a3038">${escapeHtml(
    text
  )}</p>`;
}

function htmlShell(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;padding:28px;background:#f4f6f8">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e7ec;border-radius:10px;padding:28px">
    <div style="font:600 11px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;color:#0f6f63;margin-bottom:18px">SLOPCHECK</div>
    <h1 style="margin:0 0 16px;font:600 21px/1.3 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0b1015">${escapeHtml(
      title
    )}</h1>
    ${bodyHtml}
    <p style="margin:22px 0 0;padding-top:16px;border-top:1px solid #e6ebef;font:12px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#6b7785">
      Slopcheck is a heuristic review of source text. It is not a security audit, a penetration test, or professional advice.
    </p>
  </div>
</body></html>`;
}

/** Format minor currency units cleanly for customer copy (e.g. 3950, "aud" -> "A$39.50"). */
export function formatMoney(amountMinor, currency = "aud") {
  if (typeof amountMinor !== "number" || !Number.isFinite(amountMinor)) return null;
  const major = (amountMinor / 100).toFixed(2);
  const cur = String(currency || "aud").trim().toLowerCase();
  if (cur === "aud") return `A$${major}`;
  if (cur === "usd") return `US$${major}`;
  if (cur === "gbp") return `£${major}`;
  if (cur === "eur") return `€${major}`;
  return `${cur.toUpperCase()} ${major}`;
}

/** The delivery email: PDF + Markdown backlog attached and signed links as fallback. */
export function buildReportEmail(report, { link, backlogLink, evidenceLink, linkExpiresOn }) {
  const repository = report?.meta?.repository || "your repository";
  const mdLink = backlogLink || (link ? `${link}&format=md` : null);

  if (report.adjudicated) {
    const first = report.executive?.first;
    const next = first ? `${first.title}. ${first.action}` : "Read the executive summary and backlog first.";
    const counts = report.adjudicated.counts || {};
    const ticketsCount = report.backlog && Array.isArray(report.backlog.tickets) ? report.backlog.tickets.length : 0;
    const summaryLine = `${report.adjudicated.verdictLabel || "Assessment complete"}${ticketsCount ? ` across ${ticketsCount} prioritised ticket${ticketsCount === 1 ? "" : "s"}` : ""}${Number.isFinite(counts.fixNow) ? ` (${counts.fixNow} fix-first, ${counts.investigate || 0} to verify)` : ""}.`;
    const primaryDownloads = [
      ["Download PDF assessment", link, true],
      ["Download Markdown backlog", mdLink, false],
    ].filter(([, url]) => url);

    const text = [
      `Your SlopCheck assessment for ${repository} is ready.`,
      ``,
      summaryLine,
      `Next step: ${next}`,
      ``,
      `Your PDF assessment and prioritised Markdown backlog are attached. You can also download all deliverables until ${linkExpiresOn}:`,
      link ? `PDF assessment: ${link}` : null,
      mdLink ? `Markdown backlog: ${mdLink}` : null,
      evidenceLink ? `Technical evidence (JSON): ${evidenceLink}` : null,
      ``,
      `After working through the first backlog items, run a fresh scan on the updated source and compare the findings and coverage: https://slopcheck.axionventures.com.au/`,
      `Source code and any temporary intake files were discarded after generating this report.`,
      `Questions? Reply directly to this email.`,
    ]
      .filter((line) => line !== null)
      .join("\n");

    const html = htmlShell(
      `Your assessment for ${repository}`,
      [
        paragraph(`Your SlopCheck assessment is attached as a PDF report and prioritised Markdown backlog.`),
        paragraph(summaryLine),
        paragraph(next),
        `<p style="margin:18px 0 10px">${primaryDownloads
          .map(([label, url, primary], idx) =>
            primary
              ? `<a href="${escapeHtml(url)}" style="display:inline-block;background:#0f6f63;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:6px;font:600 14px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">${escapeHtml(label)}</a>`
              : `<a href="${escapeHtml(url)}" style="display:inline-block;margin-left:${idx > 0 ? "8px" : "0"};border:1px solid #cbd5e1;color:#0b1015;text-decoration:none;padding:10px 16px;border-radius:6px;font:600 14px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">${escapeHtml(label)}</a>`
          )
          .join(" ")}</p>`,
        evidenceLink
          ? `<p style="margin:0 0 14px;font:13px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif"><a href="${escapeHtml(evidenceLink)}" style="color:#0f6f63">Download structured JSON evidence</a></p>`
          : "",
        `<p style="margin:0 0 14px;font:12px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#6b7785">Download links expire on ${escapeHtml(linkExpiresOn)}. The attached PDF and Markdown files do not expire.</p>`,
        `<p>After working through the first backlog items, <a href="https://slopcheck.axionventures.com.au/">scan the updated source</a> and compare the findings and coverage.</p>`,
        paragraph("Temporary repository archives were discarded after building this assessment. Reply directly to this email with any questions."),
      ].join("")
    );

    return {
      subject: `Your SlopCheck assessment for ${repository}`,
      text,
      html,
    };
  }

  const subject = `Your SlopCheck report for ${repository}`;
  const ticketCount = report.backlog && Array.isArray(report.backlog.tickets) ? report.backlog.tickets.length : 0;
  const totalEffort = report.backlog && report.backlog.totalEffort ? report.backlog.totalEffort : report.plan.total;

  const headlineRowText = `Score: ${report.score} of 100 (${report.grade.label})`;
  const headlineRowHtml = `<tr><td style="padding:6px 0;color:#6b7785">Score</td><td style="padding:6px 0;text-align:right;font-weight:600">${report.score} / 100 (${escapeHtml(
    report.grade.label
  )})</td></tr>`;

  const text = [
    `Your SlopCheck report and engineering ticket backlog for ${repository} are attached (PDF and Markdown).`,
    ``,
    headlineRowText,
    report.decisionPosture ? `Posture: ${report.decisionPosture.label}. ${report.decisionPosture.guidance}` : ``,
    `Findings: ${report.summary.totals.findings} (${report.summary.totals.high} high severity)`,
    `Tickets: ${ticketCount} actionable tickets across 3 waves`,
    `Estimated remediation: ${totalEffort.min} to ${totalEffort.max} hours`,
    ``,
    `If the attachments do not open, download them here until ${linkExpiresOn}:`,
    `PDF report: ${link}`,
    `Markdown backlog: ${mdLink}`,
    ``,
    `The first three items in the plan:`,
    ...report.summary.topActions.map(
      (action) => `  ${action.order}. ${action.title} (${action.effort.min}-${action.effort.max} h)`
    ),
    ``,
    `This report is a heuristic review of the repository at one commit. It is not a security audit or professional advice, and a clean result is not a guarantee.`,
    ``,
    `Questions: reply directly to this email.`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const html = htmlShell(
    `Your report for ${repository}`,
    [
      paragraph(
        `Your written report (PDF) and agent-ready ticket backlog (Markdown) are attached. Both files are also available to download until ${linkExpiresOn}.`
      ),
      `<table style="width:100%;border-collapse:collapse;margin:0 0 18px;font:14px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#2a3038">
        ${headlineRowHtml}
        <tr><td style="padding:6px 0;color:#6b7785">Findings</td><td style="padding:6px 0;text-align:right">${
          report.summary.totals.findings
        } (${report.summary.totals.high} high)</td></tr>
        <tr><td style="padding:6px 0;color:#6b7785">Tickets</td><td style="padding:6px 0;text-align:right">${ticketCount} across 3 waves</td></tr>
        <tr><td style="padding:6px 0;color:#6b7785">Remediation</td><td style="padding:6px 0;text-align:right">${
          totalEffort.min
        } to ${totalEffort.max} hours</td></tr>
      </table>`,
      paragraph("What to fix first:"),
      `<ol style="margin:0 0 18px;padding-left:22px;font:14px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#2a3038">${report.summary.topActions
        .map((action) => `<li style="margin-bottom:8px">${escapeHtml(action.title)} <span style="color:#6b7785">(${
        action.effort.min
      }-${action.effort.max} h)</span></li>`)
        .join("")}</ol>`,
      `<p style="margin:0 0 8px"><a href="${escapeHtml(
        link
      )}" style="display:inline-block;background:#0f6f63;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:6px;font:600 14px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">Download PDF report</a>
      <a href="${escapeHtml(
        mdLink
      )}" style="display:inline-block;margin-left:8px;border:1px solid #cbd5e1;color:#0b1015;text-decoration:none;padding:10px 16px;border-radius:6px;font:600 14px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">Download Markdown backlog</a></p>
      <p style="margin:0 0 14px;font:12px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#6b7785">Links expire on ${escapeHtml(linkExpiresOn)}. The email attachments do not.</p>`,
      paragraph("No source code is kept after the report is built. Reply directly to this email with any questions."),
    ].join("")
  );

  return { subject, text, html };
}

/** Sent when a paid async order is queued: confirms receipt, amount and delivery window. */
export function buildConfirmationEmail({ repository, amount = null, currency = "aud", deliveryWindow = null }) {
  const subject = `We've received your SlopCheck order for ${repository}`;
  const formattedAmount = formatMoney(amount, currency);
  const paymentLine = formattedAmount
    ? `Payment of ${formattedAmount} received. Stripe has sent your payment receipt separately.`
    : `Stripe has sent your payment receipt separately.`;
  const deliveryLine = deliveryWindow
    ? `Your assessment is queued. Your PDF report and Markdown backlog will be emailed to this address within ${deliveryWindow}.`
    : `Your assessment is queued. Your PDF report and Markdown backlog will be emailed to this address.`;

  const text = [
    `We've received your SlopCheck order for ${repository}.`,
    ``,
    paymentLine,
    ``,
    deliveryLine,
    ``,
    `If the assessment cannot be completed, we will email you an explanation and refund your payment in full.`,
    ``,
    `Questions? Reply directly to this email.`,
  ].join("\n");

  const html = htmlShell(
    `We've received your order for ${repository}`,
    [
      paragraph(paymentLine),
      paragraph(deliveryLine),
      paragraph(
        "If the assessment cannot be completed, we will email you an explanation and refund your payment in full. Reply directly to this email with any questions."
      ),
    ].join("")
  );

  return { subject, text, html };
}

/** Sent when the report could not be built. Explains failure reason and refund status. */
export function buildFailureEmail({ repository, reason, refunded, refundNote, amount = null, currency = "aud" }) {
  const subject = `We could not complete your SlopCheck assessment for ${repository}`;
  const formattedAmount = formatMoney(amount, currency);
  const paidClause = formattedAmount ? ` of ${formattedAmount}` : "";
  const money = refunded
    ? `Your payment${paidClause} has been refunded in full to your original payment method. Stripe sends a separate refund receipt, and banks usually post the credit within five business days.`
    : `Your payment${paidClause} has been queued for a full refund. ` +
      (refundNote || "No action is needed from you.");

  const text = [
    `We could not complete the SlopCheck assessment for ${repository}.`,
    ``,
    `What happened: ${reason}`,
    ``,
    money,
    ``,
    `If you would like to run the assessment against an updated repository link or archive, reply directly to this email and we can re-run it cleanly.`,
  ].join("\n");

  const html = htmlShell(
    `We could not complete your assessment for ${repository}`,
    [
      paragraph(`We could not complete the SlopCheck assessment for ${repository}.`),
      paragraph(`What happened: ${reason}`),
      paragraph(money),
      paragraph(
        "If you would like to run the assessment against an updated repository link or archive, reply directly to this email."
      ),
    ].join("")
  );

  return { subject, text, html };
}
