import { ACTION_REPO_URL, renderPage, SITE_URL } from "../layout.js";

export function renderCiPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Run SlopCheck on every pull request</h1>
    <p class="lede">
      The free GitHub Action runs the 11 structural checks on pull requests, posts one continuously updated summary comment, and optionally fails CI above a chosen risk score.
    </p>
    <p class="cta-row">
      <a class="btn" href="${ACTION_REPO_URL}">View Action on GitHub</a>
      <a class="btn ghost" href="/">Run browser scan now</a>
    </p>
  </section>

  <section class="block wrap">
    <h2>Workflow setup</h2>
    <p class="section-lede">
      Add this file as <code>.github/workflows/slopcheck.yml</code> in any repository. It runs with zero external runtime dependencies and keeps PR discussions tidy by editing a single comment per pull request.
    </p>
    <div class="snippet-box">
      <pre class="snippet"><code id="ci-yaml">name: Slopcheck
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  slopcheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Axion-AU/slopcheck-action@v1
        with:
          threshold: 70</code></pre>
      <div class="snippet-actions">
        <button type="button" id="copy-yaml-btn" class="btn-secondary">Copy YAML</button>
        <span id="copy-yaml-status" class="muted" role="status" aria-live="polite"></span>
      </div>
    </div>
    <p class="snippet-note">MIT licensed. Makes zero outbound network calls during analysis.</p>
  </section>

  <section class="block wrap narrow prose">
    <h2>Recommended workflow options</h2>
    <ul>
      <li><strong>Risk-index threshold gating:</strong> The <code>threshold</code> parameter gates on the 0 to 100 structural risk index (where 0 is lowest risk and higher numbers indicate greater risk). Setting <code>threshold: 70</code> initially catches severe regressions without blocking legacy codebases; lower it as you work through your highest-priority findings.</li>
      <li><strong>Pair with test and type gates:</strong> SlopCheck checks structural risk, not compiler errors or unit tests. Keep <code>tsc --noEmit</code> and your test suite as required branch protections alongside it.</li>
    </ul>
  </section>`;

  return renderPage({
    title: "GitHub Action: run SlopCheck on pull requests | SlopCheck",
    description:
      "Install Axion-AU/slopcheck-action to check pull requests for missing tests, silenced TypeScript checks, committed secrets, and build output.",
    canonicalPath: "/ci/",
    activeNav: "/ci/",
    ogTitle: "SlopCheck GitHub Action for pull requests",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "headline": "Run Slopcheck on every pull request",
      "url": `${SITE_URL}/ci/`,
      "publisher": {
        "@type": "Organization",
        "@id": "https://axionventures.com.au/#organization",
        "name": "Axion Ventures",
        "url": "https://axionventures.com.au",
      },
      "inLanguage": "en-AU",
    },
    mainHtml,
    scripts: ["/ci.js"],
  });
}
