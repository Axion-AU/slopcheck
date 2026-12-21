import { renderPage, SITE_URL, STRIPE_URL } from "../layout.js";

// Funnel attributes only describe the click; no repository or buyer data is
// included. Checkout always uses the canonical Stripe Payment Link.
function upgradeFunnel(sourceCta) {
  return `data-funnel="upgrade_intent" data-funnel-props='{"price":79,"currency":"AUD","tier":"fix-report","source_cta":"${sourceCta}"}' data-funnel-price data-checkout-rail="stripe"`;
}

const HOME_SCHEMA = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://axionventures.com.au/#organization",
      "name": "Axion Ventures",
      "url": "https://axionventures.com.au",
      "email": "hello@axionventures.com.au",
    },
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      "name": "SlopCheck",
      "url": `${SITE_URL}/`,
      "publisher": { "@id": "https://axionventures.com.au/#organization" },
      "inLanguage": "en-AU",
    },
    {
      "@type": "SoftwareApplication",
      "name": "SlopCheck",
      "applicationCategory": "DeveloperApplication",
      "operatingSystem": "Web",
      "url": `${SITE_URL}/`,
      "description":
        "Free browser four-area codebase assessment for public GitHub repositories and local private ZIP archives, paired with an automated A$79 full-system PDF report and Markdown ticket backlog.",
      "offers": [
        {
          "@type": "Offer",
          "name": "SlopCheck Free",
          "price": "0",
          "priceCurrency": "AUD",
          "availability": "https://schema.org/InStock",
          "description":
            "Ad-supported single-repository browser assessment across engineering quality, interface design, copywriting, and product simplicity with copyable agent prompts.",
        },
        {
          "@type": "Offer",
          "name": "SlopCheck",
          "price": "79",
          "priceCurrency": "AUD",
          "availability": "https://schema.org/InStock",
          "url": new URL(STRIPE_URL, SITE_URL).toString(),
          "description":
            "Automated full-tree single or multi-repository A$79 codebase assessment delivering a consolidated PDF report, prioritised remediation backlog, and structured evidence.",
        },
      ],
    },
  ],
};

