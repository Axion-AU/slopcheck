import { test } from "node:test";
import assert from "node:assert/strict";

import { buildConfirmationEmail, buildFailureEmail, buildReportEmail, formatMoney } from "../src/email/resend.js";

test("formatMoney formats minor currency units cleanly without exposing raw cents", () => {
  assert.equal(formatMoney(3950, "aud"), "A$39.50");
  assert.equal(formatMoney(7900, "AUD"), "A$79.00");
  assert.equal(formatMoney(4900, "usd"), "US$49.00");
  assert.equal(formatMoney(null, "aud"), null);
  assert.equal(formatMoney(undefined, "aud"), null);
});

test("buildReportEmail renders branded customer delivery email without internal session IDs or raw timestamps", () => {
  const report = {
    meta: {
      repository: "VioletNetwork/clearing-core",
      orderId: "cs_live_a1b2c3d4e5",
      generatedAtLabel: "6 Dec 2026",
    },
    adjudicated: {
      verdictLabel: "Fix now",
      counts: { fixNow: 2, investigate: 3 },
    },
    executive: {
      first: {
        title: "Verify session token validation before release",
        action: "Require a strict non-empty secret at startup instead of falling back to a default literal.",
      },
    },
    backlog: {
      tickets: [{ id: "SLOP-01" }, { id: "SLOP-02" }],
    },
  };

  const msg = buildReportEmail(report, {
    link: "https://slopcheck.axionventures.com.au/report/tok123?format=pdf",
    backlogLink: "https://slopcheck.axionventures.com.au/report/tok123?format=md",
    evidenceLink: "https://slopcheck.axionventures.com.au/report/tok123?format=json",
    linkExpiresOn: "2026-12-13",
  });

  assert.equal(msg.subject, "Your SlopCheck assessment for VioletNetwork/clearing-core");
  assert.match(msg.html, /SLOPCHECK/);
  assert.match(msg.html, /Download PDF assessment/);
  assert.match(msg.html, /Download Markdown backlog/);
  assert.match(msg.html, /Download structured JSON evidence/);
  assert.doesNotMatch(msg.text + msg.html, /cs_live_|cs_test_|T\d{2}:\d{2}:\d{2}/);
});

test("buildConfirmationEmail confirms the amount and delivery window without internal IDs or raw cents", () => {
  const msg = buildConfirmationEmail({
    repository: "example/messy-repo",
    amount: 7900,
    currency: "aud",
    deliveryWindow: "30 to 90 minutes",
  });

  assert.equal(msg.subject, "We've received your SlopCheck order for example/messy-repo");
  assert.match(msg.text, /A\$79\.00/);
  assert.match(msg.text, /within 30 to 90 minutes/);
  assert.match(msg.text, /refund your payment in full/);
  assert.match(msg.html, /SLOPCHECK/);
  assert.doesNotMatch(msg.text + msg.html + msg.subject, /cs_live_|cs_test_|\b7900\b|T\d{2}:\d{2}:\d{2}/);

  const noAmount = buildConfirmationEmail({ repository: "your uploaded archive" });
  assert.match(noAmount.text, /Stripe has sent your payment receipt separately\./);
  assert.doesNotMatch(noAmount.text, /Payment of/);
});

test("buildFailureEmail formats paid amounts cleanly as A$39.50 and omits internal checkout session IDs", () => {
  const msg = buildFailureEmail({
    repository: "private/acme-repo",
    reason: "GitHub returned 404 for the submitted repository URL.",
    refunded: true,
    amount: 3950,
    currency: "aud",
  });

  assert.match(msg.text, /A\$39\.50/);
  assert.match(msg.html, /A\$39\.50/);
  assert.doesNotMatch(msg.text + msg.html, /\b3950\b/);
  assert.doesNotMatch(msg.text + msg.html + msg.subject, /cs_live_|cs_test_|Order /);
});
