import { renderPage, SITE_URL, STRIPE_URL } from "../layout.js";

export function renderReportPage() {
  const checkout = `<a id="precheck-checkout-link" class="btn" href="${STRIPE_URL}" data-funnel="upgrade_intent" data-funnel-props='{"price":79,"currency":"AUD","tier":"fix-report","source_cta":"purchase-page"}' data-checkout-rail="stripe" data-funnel-price>Continue to secure checkout</a>`;
  const invoiceLink = `<a href="/#invoice" data-funnel="lead_form_viewed">Request an invoice</a>`;

  return renderPage({
    title: "A$79 codebase assessment | SlopCheck",
    description:
      "Assess one repository or a connected multi-repository software system and receive a consolidated PDF report with a prioritised remediation backlog.",
    canonicalPath: "/report/",
    activeNav: "/report/",
    useReportIntake: true,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      "name": "SlopCheck",
      "applicationCategory": "DeveloperApplication",
      "operatingSystem": "Web",
      "url": `${SITE_URL}/report/`,
      "publisher": {
        "@type": "Organization",
        "@id": "https://axionventures.com.au/#organization",
        "name": "Axion Ventures",
        "url": "https://axionventures.com.au",
      },
      "offers": {
        "@type": "Offer",
        "name": "SlopCheck",
        "price": "79",
        "priceCurrency": "AUD",
        "availability": "https://schema.org/InStock",
        "url": new URL(STRIPE_URL, SITE_URL).toString(),
      },
    },
    mainHtml: `
      <section class="page-hero report-hero wrap">
        <h1>A codebase assessment with a backlog you can act on</h1>
        <p class="lede">Assess one repository or a connected system. Get a PDF report, a prioritised Markdown backlog, and the evidence behind each finding.</p>
        <a class="report-sample-link" href="/sample-report/">View a sample report <span aria-hidden="true">→</span></a>
        <div class="report-mobile-offer">
          <strong>A$79 Comprehensive Assessment</strong>
          <p>PDF report, Markdown backlog and JSON evidence by email in 30 to 90 minutes.</p>
          <a class="btn" href="#purchase">Continue to secure checkout</a>
        </div>
      </section>

      <div class="report-workspace wrap">
        <section id="precheck" class="report-sources" aria-labelledby="precheck-heading">
          <h2 id="precheck-heading">Add your source code</h2>
          <p>For a private ZIP or several repositories, check your sources and prepare checkout here. For one public repository, check it below and continue to secure checkout; we will show the URL to paste.</p>
          <form id="precheck-form" class="precheck-box" novalidate>
            <div class="precheck-field">
              <label for="precheck-urls">Public GitHub repositories</label>
              <p id="precheck-url-hint" class="hint">Enter one URL per line for repositories that belong to the same system.</p>
              <textarea id="precheck-urls" rows="3" aria-describedby="precheck-url-hint" spellcheck="false" autocapitalize="off" placeholder="https://github.com/owner/repository"></textarea>
            </div>
            <div class="precheck-field precheck-file">
              <label for="precheck-zips">Private ZIP archive</label>
              <p id="precheck-zip-hint" class="hint">Optional, up to 30 MB. The archive stays in your browser until you prepare checkout.</p>
              <input id="precheck-zips" type="file" accept=".zip,application/zip" aria-describedby="precheck-zip-hint">
            </div>
            <div id="precheck-clarify-wrap" class="precheck-field" hidden>
              <label for="precheck-clarification">How do these repositories work together?</label>
              <input id="precheck-clarification" type="text" placeholder="The frontend calls the API in the backend repo">
            </div>
            <div class="cta-row precheck-actions">
              <button type="submit" id="precheck-btn" class="btn-secondary">Check sources</button>
              <button type="button" id="prepare-intake-btn" class="btn" hidden>Prepare checkout</button>
            </div>
            <div id="precheck-output" class="precheck-feedback" role="status" aria-live="polite"></div>
            <div id="intake-token-box" class="intake-token-box" hidden>
              <p tabindex="-1"><strong>Checkout reference ready.</strong> In Stripe, paste this reference into the repository field. If the label asks for a public GitHub repository URL, paste the reference there; you do not need to make your code public.</p>
              <p class="hint">This reference expires 2 hours after it was prepared. If it expires before you pay, prepare checkout again to get a new one.</p>
              <p id="intake-expiry-note" class="hint" hidden></p>
              <label for="intake-token-value">Checkout reference</label>
              <div class="share-row">
                <input id="intake-token-value" type="text" readonly>
                <button type="button" id="copy-intake-token-btn" class="btn-secondary">Copy checkout reference</button>
              </div>
              <a href="#purchase">Go to checkout options</a>
            </div>
          </form>
        </section>

        <section id="purchase" class="purchase-panel" aria-labelledby="purchase-heading">
          <div class="offer primary purchase-card">
            <h2 id="purchase-heading">SlopCheck Comprehensive Assessment</h2>
            <div class="purchase-amount">
              <p class="price" data-funnel-price>A$79</p>
              <p class="purchase-cadence">One-time payment</p>
            </div>
            <ul class="purchase-includes">
              <li>Full-tree review across four assessment areas</li>
              <li>PDF report and prioritised Markdown backlog</li>
              <li>JSON evidence for follow-up</li>
            </ul>
            <p class="purchase-delivery">Your report will typically arrive by email within 30 to 90 minutes.</p>
            <div class="purchase-actions">
              ${checkout}
              <p class="purchase-secondary">${invoiceLink}</p>
            </div>
            <p class="fine"><a href="/terms/">Terms of sale</a> · <a href="/terms/#privacy">Privacy</a> · <a href="/terms/#refunds">Refund policy</a></p>
          </div>
        </section>
      </div>

      <section class="block wrap">
        <h2>Free scan vs Comprehensive Assessment</h2>
        <p class="section-lede">Both use the same four-area assessment model. Upgrade when you need full-tree coverage, deeper analysis, or connected multi-repository review.</p>
        <div class="report-comparison">
          <article>
            <h3>SlopCheck Free <span>A$0</span></h3>
            <p>Scan a single repository or monorepo in your browser. See findings and copyable fix prompts for up to 250 GitHub files or 500 local ZIP files.</p>
            <a href="/">Run a free scan</a>
          </article>
          <article>
            <h3>Comprehensive Assessment <span>A$79</span></h3>
            <p>Review up to 1,500 files in one repository or 2,500 across connected repositories, with deeper security checks, a PDF report, a Markdown backlog, and JSON evidence.</p>
            <a href="#purchase">See checkout options</a>
          </article>
        </div>
        <p class="fine">Want the exact static analysers and limits? <a href="/methodology/">Read the methodology</a>.</p>
      </section>`,
    scripts: ["/report-intake.js"],
  });
}
