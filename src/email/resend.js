/* Resend email delivery and the two messages the fulfilment path sends.
 *
 * Copy rules, same as the site: no claim that the code is secure or safe, no
 * apology theatre, and the buyer is told exactly what to do next.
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

/** The delivery email: PDF + Markdown backlog attached and signed links as fallback. */
export function buildReportEmail(report, { link, backlogLink, evidenceLink, linkExpiresOn }) {
  if (report.adjudicated) {
    const first = report.executive.first;
    const next = first ? `${first.title}. ${first.action}` : "Read the summary first.";
    const downloads = [["PDF assessment", link], ["Markdown backlog", backlogLink], ["Technical evidence (JSON)", evidenceLink]]
      .filter(([, url]) => url);
    return {
      subject: `Your SlopCheck assessment for ${report.meta.repository}`,
      text: [next, "", ...downloads.map(([label, url]) => `${label}: ${url}`),
        "", `Download links expire on ${linkExpiresOn}. Reply to this email with questions.`].join("\n"),
      html: htmlShell(`Your assessment for ${report.meta.repository}`,
        paragraph(next) + downloads.map(([label, url]) =>
          `<p><a href="${escapeHtml(url)}">${escapeHtml(label)}</a></p>`).join("") +
        paragraph(`Download links expire on ${linkExpiresOn}. Reply to this email with questions.`)),
    };
  }

  const { repository } = report.meta;
  const subject = `Your Slopcheck report for ${repository}`;
  const ticketCount = report.backlog && Array.isArray(report.backlog.tickets) ? report.backlog.tickets.length : 0;
  const totalEffort = report.backlog && report.backlog.totalEffort ? report.backlog.totalEffort : report.plan.total;
  const mdLink = backlogLink || `${link}&format=md`;

  const headlineRowText = report.adjudicated
    ? `Verdict: ${report.adjudicated.verdictLabel} (${report.adjudicated.counts.fixNow} fix now, ${report.adjudicated.counts.investigate} investigate)`
    : `Score: ${report.score} of 100 (${report.grade.label})`;
  const headlineRowHtml = report.adjudicated
    ? `<tr><td style="padding:6px 0;color:#6b7785">Verdict</td><td style="padding:6px 0;text-align:right;font-weight:600">${escapeHtml(
        report.adjudicated.verdictLabel
      )} (${report.adjudicated.counts.fixNow} fix now, ${report.adjudicated.counts.investigate} investigate)</td></tr>`
    : `<tr><td style="padding:6px 0;color:#6b7785">Score</td><td style="padding:6px 0;text-align:right;font-weight:600">${report.score} / 100 (${escapeHtml(
        report.grade.label
      )})</td></tr>`;

  const text = [
    `Your report and engineering ticket backlog for ${repository} are attached (PDF and Markdown).`,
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
    `Order ${report.meta.orderId}. Generated ${report.meta.generatedAtLabel}.`,
    ``,
    `The first three items in the plan:`,
    ...report.summary.topActions.map(
      (action) => `  ${action.order}. ${action.title} (${action.effort.min}-${action.effort.max} h)`
    ),
    ``,
    `This report is a heuristic review of the repository at one commit. It is not a security audit or professional advice, and a clean result is not a guarantee.`,
    ``,
    `Questions: reply to this email and they are answered within two business days.`,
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
      <p style="margin:0 0 14px;font:12px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#6b7785">Links expire on ${linkExpiresOn}. The email attachments do not.</p>`,
      paragraph(
        `Order ${report.meta.orderId}. Generated ${report.meta.generatedAtLabel}. No source code is kept after the report is built.`
      ),
    ].join("")
  );

  return { subject, text, html };
}

/** Sent immediately after payment confirmation so the buyer knows their order and automated delivery window. */
export function buildOrderConfirmationEmail({ repository, orderId, deliveryWindowLabel = "30 to 90 minutes" }) {
  const subject = `Order confirmed: SlopCheck assessment for ${repository}`;
  const lines = [
    `We received your payment for the automated SlopCheck static assessment of ${repository}.`,
    ``,
    `The automated assessment runs immediately. Once completed and validated, your PDF report, Markdown ticket backlog, and JSON evidence will be emailed to you within ${deliveryWindowLabel}.`,
    ``,
    `If the repository cannot be read, is private, or fails validation, you will receive an immediate explanation and automatic full refund.`,
    ``,
    `Order ${orderId}. Questions: reply to this email.`,
  ];

  const html = htmlShell(
    `Order confirmed for ${repository}`,
    [
      paragraph(`We received your payment for the automated SlopCheck static assessment of ${repository}.`),
      paragraph(
        `The automated assessment runs immediately. Once completed and validated, your PDF report, Markdown ticket backlog, and JSON evidence will be emailed to you within ${deliveryWindowLabel}.`
      ),
      paragraph(
        `If the repository cannot be read, is private, or fails validation, you will receive an immediate explanation and automatic full refund.`
      ),
      paragraph(`Order ${orderId}. Questions: reply to this email.`),
    ].join("")
  );

  return { subject, text: lines.join("\n"), html };
}

/** Sent when the report could not be built. Says what happens about the money. */
export function buildFailureEmail({ repository, orderId, reason, refunded, refundNote }) {
  const subject = `We could not build your Slopcheck report for ${repository}`;
  const money = refunded
    ? "The payment has been refunded in full to the card you paid with. Your bank usually shows it within five business days."
    : "The payment has been marked for refund and is returned in full. " +
      (refundNote || "No action is needed from you.");

  const text = [
    `We could not build the report for ${repository}.`,
    ``,
    `What happened: ${reason}`,
    ``,
    money,
    ``,
    `Order ${orderId}. If you would like to try again, reply to this email with the repository URL and we will re-run it at no charge.`,
    ``,
    `Sorry for the trouble.`,
  ].join("\n");

  const html = htmlShell(
    `We could not build your report for ${repository}`,
    [
      paragraph(`We could not build the report for ${repository}.`),
      paragraph(`What happened: ${reason}`),
      paragraph(money),
      paragraph(
        `Order ${orderId}. If you would like to try again, reply with the repository URL and it will be re-run at no charge.`
      ),
    ].join("")
  );

  return { subject, text, html };
}
