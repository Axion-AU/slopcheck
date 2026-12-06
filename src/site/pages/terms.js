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

    <h2>Your responsibilities</h2>
    <p>
      You must only submit a public repository you are entitled to have reviewed. Do not submit
      repositories containing other people's confidential information.
    </p>

    <h2>Privacy and data</h2>
    <p>
      The repository archive is fetched from GitHub, analysed in memory, and source code is not
      retained. We store the generated PDF, the Markdown backlog, the order record, and the email
      address used for delivery for support and accounting. Stripe processes card payment details.
    </p>

    <h2>Free browser scan privacy</h2>
    <p>
      The free scanner accepts public GitHub repositories only. Repository files are fetched
      directly from GitHub into your browser and are never sent to SlopCheck servers. SlopCheck
      does not store the repository, its findings, or the share URL; nothing is retained on a
      SlopCheck server after a free scan.
    </p>
    <p>
      Recent scans can be saved in your browser only if you turn on the optional
      &ldquo;Save recent scans locally&rdquo; toggle. It is off by default, uses browser localStorage
      (never cookies or an external store), and the &ldquo;Clear local history&rdquo; button removes
      the saved entries immediately. The shareable <code>?repo=</code> link is built in your browser
      and contains only the public owner and repository name you entered.
    </p>
    <p>
      Privacy-safe analytics records page and funnel events without repository names, repository
      URLs, file contents, or other personal details. Analytics is suppressed when Do Not Track or
      Global Privacy Control is active. The results page carries at most one clearly labelled,
      non-intrusive sponsor placement. In the launch <code>direct</code> mode it is a static card
      served from this site with no third-party script, cookie, or pixel, and the link uses
      <code>rel="sponsored noopener noreferrer"</code>. If contextual <code>ethicalads</code> mode
      is enabled later, its third-party loader is skipped entirely when Do Not Track or Global
      Privacy Control is active. Sponsor placements never appear on this page, the thanks page,
      the checkout report page, or in print. Our Content Security Policy restricts scripts and
      network connections to this site and the GitHub endpoints the browser scanner needs; no
      general advertising exchange or third-party cookie domain is allowed.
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
    <p class="muted">Last updated 7 December 2026.</p>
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
