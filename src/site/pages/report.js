import { renderPage, STRIPE_URL, CHECKOUT_ENABLED } from "../layout.js";

export function renderReportPage() {
  const checkout = CHECKOUT_ENABLED
    ? `<a id="precheck-checkout-link" data-base-href="${STRIPE_URL}" class="btn" href="${STRIPE_URL}" data-funnel="upgrade_intent" data-funnel-props='{"price":79,"currency":"AUD","tier":"fix-report","source_cta":"purchase-page"}' data-checkout-rail="stripe" data-funnel-price>Get my assessment</a>`
    : `<p id="precheck-checkout-link">Checkout is paused while we verify delivery.</p>`;
  const invoiceLink = `<a href="/#invoice" data-funnel="lead_form_viewed">Request an invoice</a>`;

  return renderPage({
    title: "SlopCheck A$79 system assessment and product tiers | SlopCheck",
    description:
      "Assess one repository or a connected multi-repository software system and receive a consolidated PDF report with a prioritised remediation backlog.",
    canonicalPath: "/report/",
    activeNav: "/report/",
    mainHtml: `
      <section class="page-hero wrap">
        <h1>One comprehensive assessment for your whole software system</h1>
        <p class="lede">
          Modern applications often span a frontend repo, backend API, extension plugins, or private ZIP archives. SlopCheck assesses single repositories and connected multi-repository systems together, delivering one consolidated PDF report and prioritised remediation backlog.
        </p>
        <div class="cta-row">
          <a class="btn" href="#precheck">Check your repo(s) before checkout</a>
          <a class="btn ghost" href="/sample-report/">Inspect sample PDF &amp; backlog</a>
        </div>
      </section>

      <section id="precheck" class="block wrap">
        <h2>Multi-repository &amp; private ZIP pre-check</h2>
        <p class="section-lede">
          Paste one or more public GitHub repository URLs and/or attach a local ZIP archive to confirm your repositories form one coherent software system before paying. Analysis of relationships runs locally in your browser first.
        </p>
        <form id="precheck-form" class="precheck-box" novalidate>
          <div class="precheck-grid">
            <div>
              <label for="precheck-urls"><strong>Public GitHub repositories</strong> (one URL per line or comma-separated, optional if uploading a ZIP)</label>
              <textarea id="precheck-urls" rows="3" placeholder="https://github.com/org/frontend-app&#10;https://github.com/org/backend-api"></textarea>
            </div>
            <div>
              <label for="precheck-zips"><strong>Local or private ZIP archive</strong> (optional, up to 30 MB, supports single repo, monorepo, or multi-repo bundles)</label>
              <input id="precheck-zips" type="file" accept=".zip,application/zip">
              <p class="hint" style="margin-top:0.45rem;">Pre-check relationship inspection runs in your browser. Private archives are only uploaded encrypted over HTTPS if you click Prepare Checkout Reference for paid processing, and deleted automatically once assessed.</p>
            </div>
          </div>

          <div id="precheck-clarify-wrap" hidden style="margin-top:1rem;">
            <label for="precheck-clarification"><strong>Clarify how these repositories interact</strong> (optional context for ambiguous edges)</label>
            <input id="precheck-clarification" type="text" placeholder="e.g. Worker consumes SQS events and info.json schemas exported by core host">
          </div>

          <div class="cta-row" style="margin-top:1rem;">
            <button type="submit" id="precheck-btn" class="btn-secondary">Check repositories &amp; relationships</button>
            <button type="button" id="prepare-intake-btn" class="btn" hidden>Prepare checkout reference for private/multi-repo system</button>
          </div>
        </form>

        <div id="precheck-output" hidden style="margin-top:1rem;"></div>

        <div id="intake-token-box" class="intake-token-box" hidden style="margin-top:1rem;">
          <p><strong>Checkout reference ready.</strong> Paste this token into the repository field on the Stripe checkout page (or follow the updated button below):</p>
          <div class="share-row">
            <input id="intake-token-value" type="text" readonly>
            <button type="button" id="copy-intake-token-btn" class="btn-secondary">Copy checkout reference</button>
          </div>
        </div>
      </section>

      <section id="purchase" class="block wrap">
        <div class="offer primary purchase-card">
          <h2>Comprehensive Assessment</h2>
          <p class="price" data-funnel-price>A$79</p>
          <p class="purchase-cadence">One-time payment</p>
          <p>Get a comprehensive assessment of your codebase, with actionable recommendations and a prioritised remediation backlog.</p>
          <p class="purchase-delivery">Your report will typically arrive by email within 30–90 minutes.</p>
          <div class="purchase-actions">
            ${checkout}
            <p class="purchase-secondary">${invoiceLink}</p>
          </div>
          <p class="fine"><a href="/terms/">Terms of sale</a> · <a href="/terms/#privacy">Privacy</a> · <a href="/terms/#refunds">Refund policy</a></p>
        </div>
      </section>

      <section class="block wrap">
        <h2>How SlopCheck tiers fit together</h2>
        <p class="section-lede">Every capability builds on one shared source ingestion, relationship graph, and static engine.</p>
        <div class="table-wrap">
          <table class="compare-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Scope &amp; Price</th>
                <th>What it adds</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>SlopCheck Free</th>
                <td>1 repository (or monorepo) · A$0 (ad-supported)</td>
                <td>Browser 4-area assessment up to 250 GitHub files or 500 local ZIP files, unblurred findings, copyable coding-agent prompts, What Works Well.</td>
              </tr>
              <tr>
                <th>SlopCheck Lite <em>(architecture ready)</em></th>
                <td>Connected multi-repo browser scan · Ad-free</td>
                <td>Planned low-cost tier extending SlopCheck Free's pure-JS engine and system relationship checks across multiple repositories without containerised PDF deliverables. Pricing pending review.</td>
              </tr>
              <tr>
                <th><strong>SlopCheck</strong> <em>(active)</em></th>
                <td class="highlight">Single repo or multi-repo system · A$79 inc GST</td>
                <td class="highlight">Hardened Docker scanners (Gitleaks, OSV-Scanner CVEs, Opengrep, TS AST, dependency-cruiser, Lizard, Impeccable CLI, Vale), cross-repo system analysis, consolidated PDF report, prioritised remediation backlog, JSON evidence.</td>
              </tr>
              <tr>
                <th>Care / Care Pro / Remediate / Deep</th>
                <td>Planned roadmap</td>
                <td>Ongoing repository monitoring, dependency watch, guided patch verification, and deep architectural audits sharing the same feature index and evidence schema.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>`,
    scripts: ["/report-intake.js"],
  });
}
