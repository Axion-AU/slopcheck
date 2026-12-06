import { renderPage, STRIPE_URL, CHECKOUT_ENABLED } from "../layout.js";

export function renderReportPage() {
  const checkout = CHECKOUT_ENABLED
    ? `<a class="btn" href="${STRIPE_URL}">Buy the assessment (A$79)</a>`
    : "<p>Checkout is paused while we verify delivery.</p>";
  return renderPage({
    title: "A$79 engineering assessment | SlopCheck",
    description: "Find code you can simplify, see what needs attention, and give your engineer a backlog with source links.",
    canonicalPath: "/report/",
    activeNav: "/report/",
    mainHtml: `
      <section class="page-hero wrap">
        <h1>Find what you can simplify in your codebase</h1>
        <p class="lede">Get a plain-English engineering assessment of a public GitHub repository. See what is working, where code may be doing the same job twice, and what to check before removing it.</p>
        <div class="cta-row"><a class="btn ghost" href="/sample-report/">See a sample</a></div>
      </section>
      <section class="block wrap">
        <h2>What you receive</h2>
        <ul>
          <li>A PDF with the main findings, what to do first, and what to keep.</li>
          <li>A Markdown backlog with source links, suggested changes and ways to verify them.</li>
          <li>A JSON file with the evidence, source revision and coverage.</li>
        </ul>
        <p>The review records the commit it read. It reads up to 1,500 text files and 8 MB of text and explains what it left out. It looks for supported source patterns and checks configuration. It does not run your application.</p>
      </section>
      <section id="purchase" class="block wrap" data-analytics-price-view data-analytics-props='{"price":79,"currency":"AUD","tier":"full-tree-report","placement":"report-page"}'>
        <h2>A$79 per assessment</h2>
        <p>One payment, including GST. You receive an immediate order confirmation email; the automated assessment runs right away and emails your files within 30 to 90 minutes. Use a public GitHub repository.</p>
        ${checkout}
        <p><a href="/terms/">Read the terms of sale</a></p>
      </section>`,
  });
}
