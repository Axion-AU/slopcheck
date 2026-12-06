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
            "40-file browser scan checking 11 structural signals with clickable GitHub file links and a shareable report URL.",
        },
        {
          "@type": "Offer",
          "name": "Engineering assessment",
          "price": "79",
          "priceCurrency": "AUD",
          "availability": CHECKOUT_ENABLED ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
          "url": new URL(STRIPE_URL, SITE_URL).toString(),
          "description":
            "Public GitHub assessment with a PDF, Markdown backlog and JSON evidence.",
        },
        {
          "@type": "Offer",
          "name": "Human review",
          "price": "490",
          "priceCurrency": "AUD",
          "availability": "https://schema.org/InStock",
          "description":
            "Manual codebase review by an engineer checking runtime boundaries, architecture, and automated scan findings via read-only access.",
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

    <form id="scan-form" class="scanbar" autocomplete="off" novalidate data-analytics-scan-form>
      <label class="sr-only" for="repo-input">Public GitHub repository</label>
      <span class="prefix" aria-hidden="true">github.com/</span>
      <input id="repo-input" name="repo" type="text" placeholder="owner/repository" spellcheck="false" autocapitalize="off" autocorrect="off" required aria-describedby="scan-hint">
      <button type="submit" id="scan-btn">Scan repo</button>
    </form>
    <div class="scan-meta">
      <p class="hint" id="scan-hint">
        Runs in your browser against public GitHub repositories. No signup or storage.
      </p>
      <button type="button" id="example-btn" class="link-btn" data-analytics-event="scan_started" data-analytics-props='{"repo_public":true,"source":"example"}'>Try Axion-AU/zetto</button>
    </div>

    <div id="progress" class="progress" role="status" aria-live="polite" hidden>
      <p class="progress-label" id="progress-label"></p>
      <div class="progress-track" aria-hidden="true"><div class="progress-fill" id="progress-fill"></div></div>
    </div>
    <div id="error" class="notice error" role="alert" hidden data-analytics-error=""></div>
    <noscript>
      <p class="notice error">Slopcheck needs JavaScript enabled to read a repository in your browser.</p>
    </noscript>
  </section>

  <section id="result" class="result wrap" hidden aria-labelledby="result-heading" data-analytics-result>
    <h2 id="result-heading" class="sr-only" tabindex="-1">Scan result</h2>

    <div class="scorecard" id="scorecard">
      <div class="gauge" id="gauge" data-band="low">
        <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
          <circle class="track" cx="60" cy="60" r="52"></circle>
          <circle class="fill" id="gauge-fill" cx="60" cy="60" r="52"></circle>
        </svg>
        <p class="score" aria-hidden="true"><span id="score-value">0</span><small>/100</small></p>
        <p class="sr-only" id="score-sr">Risk score 0 out of 100.</p>
      </div>

      <div class="verdict">
        <p class="repo-line">
          <a id="repo-link" href="https://github.com" target="_blank" rel="noopener noreferrer"><span id="repo-name">owner/repository</span></a>
          <span class="repo-note">Browser scan (40-file sample)</span>
        </p>
        <p class="grade-line"><span class="grade-label">Risk grade</span> <strong id="grade-value">-</strong></p>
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
        <button type="button" id="copy-btn" class="btn-secondary" data-analytics-event="result_shared" data-analytics-props='{"method":"link"}'>Copy link</button>
        <button type="button" id="copy-summary-btn" class="btn-secondary" data-analytics-event="result_shared" data-analytics-props='{"method":"summary"}'>Copy summary</button>
        <button type="button" id="print-btn" class="btn-secondary" data-analytics-event="result_shared" data-analytics-props='{"method":"print"}'>Print report</button>
      </div>
      <p id="copy-status" class="copy-status" role="status" aria-live="polite"></p>
    </div>

    <div class="result-cta" id="result-cta" data-analytics-price-view data-analytics-props='{"price":79,"currency":"AUD","tier":"full-tree-report","placement":"result-cta"}'>
      <div class="result-cta-copy">
        <p id="result-cta-title"><strong>Turn the full repository into a remediation plan</strong></p>
        <p id="result-cta-detail">The automated A$79 report inspects the complete file tree (up to 1,500 files), audits CI and module seams, and emails a PDF plus a Wave 1 to 3 Markdown backlog.</p>
      </div>
      <div class="result-cta-actions">
        <a class="btn" href="${STRIPE_URL}" data-analytics-event="checkout_started" data-analytics-props='{"price":79,"currency":"AUD","rail":"report-page","placement":"result-cta"}'>Buy the report (A$79)</a>
        <button type="button" id="copy-repo-url-btn" class="btn-secondary" data-analytics-event="result_shared" data-analytics-props='{"method":"repo_url"}'>Copy repo URL</button>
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
            <h3>Example finding: No test files in the repository</h3>
          </div>
          <dl>
            <div class="row"><dt>Checked</dt><dd>Scanned the tree of 49 files in <code>Axion-AU/zetto</code> and inspected <code>package.json</code> test scripts.</dd></div>
            <div class="row"><dt>Why it matters</dt><dd>1,642 lines of TypeScript have zero automated checks, so every release still depends on manual testing.</dd></div>
            <div class="row"><dt>Confidence</dt><dd>High</dd></div>
            <div class="row"><dt>Scope note</dt><dd>Presence check only; see <a href="/teardowns/zetto/">full Zetto teardown</a> for context.</dd></div>
          </dl>
        </article>
      </div>
    </div>
  </section>

  <section id="report" class="block wrap">
    <div class="split-band offer-band">
      <div>
        <h2>Need the complete tree assessed and turned into tickets?</h2>
        <p class="section-lede">
          The free browser scan gives you a quick 40-file read. When you need to brief a founder, scope a retainer, or hand an ordered work queue to an engineer or coding agent, see the paid engineering assessment.
        </p>
        <div class="deliverable-stack">
          <article class="deliverable-item">
            <h3>1. Forwardable PDF report</h3>
            <p>Full-tree inspection up to 1,500 files with an executive summary, posture guidance, architecture hotspot table, CI gate audit, UI/copy/SEO surface check, and lockfile licence inventory.</p>
          </article>
          <article class="deliverable-item">
            <h3>2. Ordered Markdown ticket backlog (SLOP-01+)</h3>
            <p>Wave 1 to 3 tickets with blocking dependencies, hour estimates, file evidence, checkable acceptance criteria, and ready-to-run coding-agent prompts.</p>
          </article>
        </div>
        <p class="section-link">
          <a href="/sample-report/">Inspect a full live sample output</a> · <a href="/report/" data-analytics-event="report_view_clicked" data-analytics-props='{"placement":"offer-section"}'>Read everything inside the A$79 package</a>
        </p>
      </div>

      <article class="offer primary" data-analytics-price-view data-analytics-props='{"price":79,"currency":"AUD","tier":"full-tree-report","placement":"home-offer"}'>
        <div class="offer-top">
          <span class="badge">Automated delivery</span>
          <h3>Full-tree report and ticket backlog</h3>
          <p class="price">A$79 <small>one-off, inc GST</small></p>
        </div>
        <ul>
          <li>Classifies framework, TypeScript preset, and file roles up to 1,500 files</li>
          <li>Runs Gitleaks, OSV-Scanner, TypeScript AST, Oxlint, dependency-cruiser, and Lizard</li>
          <li>Separates confirmed fixes from operator-verified investigations with explicit coverage status</li>
          <li>Emailed as both a PDF report and Markdown backlog; no external LLM code uploads</li>
        </ul>
        <div class="offer-actions">
          <a class="btn" href="${STRIPE_URL}" data-analytics-event="checkout_started" data-analytics-props='{"price":79,"currency":"AUD","rail":"report-page","placement":"home-offer"}'>Buy the report (A$79)</a>
          <a class="btn ghost" href="/sample-report/">View sample report</a>
        </div>
        <p class="fine">
          Refunded in full automatically if the repo cannot be read; 14-day refund if not delivered as described. Heuristic static analysis only (<a href="/terms/">terms</a>, <a href="/methodology/">methodology</a>).
        </p>
      </article>
    </div>
    <p class="muted offer-footnote">
      Working with a private repository? <a href="/report/#human-review" data-analytics-event="upgrade_intent" data-analytics-props='{"offer":"human-review","price":490,"currency":"AUD"}'>Request a one-off A$490 human review</a> via temporary read-only access.
    </p>
  </section>

  <section class="block wrap">
    <div class="proof-strip">
      <div>
        <h2>Run it continuously or inspect our own work</h2>
        <p>Add Slopcheck to pull requests with the free GitHub Action, or read the unedited teardown of our own app.</p>
      </div>
      <div class="proof-actions">
        <a class="btn ghost" href="/teardowns/zetto/">Read the Zetto teardown (19/100)</a>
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