export function renderHomePage({ benchmarkAssessments = 0 } = {}) {
  const mainHtml = `  <section class="hero wrap">
    <h1>Free code quality scanner for AI-built apps</h1>
    <p class="lede">
      Scan a public GitHub repository or a local ZIP for a four-area assessment. Your ZIP stays on your device, and you can start without an account. Have a live site? Paste the URL and see the three design and copy issues a visitor notices first.
    </p>

    <div class="source-tabs" role="group" aria-label="Source input method">
      <button type="button" class="source-tab active" data-source-mode="github" aria-pressed="true">Public GitHub URL</button>
      <button type="button" class="source-tab" data-source-mode="zip" aria-pressed="false">Local ZIP archive</button>
      <button type="button" class="source-tab" data-source-mode="url" aria-pressed="false">Published App URL</button>
    </div>

    <form id="scan-form" class="scanbar" autocomplete="off" novalidate data-funnel-scan-form>
      <div id="source-panel-github" class="source-panel">
        <label class="sr-only" for="repo-input">Public GitHub repository</label>
        <span class="prefix" aria-hidden="true">github.com/</span>
        <input id="repo-input" name="repo" type="text" placeholder="owner/repository" spellcheck="false" autocapitalize="off" autocorrect="off" aria-describedby="scan-hint">
      </div>
      <div id="source-panel-zip" class="source-panel zip-panel" hidden>
        <label id="zip-dropzone" class="zip-dropzone" for="zip-input">
          <span class="drop-label">Drop a .zip archive here or click to choose a local repository (up to 500 files, 6 MB)</span>
          <input id="zip-input" type="file" accept=".zip,application/zip" class="sr-only">
        </label>
      </div>
      <div id="source-panel-url" class="source-panel" hidden>
        <label class="sr-only" for="url-input">Published app URL</label>
        <input id="url-input" name="url" type="url" placeholder="https://your-app.example.com" spellcheck="false" autocapitalize="off" autocorrect="off" aria-describedby="scan-hint">
      </div>
      <button type="submit" id="scan-btn">Assess repository</button>
    </form>

    <details id="zip-export-guide" class="export-guide" hidden>
      <summary>How to export a ZIP from Lovable, Bolt, Replit, or a local folder</summary>
      <ul>
        <li><strong>Lovable:</strong> On any Lovable plan, sync to a private GitHub repository, then download its ZIP from GitHub. Lovable also offers direct ZIP download on paid plans. <a href="/guides/lovable-code-assessment/">See the steps for both options</a>.</li>
        <li><strong>Bolt.new:</strong> Click the Download or Export project button in the workspace header to save a <code>.zip</code> archive.</li>
        <li><strong>Replit:</strong> Open the three-dot menu in the Files sidebar and select Download as zip.</li>
        <li><strong>Cursor or local folder:</strong> Right-click your project folder and choose Compress to ZIP. Dependency and build folders are skipped automatically in your browser.</li>
      </ul>
    </details>

    <div class="scan-meta">
      <p class="hint" id="scan-hint">
        Single repository or monorepo per free scan (up to 250 prioritised GitHub files or 500 local ZIP files). Private ZIP code never leaves your device.
      </p>
      <label class="history-toggle">
        <input type="checkbox" id="history-opt-in">
        <span>Save recent scan summaries in this browser only</span>
      </label>
    </div>

    <div id="corpus-optin-wrap" class="corpus-optin">
      <label class="history-toggle">
        <input type="checkbox" id="corpus-optin">
        <span>Optional: share this public GitHub repo reference and commit SHA for SlopCheck research</span>
      </label>
      <p class="hint">Unchecked by default. Private ZIP archives and published URLs are never collected.</p>
    </div>

    <div id="local-history" class="local-history" hidden>
      <div class="history-head">
        <strong>Recent browser scans</strong>
        <button type="button" id="clear-history-btn" class="link-btn">Clear history</button>
      </div>
      <ul id="local-history-list"></ul>
    </div>

    <div id="multi-repo-picker" class="notice" hidden>
      <strong>Multiple repositories detected in this ZIP archive</strong>
      <p>SlopCheck Free assesses one repository at a time (legitimate monorepos are supported as one). Choose one repository below to inspect free, or <a href="/report/">assess the whole multi-repository system together (A$79)</a>.</p>
      <div id="multi-repo-options" class="picker-actions"></div>
    </div>

    <div id="progress" class="progress" role="status" aria-live="polite" hidden>
      <div class="progress-head">
        <p class="progress-label" id="progress-label"></p>
        <button type="button" id="cancel-scan-btn" class="btn-secondary btn-xs">Cancel scan</button>
      </div>
      <div class="progress-track" aria-hidden="true"><div class="progress-fill" id="progress-fill"></div></div>
    </div>
    <div id="error" class="notice error" role="alert" hidden></div>
    <noscript>
      <p class="notice error">SlopCheck needs JavaScript enabled to inspect repositories and archives locally in your browser.</p>
    </noscript>
  </section>

  <section id="result" class="result wrap" hidden aria-labelledby="result-heading"
           data-funnel-result data-score="" data-grade="" data-findings="">
    <h2 id="result-heading" class="sr-only" tabindex="-1">Assessment result</h2>

    <div class="verdict-banner" id="scorecard">
      <div class="verdict-main">
        <p class="repo-line">
          <a id="repo-link" href="https://github.com" target="_blank" rel="noopener noreferrer"><span id="repo-name">owner/repository</span></a>
          <span class="repo-note" id="repo-note">Browser scan</span>
        </p>
        <p class="grade-line">
          <span class="grade-label">Overall verdict</span>
          <strong id="grade-value" class="verdict-badge neutral">-</strong>
        </p>
        <p class="summary" id="summary"></p>
        <p class="coverage" id="coverage"></p>
      </div>
    </div>

    <div id="surface-limitations" class="notice surface-limitation-box" hidden></div>
    <details id="inventory-details" class="inventory-details" hidden>
      <summary>File inventory, exclusions, and check applicability</summary>
      <div id="inventory-body" class="inventory-body"></div>
    </details>

    <div id="areas-grid" class="area-grid" aria-label="Four-area assessment summary"></div>

    <div id="working-well" class="working-well-card" hidden>
      <h2>What is working well (leave alone)</h2>
      <ul id="working-well-list"></ul>
    </div>

    <div class="findings-head">
      <div>
        <h2 id="findings-title">Actionable findings</h2>
        <p id="findings-subtitle">Every computed finding in scope is shown in full, with file evidence and a copyable prompt for your coding agent.</p>
      </div>
      <div class="area-filters" role="group" aria-label="Filter findings by area">
        <button type="button" class="filter-pill active" data-area-filter="all">All</button>
        <button type="button" class="filter-pill" data-area-filter="engineering">Engineering</button>
        <button type="button" class="filter-pill" data-area-filter="design">Design</button>
        <button type="button" class="filter-pill" data-area-filter="copywriting">Copywriting</button>
        <button type="button" class="filter-pill" data-area-filter="product">Product</button>
      </div>
    </div>
    <div id="findings" class="findings"></div>

    <section id="remediation-panel" class="remediation-panel" hidden aria-labelledby="remediation-heading">
      <div class="remediation-head">
        <div>
          <h2 id="remediation-heading">Deterministic fixes (.patch)</h2>
          <p class="hint">Generated locally without AI or write access. Review every diff and run your tests after applying.</p>
        </div>
        <div class="remediation-actions">
          <button type="button" id="copy-patch-btn" class="btn-secondary btn-xs">Copy .patch</button>
          <button type="button" id="download-patch-btn" class="btn-secondary btn-xs">Download .patch</button>
        </div>
      </div>
      <div id="remediation-list" class="remediation-list"></div>
    </section>

    <section id="feedback-panel" class="feedback-panel" hidden aria-labelledby="feedback-heading">
      <h2 id="feedback-heading">Send finding or report feedback</h2>
      <p class="hint">No source files or secrets are sent. Preview the exact minimised JSON payload below before submitting.</p>
      <form id="feedback-form" class="feedback-form" novalidate>
        <input type="hidden" id="feedback-scope" value="report">
        <input type="hidden" id="feedback-rule-id" value="report-overall">
        <input type="hidden" id="feedback-finding-id" value="">
        <input type="hidden" id="feedback-evidence-ref" value="">
        <label>Feedback category
          <select id="feedback-kind">
            <option value="false_positive">Incorrect finding (false positive)</option>
            <option value="legitimate_exception">Legitimate exception in this codebase</option>
            <option value="unclear_advice">Unclear or confusing recommendation</option>
            <option value="missing_issue">Missed an issue I expected to see</option>
            <option value="useful_fix">Useful finding or fix</option>
          </select>
        </label>
        <label>Short note (optional, max 500 characters, never include secrets)
          <textarea id="feedback-note" rows="2" maxlength="500" placeholder="Describe what happened or why this rule did not apply"></textarea>
        </label>
        <div class="feedback-preview-wrap">
          <strong>Payload preview (what will be sent)</strong>
          <pre id="feedback-preview" class="patch-preview"></pre>
        </div>
        <div class="picker-actions">
          <button type="submit" id="feedback-submit-btn" class="btn-secondary">Send feedback</button>
          <button type="button" id="feedback-cancel-btn" class="link-btn">Close</button>
        </div>
      </form>
      <p id="feedback-status" class="copy-status" role="status" aria-live="polite"></p>
    </section>

    <aside id="sponsor-slot" class="sponsor-slot" aria-label="Sponsor" data-ad-provider="direct" hidden></aside>

    <div class="share" id="share" hidden>
      <p class="fine">Share or save this assessment</p>
      <div id="share-public-row" class="share-row">
        <input id="share-link" type="text" aria-label="Public repository assessment link" readonly aria-describedby="copy-status">
        <button type="button" id="copy-btn" class="btn-secondary">Copy repo scan link</button>
      </div>
      <div class="share-row score-actions">
        <button type="button" id="copy-agent-btn" class="btn-secondary">Copy for coding agent</button>
        <button type="button" id="download-json-btn" class="btn-secondary">Download JSON</button>
        <button type="button" id="copy-summary-btn" class="btn-secondary">Copy summary</button>
        <button type="button" id="print-btn" class="btn-secondary">Print / Save PDF</button>
        <button type="button" id="report-feedback-btn" class="btn-secondary">Report feedback</button>
      </div>
      <div id="score-sharing" hidden>
        <div class="share-row score-actions">
          <button type="button" id="download-scorecard" class="btn-secondary">Download scorecard</button>
          <a id="score-x" target="_blank" rel="noopener noreferrer" data-funnel="score_share_opened" data-funnel-props='{"platform":"x"}'>X</a>
          <a id="score-linkedin" target="_blank" rel="noopener noreferrer" data-funnel="score_share_opened" data-funnel-props='{"platform":"linkedin"}'>LinkedIn</a>
          <a id="score-bluesky" target="_blank" rel="noopener noreferrer" data-funnel="score_share_opened" data-funnel-props='{"platform":"bluesky"}'>Bluesky</a>
        </div>
        <div id="share-promotion" hidden>
          <h3>Share your score. Unlock 80% off your full assessment.</h3>
          <p>Share on Bluesky to get the same A$79 assessment for A$15.80. Keep the verdict, discount disclosure and link in the public post. Any verdict qualifies. Each source version can earn one checkout.</p>
          <button type="button" id="prepare-share-promotion" class="btn-secondary">Prepare Bluesky post</button>
          <form id="verify-share-form" hidden>
            <div class="share-row">
              <a id="share-promotion-compose" target="_blank" rel="noopener noreferrer">Open draft on Bluesky</a>
              <button type="button" id="copy-share-draft" class="btn-secondary">Copy draft</button>
            </div>
            <label for="share-post-url">Public Bluesky post link</label>
            <div class="share-row">
              <input type="url" id="share-post-url" required placeholder="https://bsky.app/profile/…/post/…">
              <button type="submit" class="btn-secondary">Verify and get checkout</button>
            </div>
          </form>
          <p id="share-promotion-status" role="status"></p>
          <a id="share-promotion-checkout" class="btn" hidden data-funnel="checkout_started" data-funnel-props='{"price":15.8,"currency":"AUD","offer":"share"}'>Continue to A$15.80 checkout</a>
        </div>
      </div>
      <div id="share-private-note" class="private-share-note" hidden>
        <strong>Private ZIP archive mode:</strong> Public share links are disabled so local source code and private findings are never exposed. You can still copy the Markdown summary locally or print this page.
      </div>
      <p id="copy-status" class="copy-status" role="status" aria-live="polite"></p>
    </div>

    <div class="result-cta" id="result-cta">
      <div class="result-cta-copy">
        <p id="result-cta-title"><strong>Want a complete assessment of your codebase?</strong></p>
        <p id="result-cta-detail">The A$79 assessment checks up to 1,500 files (or up to 2,500 files across connected repositories) with deeper security, dependency, and code-quality analysis, and emails a PDF report with a prioritised remediation backlog.</p>
      </div>
      <div class="result-cta-actions">
        <a id="result-stripe-link" class="btn" href="${STRIPE_URL}" ${upgradeFunnel('result-panel')}>Get my assessment</a>
        <a id="result-source-intake-link" class="btn ghost" href="/report/#precheck" rel="noreferrer" data-funnel="upgrade_intent" data-funnel-props='{"price":79,"currency":"AUD","tier":"fix-report","source_cta":"result-panel-source-intake"}'>Multi-repo / ZIP check</a>
        <a href="#invoice" data-funnel="lead_form_viewed">Request an invoice</a>
        <a href="/sample-report/">Sample output</a>
        <button type="button" id="copy-repo-url-btn" class="link-btn">Copy repo URL</button>
      </div>
    </div>
  </section>

  <aside class="featured-on wrap" aria-labelledby="featured-on-label">
    <strong id="featured-on-label">Featured on</strong>
    <div class="jump-pills">
      <a href="https://github.com/marketplace/actions/slopcheck-action">GitHub Marketplace</a>
      <a href="https://techtools.cz/tools/launchpad/?tool=21047">TechTools</a>
    </div>
  </aside>

  <section class="block wrap">
    <div class="split-band">
      <div>
        <h2>One methodology across Free and Paid</h2>
        <p class="section-lede">
          SlopCheck Free runs the same four-area assessment model in your browser, showing every finding in full with file evidence and copyable fix prompts.
        </p>
        <ul class="check-index">
          <li><strong>Engineering quality</strong><span>Detects command injection, hardcoded fallback secrets, unvalidated manifest paths, unsafe HTML, missing tests, and silencer markers.</span></li>
          <li><strong>Interface design</strong><span>Checks contrast, heading hierarchy, focus outlines, inline style overload, and responsive layout patterns.</span></li>
          <li><strong>Copywriting</strong><span>Highlights placeholder wording, generic hype, wordy phrasing, redundant headings, and ambiguous buttons.</span></li>
          <li><strong>Product simplicity</strong><span>Maps reachable pages, dead-end flows, duplicate screens, and essential auth/payment safeguards to keep.</span></li>
        </ul>
        <p class="section-link"><a href="/methodology/">How the checks work and what they cover</a></p>
      </div>

      <div>
        <article class="finding high">
          <div class="finding-head">
            <span class="sev high">High</span>
            <span class="area-tag">Engineering quality</span>
            <h3>Example finding: Interpolated shell clone in runtime installer</h3>
          </div>
          <dl>
            <div class="row"><dt>Why it matters</dt><dd>External URLs or branch arguments concatenated into shell strings allow arbitrary command execution.</dd></div>
            <div class="row"><dt>What to change</dt><dd>Pass static binary arguments via <code>execFile</code> / <code>spawn</code> with an explicit array and <code>shell: false</code>.</dd></div>
            <div class="row"><dt>Scope note</dt><dd>Shown in full on both SlopCheck Free and SlopCheck A$79 with copyable coding-agent prompts.</dd></div>
          </dl>
        </article>
      </div>
    </div>
  </section>

  <section id="report" class="block wrap">
    <div class="split-band offer-band">
      <div>
        <h2>When to upgrade to the A$79 system assessment</h2>
        <p class="section-lede">
          Use SlopCheck Free for a quick single-repository check. Upgrade when you want complete codebase coverage, connected multi-repository analysis, and a shareable PDF report with a prioritised remediation backlog.
        </p>
        <div class="deliverable-stack">
          <article class="deliverable-item">
            <h3>1. Connected multi-repository analysis</h3>
            <p>Assess a frontend, backend, and supporting repositories together to catch cross-repo API mismatches, dependency drift, and broken contracts.</p>
          </article>
          <article class="deliverable-item">
            <h3>2. Deeper checks and shareable deliverables</h3>
            <p>Adds full-tree security, dependency vulnerability, and static code analysis, delivered as a consolidated PDF report, prioritised remediation backlog, and JSON evidence. <a href="/methodology/">See full tool list</a>.</p>
          </article>
        </div>
        <p class="section-link">
          <a href="/sample-report/">Inspect a full sample output</a> · <a href="/report/">Prepare multi-repo check or buy A$79</a>
        </p>
      </div>

      <article class="offer primary">
        <div class="offer-top">
          <h3>Comprehensive Assessment</h3>
          <p class="price">A$79 <small>one-time payment, inc GST</small></p>
        </div>
        <ul>
          <li>Single repository (up to 1,500 files) or connected multi-repo system (up to 10 repos / 2,500 files)</li>
          <li>Full-tree security, vulnerability, architecture, UI, and copywriting analysis</li>
          <li>Consolidated PDF report, prioritised remediation backlog, and structured JSON evidence</li>
          <li>Delivered by email within 30 to 90 minutes, with private source deleted after analysis</li>
        </ul>
        <div class="offer-actions">
          <a class="btn" href="${STRIPE_URL}" ${upgradeFunnel('intent-page')}>Get my assessment</a>
          <a class="btn ghost" href="/report/#precheck">Multi-repo / ZIP pre-check</a>
          <a href="#invoice" data-funnel="lead_form_viewed">Request an invoice</a>
        </div>
        <p class="fine">
          <a href="/terms/">Terms of sale</a> · <a href="/terms/#privacy">Privacy</a> · <a href="/terms/#refunds">Refund policy</a> (automatic refund if a repository cannot be read).
        </p>
      </article>
    </div>
  </section>

  <aside class="wrap narrow assessment-activity">
    <p class="fine"><strong id="assessment-activity-count" data-research-assessments="${benchmarkAssessments}">${1 + benchmarkAssessments}</strong> <span id="assessment-activity-label">example and benchmark assessments recorded</span></p>
  </aside>

  <section id="invoice" class="block wrap narrow">
    <h2>Request the A$79 report by invoice</h2>
    <p>
      Send the repository and the email address to use. We will reply with an
      invoice and delivery details. Nothing is charged here.
    </p>
    <form id="leadForm" class="lead-form" action="mailto:reports@axionventures.com.au"
          method="post" enctype="text/plain"
          data-funnel-submit="lead_email_submitted"
          data-funnel-props='{"rail":"invoice"}'>
      <label>Repository URL or owner/repo
        <input name="repo" type="text" required autocomplete="off" placeholder="owner/repo"></label>
      <label>Email for the invoice
        <input name="email" type="email" required autocomplete="email" placeholder="you@example.com"></label>
      <label>Anything to know? (optional)
        <textarea name="note" rows="2" maxlength="2000"></textarea></label>
      <button type="submit" class="btn">Request an invoice</button>
    </form>
    <p id="leadStatus" role="status"></p>
    <p class="fine">
      Prefer email? Write to
      <a href="mailto:reports@axionventures.com.au">reports@axionventures.com.au</a>.
    </p>
  </section>

  <section class="block wrap">
    <div class="proof-strip">
      <div>
        <h2>Inspect a live sample or run it in CI</h2>
        <p>Download sample PDF, Markdown backlog, and JSON evidence outputs, or enforce checks on pull requests with the free GitHub Action.</p>
      </div>
      <div class="proof-actions">
        <a class="btn ghost" href="/sample-report/">View sample output</a>
        <a class="btn ghost" href="/ci/">Install GitHub Action</a>
      </div>
    </div>
    <p class="fine"><a href="/guides/production-readiness/">Production readiness checklist</a> · <a href="/guides/codebase-handover/">Codebase handover checklist</a></p>
  </section>`;

  return renderPage({
    title: "Free AI Code Quality Scanner | SlopCheck",
    description:
      "Scan an AI-built codebase free in your browser. Check a public GitHub repository or a private ZIP without an account. Your ZIP stays on your device.",
    canonicalPath: "/",
    activeNav: "/",
    ogTitle: "Free Code Quality Scanner for AI-Built Apps | SlopCheck",
    jsonLd: HOME_SCHEMA,
    skipTarget: "#scan-form",
    skipLabel: "Skip to the scan form",
    mainHtml,
    scripts: ["/app.js", "/activity.js"],
  });
}
