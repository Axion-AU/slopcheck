import { renderPage, SITE_URL, STRIPE_URL, CHECKOUT_ENABLED } from "../layout.js";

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
      "name": "Slopcheck",
      "url": `${SITE_URL}/`,
      "publisher": { "@id": "https://axionventures.com.au/#organization" },
      "inLanguage": "en-AU",
    },
    {
      "@type": "SoftwareApplication",
      "name": "Slopcheck",
      "applicationCategory": "DeveloperApplication",
      "operatingSystem": "Web",
      "url": `${SITE_URL}/`,
      "description":
        "Free browser structural scan for public GitHub repositories, paired with an automated A$79 full-tree PDF report and Markdown engineering ticket backlog.",
      "offers": [
        {
          "@type": "Offer",
          "name": "Free browser scan",
          "price": "0",
          "priceCurrency": "AUD",
          "availability": "https://schema.org/InStock",
          "description":
            "40-file browser scan calculating a 0-100 structural risk index (lower is better) across 11 signals with clickable GitHub file links.",
        },
        {
          "@type": "Offer",
          "name": "Engineering assessment",
          "price": "79",
          "priceCurrency": "AUD",
          "availability": CHECKOUT_ENABLED ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
          "url": new URL(STRIPE_URL, SITE_URL).toString(),
          "description":
            "Automated full-tree A$79 assessment covering engineering quality, interface design, copywriting, and product simplicity, delivered as a PDF report, Markdown backlog, and JSON evidence.",
        },
      ],
    },
  ],
};

