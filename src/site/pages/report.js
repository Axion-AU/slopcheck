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
        <p class="lede">Get a plain-English engineering assessment of one or two projects. See what each one appears to be, where the same work is done twice, which copy is authoritative, and what to check before removing it. This is automated triage to decide whether a deeper review is worth paying for. It is not a security audit, a guarantee, or the full discovery and remediation engagement.</p>
        <div class="cta-row"><a class="btn ghost" href="/sample-report/">See a sample</a></div>
      </section>
      <section class="block wrap">
        <h2>What you receive</h2>
        <ul>
          <li>A PDF with each project's purpose, the combined findings, what to do first, and what to keep.</li>
          <li>A cross-project comparison: files present in both projects, files with identical contents, and competing versions of the same file.</li>
          <li>A Markdown backlog with source links, an ordered decision queue, suggested changes and ways to verify them.</li>
          <li>A JSON file with the evidence, source revision and coverage per project.</li>
        </ul>
        <p>Every observation keeps the project and file path it came from, so a finding is never floating free of its source. The review records the commit or archive it read, reads up to 1,500 text files per project and 8 MB of text, and explains what it left out. It looks for supported source patterns and checks configuration. It does not run your application.</p>
      </section>
      <section id="purchase" class="block wrap">
        <h2>A$79 per assessment</h2>
        <p>One payment, including GST, covers one combined assessment of up to two projects. You receive an immediate order confirmation email; the automated assessment runs right away and emails your files within 30 to 90 minutes. Submit public GitHub repository addresses, or one ZIP with a folder per project.</p>
        ${checkout}
        <p><a href="/terms/">Read the terms of sale</a></p>
      </section>`,
  });
}
