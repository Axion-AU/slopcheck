import { CONTACT_EMAIL, renderPage } from "../layout.js";

export function renderTermsPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Terms for the written report</h1>
    <p class="lede">You pay A$79 once, you receive a written PDF report and Markdown ticket backlog by email, and you get your money back if we do not deliver what is described here.</p>
  </section>

  <section class="prose wrap narrow">
    <h2>What you are buying</h2>
    <p>
      The Slopcheck written report is an automated static review of a public GitHub repository.
      It delivers two files: a client-ready PDF report and a Wave 1 to 3 Markdown ticket backlog
      covering full-tree findings, file evidence, CI gates, module seams, effort ranges, and a
      dependency and licence inventory. Both files are built automatically and delivered by email.
    </p>

    <h2>What it is not</h2>
    <p>
      It is not a security audit, a penetration test, a code review by a person, legal advice,
      or a statement that the software is safe, correct or fit for any purpose. It examines a
      defined list of static checks against the repository as it exists at the time of purchase.
      It cannot find every problem, and a clean result does not mean the codebase is without risk.
    </p>

    <h2>Price and GST</h2>
    <p>
      A$79.00, one-off, in Australian dollars, including GST. There is no subscription and
      no recurring charge. The price shown at checkout at the time of purchase is the price
      that applies.
    </p>

    <h2>Delivery and refunds</h2>
    <p>
      After payment is confirmed, you receive an immediate order confirmation email, the automated static
      assessment runs right away, and your PDF report and Markdown backlog are emailed to your checkout
      address within 30 to 90 minutes. If the repository cannot be read, is private, or cannot be built,
      you receive an immediate explanation and automatic full refund. If the report is not delivered as
      described, ask for a refund within 14 days of purchase and it will be paid to the original payment method.
    </p>

    <h2>What you submit</h2>
    <p>
      You may submit up to four projects for one combined assessment, either as public GitHub
      repository addresses or as a single ZIP file with one folder per project. A combined report
      treats the projects as one assessment, keeps every observation attributed to the project and
      file it came from, and compares the projects for duplicated files and competing versions of
      the same file. It is automated triage, not the full discovery and remediation engagement.
    </p>

    <h2>Privacy and data</h2>
    <p>
      A public repository archive is fetched from GitHub and analysed in memory. A ZIP you upload is
      stored encrypted at rest only long enough for the assessment to start, deleted when the
      assessment reads it, and deleted automatically within 30 minutes if it is never used. Raw source
      files are read inside an isolated container that discards them when the report is generated; no
      source snapshot is kept. We do store the generated PDF, the Markdown backlog, the machine-readable
      evidence file, the order record, and the email address used for delivery for support and accounting.
      Report download links are signed and expire seven days after the scheduled delivery time. Stripe
      processes card payment details.
    </p>

    <h2>Liability</h2>
    <p>
      To the extent permitted by law, liability arising from the report is limited to the amount
      paid for it. Nothing in these terms excludes rights you have under the Australian Consumer Law.
    </p>

    <h2>Merchant details</h2>
    <p>
      Axion Ventures, Melbourne, Victoria, Australia. ABN 31 279 957 127. Questions:
      <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.
    </p>
    <p class="muted">Last updated 5 December 2026.</p>
  </section>`;

  return renderPage({
    title: "Terms for the Slopcheck written report | Slopcheck",
    description:
      "Terms of sale for the Slopcheck written report: what A$79 covers, static-analysis boundaries, refunds, GST, and privacy.",
    canonicalPath: "/terms/",
    activeNav: "/report/",
    mainHtml,
  });
}

export function renderThanksPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Order confirmed for your automated assessment</h1>
    <p class="lede">
      Your payment is confirmed. An order confirmation email is on its way, our automated static checks run immediately, and your PDF report and Markdown ticket backlog will be emailed within 30 to 90 minutes.
    </p>
    <p>
      Check your spam folder before assuming delivery failed. If the repository could not be read or was private, you will receive an immediate explanation and an automatic full refund. If nothing arrives within two hours, email
      <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a> with your Stripe order reference.
    </p>
    <p class="cta-row">
      <a class="btn" href="/">Run another scan</a>
      <a class="btn ghost" href="/terms/">Terms of sale</a>
    </p>
  </section>`;

  return renderPage({
    title: "Your report is on its way | Slopcheck",
    description:
      "Your Slopcheck automated PDF report and Markdown ticket backlog will be emailed within 30 to 90 minutes.",
    canonicalPath: null,
    activeNav: "/report/",
    robots: "noindex,follow",
    mainHtml,
  });
}