export function renderHomePage() {
  const mainHtml = `  <section class="hero wrap">
    <h1>See what a codebase costs to own</h1>
    <p class="lede">
      Paste a public GitHub repository to check the structural habits that slow maintenance: missing tests, silenced type checks, committed secrets, and untracked installs. Every finding links directly to the file behind it.
    </p>

    <form id="scan-form" class="scanbar" autocomplete="off" novalidate>
      <label class="sr-only" for="repo-input">Public GitHub repository</label>
      <span class="prefix" aria-hidden="true">github.com/</span>
      <input id="repo-input" name="repo" type="text" placeholder="owner/repository" spellcheck="false" autocapitalize="off" autocorrect="off" required aria-describedby="scan-hint">
      <button type="submit" id="scan-btn">Scan repo</button>
    </form>
    <div class="scan-meta">
      <p class="hint" id="scan-hint">
        Runs in your browser against public GitHub repositories. No signup or storage.
      </p>
    </div>

    <div id="progress" class="progress" role="status" aria-live="polite" hidden>
      <p class="progress-label" id="progress-label"></p>
      <div class="progress-track" aria-hidden="true"><div class="progress-fill" id="progress-fill"></div></div>
    </div>
    <div id="error" class="notice error" role="alert" hidden></div>
    <noscript>
      <p class="notice error">Slopcheck needs JavaScript enabled to read a repository in your browser.</p>
    </noscript>
  </section>

  <section id="result" class="result wrap" hidden aria-labelledby="result-heading">
    <h2 id="result-heading" class="sr-only" tabindex="-1">Scan result</h2>

    <div class="scorecard" id="scorecard">
      <div class="gauge" id="gauge" data-band="low">
        <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
          <circle class="track" cx="60" cy="60" r="52"></circle>
          <circle class="fill" id="gauge-fill" cx="60" cy="60" r="52"></circle>
        </svg>
        <p class="score" aria-hidden="true"><span id="score-value">0</span><small>/100</small></p>
        <p class="sr-only" id="score-sr">Risk index 0 out of 100 (lower is better).</p>
      </div>

      <div class="verdict">
        <p class="repo-line">
          <a id="repo-link" href="https://github.com" target="_blank" rel="noopener noreferrer"><span id="repo-name">owner/repository</span></a>
          <span class="repo-note">Browser scan (40-file sample)</span>
        </p>
        <p class="grade-line"><span class="grade-label">Risk index (0 = lowest risk, lower is better)</span> <strong id="grade-value">-</strong></p>
        <p class="summary" id="summary"></p>
        <ul class="tally" id="tally"></ul>
        <p class="coverage" id="coverage"></p>
      </div>
    </div>

    <div class="findings-head">
      <h2 id="findings-title">Findings</h2>
      <p>Confidence states how reliable the observation is; every item links to GitHub evidence.</p>
    </div>
    <div id="findings" class="findings"></div>

    <div class="share" id="share" hidden>
      <label for="share-link">Share or save this scan</label>
      <div class="share-row">
        <input id="share-link" type="text" readonly aria-describedby="copy-status">
        <button type="button" id="copy-btn" class="btn-secondary">Copy link</button>
        <button type="button" id="copy-summary-btn" class="btn-secondary">Copy summary</button>
        <button type="button" id="print-btn" class="btn-secondary">Print report</button>
      </div>
      <p id="copy-status" class="copy-status" role="status" aria-live="polite"></p>
    </div>

    <div class="result-cta" id="result-cta">
      <div class="result-cta-copy">
        <p id="result-cta-title"><strong>Turn the full repository into a remediation plan</strong></p>
        <p id="result-cta-detail">The automated A$79 report inspects the complete file tree (up to 1,500 files), audits CI and module seams, and emails a PDF plus a Wave 1 to 3 Markdown backlog.</p>
      </div>
      <div class="result-cta-actions">
        <a class="btn" href="${STRIPE_URL}">Buy the report (A$79)</a>
        <button type="button" id="copy-repo-url-btn" class="btn-secondary">Copy repo URL</button>
        <a class="btn ghost" href="/sample-report/">Inspect sample output</a>
      </div>
    </div>
  </section>

  <section class="block wrap">
    <div class="split-band">
      <div>
        <h2>Clear evidence on every check</h2>
        <p class="section-lede">
          When scoping a takeover or deciding whether to keep building, vague scores waste time. Each finding names what was checked, why it adds cost, and the exact files behind it.
        </p>
        <ul class="check-index">
          <li><strong>Tests and verification</strong><span>Flags missing test suites or sparse coverage against the source count.</span></li>
          <li><strong>Type integrity</strong><span>Counts <code>@ts-ignore</code>, <code>@ts-expect-error</code>, <code>as any</code>, and <code>strict</code> disabled.</span></li>
          <li><strong>Secrets and config</strong><span>Finds committed <code>.env</code> files and key-shaped literals in source files.</span></li>
          <li><strong>Build hygiene</strong><span>Detects missing or conflicting lockfiles and committed build folders.</span></li>
          <li><strong>Unsafe sinks and cohesion</strong><span>Flags raw HTML injection, <code>eval</code>, and files over 900 lines.</span></li>
        </ul>
        <p class="section-link"><a href="/methodology/">Read the full check list and methodology</a></p>
      </div>

      <div>
        <article class="finding high">
          <div class="finding-head">
            <span class="sev high">High</span>
            <h3>Example finding: Checkout routes without automated tests</h3>
          </div>
          <dl>
            <div class="row"><dt>Checked</dt><dd>Sampled <code>example/checkout-app</code> source modules, route handlers, and <code>package.json</code> test scripts.</dd></div>
            <div class="row"><dt>Practical consequence</dt><dd>Billing and webhook regressions depend on manual clicking before deploy rather than repeatable automated assertions.</dd></div>
            <div class="row"><dt>Confidence</dt><dd>High</dd></div>
            <div class="row"><dt>Justification &amp; limits</dt><dd>Distinguishes early prototypes from production checkouts; paid assessments also inspect CI gates and leave intentional trade-offs alone.</dd></div>
          </dl>
        </article>
      </div>
    </div>
  </section>

  <section id="report" class="block wrap">
    <div class="split-band offer-band">
      <div>
        <h2>Need a full four-area engineering assessment?</h2>
        <p class="section-lede">
          The free browser scan checks a 40-file sample against 11 structural signals. The automated A$79 assessment inspects the complete repository tree across four complementary areas: engineering quality, interface design, copywriting, and product simplicity.
        </p>
        <div class="deliverable-stack">
          <article class="deliverable-item">
            <h3>1. Client-ready PDF report</h3>
            <p>Full-tree assessment up to 1,500 files with an executive verdict, what should remain unchanged, architecture and CI findings, UI and copy review, and lockfile licence inventory.</p>
          </article>
          <article class="deliverable-item">
            <h3>2. Ordered Markdown backlog and JSON evidence</h3>
            <p>Wave 1 to 3 tickets with blocking edges, effort estimates, exact file links, verification steps, and coding-agent prompts, plus machine-readable JSON evidence.</p>
          </article>
        </div>
        <p class="section-link">
          <a href="/sample-report/">Inspect a full live sample output</a> · <a href="/report/">Read everything inside the A$79 package</a>
        </p>
      </div>

      <article class="offer primary">
        <div class="offer-top">
          <span class="badge">Automated delivery</span>
          <h3>Four-area assessment and ticket backlog</h3>
          <p class="price">A$79 <small>one-off, inc GST</small></p>
        </div>
        <ul>
          <li>Assesses engineering quality, interface design, copywriting, and user-journey simplicity up to 1,500 files</li>
          <li>Runs Gitleaks, OSV-Scanner, Opengrep, TypeScript AST, Oxlint, dependency-cruiser, Lizard, Impeccable, and Vale</li>
          <li>Distinguishes confirmed problems and justified simplifications from intentional trade-offs you should keep</li>
          <li>Immediate order confirmation email, with PDF, Markdown backlog, and JSON evidence emailed within 30 to 90 minutes</li>
        </ul>
        <div class="offer-actions">
          <a class="btn" href="${STRIPE_URL}">Buy the report (A$79)</a>
          <a class="btn ghost" href="/sample-report/">View sample report</a>
        </div>
        <p class="fine">
          Refunded in full automatically if the repository cannot be read; 14-day refund if not delivered as described. Static analysis only (<a href="/terms/">terms</a>, <a href="/methodology/">methodology</a>).
        </p>
      </article>
    </div>
  </section>

  <section class="block wrap">
    <div class="proof-strip">
      <div>
        <h2>Inspect a live sample or run it in CI</h2>
        <p>Download the PDF, Markdown backlog, and JSON evidence from a synthetic fixture repository, or add structural checks to pull requests with the free GitHub Action.</p>
      </div>
      <div class="proof-actions">
        <a class="btn ghost" href="/sample-report/">View sample output</a>
        <a class="btn ghost" href="/ci/">Install GitHub Action</a>
      </div>
    </div>
  </section>`;

  return renderPage({
    title: "Slopcheck: codebase risk scan and engineering ticket backlog",
    description:
      "Scan any public GitHub repository free in your browser for structural risk, or preview the A$79 engineering assessment and backlog.",
    canonicalPath: "/",
    activeNav: "/",
    ogTitle: "Slopcheck: codebase risk scan and engineering ticket backlog",
    jsonLd: HOME_SCHEMA,
    skipTarget: "#scan-form",
    skipLabel: "Skip to the scan form",
    mainHtml,
    scripts: ["/app.js"],
  });
}
