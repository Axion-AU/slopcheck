import { CONTACT_EMAIL, renderPage, SITE_URL } from "../layout.js";

export function renderTermsPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Terms of sale and privacy notice</h1>
    <p class="lede">You pay A$79 once (or the verified discounted Stripe checkout price shown), receive one consolidated PDF report and Markdown backlog by email, and receive an automatic full refund if we cannot read or assess your submission.</p>
  </section>

  <section class="prose wrap narrow">
    <h2>What you are buying</h2>
    <p>
      The SlopCheck A$79 assessment is an automated static review of one public GitHub repository or a connected multi-repository software system (using public repository URLs and/or an uploaded ZIP intake package). It delivers a client-ready consolidated PDF report, a prioritised Markdown remediation backlog, and structured JSON evidence by email and expiring signed download links.
    </p>

    <h2>What it is not</h2>
    <p>
      It is not a security audit, a penetration test, a code review by a person, legal advice, or a statement that the software is safe, OWASP-certified, or fit for any purpose. It evaluates defined static checks at one point in time.
    </p>

    <h2>Price, discounts, and GST</h2>
    <p>
      Standard price is A$79.00 in Australian dollars, including GST, with no subscription or recurring charge. Verified Stripe promotion codes (where offered) reduce the charged amount at checkout, and any automatic refund returns the exact amount paid.
    </p>

    <h2 id="refunds">Delivery and refunds</h2>
    <p>
      Stripe sends your payment receipt right away, the automated static assessment runs immediately, and your deliverables are emailed to your checkout address within 30 to 90 minutes. If submitted repositories or intake archives cannot be read, are invalid, or fail assessment, you receive an explanation email and an automatic full refund of the paid amount (with refund confirmation sent by Stripe). Otherwise, request a refund within 14 days if deliverables are missing or materially fail this specification.
    </p>

    <h2>Your responsibilities</h2>
    <p>
      Only submit repositories or ZIP archives you are authorised to have reviewed. Multi-repository packages must belong to one software system rather than unrelated client or personal projects bundled together.
    </p>

    <h2 id="privacy">Privacy, local ZIP processing, and advertising</h2>
    <ul>
      <li><strong>SlopCheck Free (GitHub URLs &amp; local ZIPs):</strong> Browser scans read public GitHub files directly from your browser and inspect locally dropped ZIP archives completely inside browser memory with zero source code uploaded to SlopCheck servers. Public share links are disabled for local ZIP scans, and optional scan summary history stays strictly in browser <code>localStorage</code> with one-click deletion.</li>
      <li><strong>Public share offer:</strong> When offered, a qualifying public Bluesky post earns one A$15.80 checkout for an eligible assessed source version. Keep the verdict, disclosure and link in the post. SlopCheck reads the public post to verify eligibility and stores a hashed post reference and source version to prevent duplicate claims. The checkout expires and accepts one payment.</li>
      <li><strong>Invoice requests:</strong> We keep your email, repository address and optional note for up to 30 days to respond. Please leave credentials and private source out of the request. A hashed rate-limit key expires after 24 hours.</li>
      <li><strong>Advertising:</strong> SlopCheck Free displays at most one non-intrusive sponsor slot separated from assessment results. Day-1 direct and house placements set zero cookies, zero tracking pixels, and never observe scanned repository contents or source files. If any future privacy-respecting network (such as contextual EthicalAds) or consent-gated provider is enabled, Do Not Track (<code>DNT</code>) and Global Privacy Control (<code>GPC</code>) signals are honoured automatically.</li>
      <li><strong>Paid assessments &amp; private ZIP intakes:</strong> Public repository tarballs and temporary pre-checkout ZIP intake archives fetched for paid assessments are analysed in isolated containers and deleted immediately upon completion or failure. Only the generated deliverables, order record, and checkout email address are retained (signed download links expire after 7 days).</li>
    </ul>

    <h2>Liability</h2>
    <p>
      To the extent permitted by law, liability arising from the assessment is limited to the amount paid for it. Nothing in these terms excludes rights you have under the Australian Consumer Law.
    </p>

    <h2>Merchant details</h2>
    <p>
      Axion Ventures, Melbourne, Victoria, Australia. ABN 31 279 957 127. Questions:
      <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.
    </p>
    <p class="muted">Last updated 6 December 2026.</p>
  </section>`;

  return renderPage({
    title: "Terms for the SlopCheck written report | SlopCheck",
    description:
      "Terms of sale and privacy notice for SlopCheck Free and A$79 assessments: local browser ZIP processing, private intake deletion, refunds, GST, and zero-cookie sponsorship.",
    canonicalPath: "/terms/",
    activeNav: "/report/",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "Terms of sale and privacy notice | SlopCheck",
      "url": `${SITE_URL}/terms/`,
      "publisher": {
        "@type": "Organization",
        "@id": "https://axionventures.com.au/#organization",
        "name": "Axion Ventures",
        "url": "https://axionventures.com.au",
      },
      "inLanguage": "en-AU",
    },
    mainHtml,
  });
}

export function renderThanksPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Your order is confirmed</h1>
    <p class="lede">Thank you for ordering a SlopCheck assessment.</p>
    <p>
      Your assessment is now underway. You will receive your PDF report, prioritised remediation backlog, and download links by email within 30–90 minutes.
    </p>
    <p>
      If we are unable to access or assess your submission, we will email you an explanation and automatically issue a full refund.
    </p>
    <p>
      If your report has not arrived within two hours, check your spam folder before contacting <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a> from your checkout email address.
    </p>
    <p class="cta-row">
      <a class="btn" href="/">Run another scan</a>
      <a class="btn ghost" href="/terms/">Terms of sale</a>
    </p>
  </section>`;

  return renderPage({
    title: "Your order is confirmed | SlopCheck",
    description:
      "Your SlopCheck order is confirmed. Your PDF report and prioritised remediation backlog will arrive by email within 30–90 minutes.",
    canonicalPath: null,
    activeNav: "/report/",
    robots: "noindex,follow",
    mainHtml,
  });
}
