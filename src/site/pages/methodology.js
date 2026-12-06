import { renderPage, SITE_URL } from "../layout.js";

export function renderMethodologyPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Methodology and scope boundaries</h1>
    <p class="lede">
      Slopcheck is deterministic static analysis of source text and repository configuration. Every check ties directly to an observed file or tree count and never fabricates confidence.
    </p>
  </section>

  <section class="block wrap narrow prose">
    <h2>What the 11 core structural checks inspect</h2>
    <ul>
      <li><strong>Test presence and density:</strong> Checks for test files across Jest, Vitest, Node test runner, pytest, Go, Ruby, and Rust conventions alongside real test scripts in <code>package.json</code>.</li>
      <li><strong>TypeScript escapes and strict mode:</strong> Counts <code>@ts-ignore</code> and <code>@ts-expect-error</code> directives plus <code>as any</code> casts (after stripping comments, strings, and regex literals) and parses JSONC <code>tsconfig.json</code> for <code>strict: true</code>.</li>
      <li><strong>Secrets and environment files:</strong> Flags committed non-example <code>.env</code> files outside fixture directories and key-shaped literals or provider token prefixes in non-documentation files.</li>
      <li><strong>Build hygiene and lockfiles:</strong> Detects committed build or dependency folders (<code>node_modules/</code>, <code>dist/</code>, <code>build/</code>, <code>.next/</code>, <code>coverage/</code>, <code>.cloudflare/</code>, <code>.wrangler/</code>) and flags missing or competing lockfiles.</li>
      <li><strong>Unsafe HTML and dynamic execution:</strong> Detects <code>dangerouslySetInnerHTML</code>, direct <code>innerHTML</code>/<code>outerHTML</code> assignments, <code>insertAdjacentHTML</code>, <code>document.write</code>, <code>eval(</code>, and <code>new Function(</code> in stripped source.</li>
      <li><strong>Oversized source files:</strong> Flags source modules exceeding 900 logical lines as cohesion and review-risk signals.</li>
    </ul>

    <h2>Multi-tool paid A$79 assessment pipeline</h2>
    <p>
      The automated A$79 assessment runs inside an isolated container across four complementary areas: engineering quality, interface design, copywriting, and product simplicity and user journeys.
    </p>
    <ul>
      <li><strong>Repository classification:</strong> Identifies languages, frameworks, package managers, application type (commercial web app, API service, CLI tool, or governance software), inherited <code>tsconfig.json</code> presets such as <code>astro/tsconfigs/strict</code>, and file roles (production, test, verification script, fixture, framework entrypoint).</li>
      <li><strong>Engineering, UI, copywriting, and journey analysis:</strong> Runs Gitleaks, Opengrep (<code>gitlab-sast-rules-mit</code>), OSV-Scanner, TypeScript Compiler AST, Oxlint, dependency-cruiser, Lizard, Impeccable UI detection, Vale prose rules, Trivy Config, Ruff, and deterministic deletion-test checks for redundant abstractions, duplicated logic, and unnecessary product complexity.</li>
      <li><strong>Confirmed problems vs justified trade-offs:</strong> Synthetic tokens in test or verification harnesses downgrade cleanly, non-commercial repositories skip commercial growth checks, and purposeful-inclusion rules identify what should remain untouched.</li>
      <li><strong>Scanner execution coverage:</strong> Every report lists the scanners that ran, why any scanner did not apply, and any coverage gap explicitly rather than reporting missing coverage as zero findings.</li>
    </ul>

    <h2>Free browser risk index polarity and bands</h2>
    <p>
      For the free 40-file browser scan, the 0 to 100 figure is a <strong>structural risk index, not a quality score</strong>. Lower is better: <code>0</code> means no checked structural risk signals fired; <code>100</code> is the maximum risk index. Any single high-severity finding floors the severity band at <code>medium</code> regardless of point total. The paid A$79 assessment replaces that numeric index with explicit verdicts across the four areas (<code>Fix now</code>, <code>Investigate</code>, <code>Simplify</code>, and <code>Keep as is</code>).
    </p>
    <ul>
      <li><strong>0 to 14:</strong> Lowest structural risk index (usual checked failure patterns are absent)</li>
      <li><strong>15 to 29:</strong> Low-to-moderate risk index (address flagged items before release)</li>
      <li><strong>30 to 49:</strong> Elevated risk index (fix before customer launch)</li>
      <li><strong>50 to 69:</strong> High risk index (structural remediation needed)</li>
      <li><strong>70 to 100:</strong> Critical risk index (do not ship without structural fixes)</li>
    </ul>

    <h2>Technical caps and material boundaries</h2>
    <ul>
      <li><strong>Free browser scan cap:</strong> Reads the file tree and up to 40 sampled files (80 KB per file, 600 KB total) from the default branch without scanning lockfile advisories or cloning binaries. Anonymous GitHub API requests are capped by GitHub at 60 requests per hour per IP (one scan uses two requests).</li>
      <li><strong>Automated A$79 tarball cap:</strong> Downloads the public default branch archive inside a read-only container without network egress or executing repository scripts, reads up to 1,500 text files (256 KB per file, 8 MB total text, 40 MB compressed cap), and discards extracted files immediately after generating both outputs. Customer source code is not sent to external LLM APIs by default.</li>
      <li><strong>What static analysis cannot establish:</strong> Slopcheck does not build or boot the application, run test suites, test login flows, probe live databases or Supabase RLS policies, or rewrite git history. It is not a security audit, penetration test, or legal advice.</li>
    </ul>
    <p class="cta-row">
      <a class="btn" href="/#scan-form">Run free browser scan</a>
      <a class="btn ghost" href="/report/">See the A$79 report details</a>
    </p>
  </section>`;

  return renderPage({
    title: "Methodology and limits | Slopcheck",
    description:
      "How Slopcheck inspects repositories: the 11 core checks, full-tree architecture and CI audits, scoring bands, technical caps, and static-analysis limits.",
    canonicalPath: "/methodology/",
    activeNav: "/methodology/",
    ogTitle: "Slopcheck methodology and scope boundaries",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "headline": "Slopcheck methodology and scope boundaries",
      "url": `${SITE_URL}/methodology/`,
      "inLanguage": "en-AU",
    },
    mainHtml,
  });
}
