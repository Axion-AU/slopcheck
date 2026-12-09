import { renderPage, SITE_URL } from "../layout.js";

export function renderMethodologyPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Methodology, benchmark calibration, and scope boundaries</h1>
    <p class="lede">
      SlopCheck runs deterministic static analysis of source text, package manifests, and system contracts across four areas. Free and paid assessments share one methodology and verdict system; container scanners extend depth where native binaries and live advisories are needed.
    </p>
  </section>

  <section class="block wrap narrow prose">
    <h2>Unified four-area methodology</h2>
    <p>Both SlopCheck Free and the A$79 assessment evaluate four areas using identical verdicts (<code>Fix now</code>, <code>Investigate</code>, <code>Simplify</code>, <code>Working well</code>, <code>Partial coverage</code>, and <code>Not applicable</code>):</p>
    <ul>
      <li><strong>Engineering quality:</strong> Command injection, SQL injection, path traversal, unsafe HTML or eval, weak hashing, open redirects, SSRF, hardcoded credentials, TypeScript strictness and suppressions, CI test gates, dependency drift, and module cycles.</li>
      <li><strong>Interface design:</strong> Contrast, heading hierarchy, focus states, decorative style overload, and responsive markup across HTML, Astro, JSX/TSX, Vue, Svelte, and CSS.</li>
      <li><strong>Copywriting:</strong> Unfinished placeholder wording, vague marketing claims, redundant headings, weak button labels, and dense instructional prose outside comments and tests.</li>
      <li><strong>Product simplicity and user journeys:</strong> Reachable pages, dead-end routes, duplicate workflows, subsystem responsibilities, and preservation of essential auth, consent, and payment safeguards.</li>
    </ul>

    <h2>Multi-repository contract detection</h2>
    <p>
      For connected systems (such as a frontend, backend, and extension repository, or mixed URL and ZIP inputs), SlopCheck applies deterministic structural matching. It combines normalised identifier matching, TF-IDF similarity, MinHash signatures, API route contracts, shared data models, host <code>tsconfig</code> aliases, and extension manifest fields. Unrelated repositories are blocked before paid checkout, and ambiguous pairs prompt for brief clarification.
    </p>

    <h2>Benchmark calibration and held-out validation</h2>
    <p>
      SlopCheck calibrates its detectors against independent suites separated from held-out validation sets. Machine-readable outputs are published at <a href="/benchmarks/results.json"><code>/benchmarks/results.json</code></a>. CWE, OWASP Benchmark, and OWASP ASVS references are used solely for classification and regression testing, and never imply OWASP endorsement.
    </p>
    <div class="table-wrap">
      <table class="compare-table">
        <thead>
          <tr>
            <th>Benchmark / Source</th>
            <th>Role &amp; Split</th>
            <th>Before</th>
            <th>After (Held-Out)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th><code>qualityclouds/state-of-ai-code-2026</code> (CC-BY-4.0)</th>
            <td>Aggregate empirical prior across 424 projects (21.6M LOC, 14% leaked secrets, 87% security findings overall, 99% Lovable). Not used as labelled test cases.</td>
            <td>Reference prior</td>
            <td>Empirical prevalence baseline</td>
          </tr>
          <tr>
            <th>OWASP BenchmarkPython v0.1 (1,230 cases, GPL-3.0)</th>
            <td>Stratified 70/30 split (861 calibration, 369 held-out) across 14 categories.</td>
            <td>0.0% recall (0/135)</td>
            <td>78.5% recall overall (106/135), 15.8% FPR, +0.6271 Youden; 98.2% recall across 10 supported CWEs</td>
          </tr>
          <tr>
            <th>Expanded JS/TS security suite (44 cases, 9 CWEs)</th>
            <td>26 calibration and 18 held-out cases supplementing NIST SARD (which has no JS/TS or Python suites).</td>
            <td>30.0% recall (3/10)</td>
            <td>100.0% recall (10/10), 0.0% FPR (0/8) on both Free and Paid</td>
          </tr>
          <tr>
            <th>Four-area quality suite (16 fixtures)</th>
            <td>8 calibration and 8 held-out positive/negative fixtures for Architecture, UI, Copywriting, and Product Simplicity.</td>
            <td>Baseline</td>
            <td>100.0% precision, 100.0% recall, 0.0% FPR</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p>
      Four BenchmarkPython categories (<code>ldapi</code>, <code>trustbound</code>, <code>xpathi</code>, <code>xxe</code>) remain outside SlopCheck's current detector scope and are reported as unsupported.
    </p>

    <h2>Reproducible offline fixture run (9 December 2026)</h2>
    <p>We reran the offline smoke suite against SlopCheck revision <code>9f1c71457a3817e9d2c4937a388d739e30de36eb</code>. It evaluates the repository-maintained fixtures without fetching external repositories. These results describe this fixture suite; they are not estimates of detection rates in customer code.</p>
    <div class="table-wrap">
      <table class="compare-table">
        <thead><tr><th>Suite and split</th><th>Cases</th><th>Detected labelled positives</th><th>Flagged negative controls</th></tr></thead>
        <tbody>
          <tr><th>JS/TS security, calibration</th><td>26 (14 positive, 12 negative)</td><td>14/14</td><td>0/12</td></tr>
          <tr><th>JS/TS security, held-out</th><td>18 (10 positive, 8 negative)</td><td>10/10</td><td>0/8</td></tr>
          <tr><th>Four-area quality, calibration</th><td>8 (4 positive, 4 negative)</td><td>4/4</td><td>0/4</td></tr>
          <tr><th>Four-area quality, held-out</th><td>8 (4 positive, 4 negative)</td><td>4/4</td><td>0/4</td></tr>
        </tbody>
      </table>
    </div>
    <p>The JS/TS fixtures cover nine CWE classes. The quality fixtures cover architecture and maintainability, interface design, copywriting, and product simplicity. The positive and negative labels describe intentionally constructed examples; they are not independent labels from production systems. Perfect results on these small, curated suites do not establish general accuracy, security assurance, or production readiness.</p>
    <p>Reproduce the offline run from the repository root with <code>node scripts/eval-benchmark.mjs --mode=smoke</code>. It writes the detailed output to <a href="/benchmarks/results.json"><code>/benchmarks/results.json</code></a>. The fixture files are maintained in this repository; this report grants no separate reuse licence. Ask Axion before republishing them. Full mode fetches pinned external repositories and is reported separately; it was not part of this offline run.</p>

    <h2>Free browser vs Paid full-tree benchmark comparison</h2>
    <p>Evaluated identically across pinned public repositories (without external advisory binaries in offline mode):</p>
    <div class="table-wrap">
      <table class="compare-table">
        <thead>
          <tr>
            <th>Repository</th>
            <th>Role</th>
            <th>Free Browser (250-file cap)</th>
            <th>Paid Full-Tree</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th><code>expressjs/express</code></th>
            <td>Mature Node OSS control</td>
            <td>146/216 files (67.6%), 103 ms, 0 security findings</td>
            <td>216/216 files (100.0%), 384 ms, 0 security findings</td>
          </tr>
          <tr>
            <th><code>pallets/flask</code></th>
            <td>Mature Python OSS control</td>
            <td>87/236 paths (36.9%), 37 ms, 0 security findings</td>
            <td>231/236 paths (97.9%), 488 ms, 0 security findings</td>
          </tr>
          <tr>
            <th><code>juice-shop/juice-shop</code></th>
            <td>Vulnerable Node/TS OSS</td>
            <td>250/1,500 paths (16.7%), 20.3 s, 7 confirmed + 1 inferred (4 CWEs)</td>
            <td>1,206/1,500 paths (80.4%), 5.8 s, 23 confirmed + 32 inferred (7 CWEs)</td>
          </tr>
        </tbody>
      </table>
    </div>

    <h2>Language coverage and hard limits</h2>
    <ul>
      <li><strong>Strongest static coverage:</strong> JavaScript, TypeScript, Astro, HTML/CSS/SCSS, JSX/TSX, Python, package manifests/lockfiles, Dockerfiles, and GitHub Actions CI.</li>
      <li><strong>Explicit partial coverage:</strong> Repositories containing Java (including <code>OWASP-Benchmark/BenchmarkJava</code>, GPL-2.0), C, C++, C#/.NET, Go, Rust, Ruby, PHP, or Shell receive manifest, configuration, complexity, and structural checks rather than compiler taint tracing, and surface a <code>Language coverage limitation</code> notice.</li>
      <li><strong>Free browser vs Paid container caps:</strong> Free browser checks inspect up to 250 prioritised GitHub files (3 MB) or 500 local ZIP text files (6 MB) in your browser with zero source upload. The A$79 assessment inspects up to 1,500 files (single repo, 8 MB) or 2,500 files (multi-repo system, 14 MB) using TypeScript AST, Python security, Gitleaks, OSV-Scanner, Opengrep, Oxlint, dependency-cruiser, Lizard, Ruff, Trivy, Impeccable, and Vale.</li>
      <li><strong>What static analysis cannot verify:</strong> Neither tier boots your application, executes submitted code, tests live infrastructure, or replaces penetration testing or legal advice.</li>
    </ul>
    <p class="cta-row">
      <a class="btn" href="/#scan-form">Run SlopCheck Free</a>
      <a class="btn ghost" href="/report/">Prepare an A$79 system assessment</a>
    </p>
  </section>`;

  return renderPage({
    title: "Methodology, benchmark calibration, and limits | SlopCheck",
    description:
      "Unified four-area methodology across SlopCheck Free and Paid, stratified OWASP BenchmarkPython and JS/TS calibration results, Free vs Paid coverage, and technical bounds.",
    canonicalPath: "/methodology/",
    activeNav: "/methodology/",
    ogTitle: "SlopCheck methodology, calibration, and scope boundaries",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "headline": "SlopCheck methodology, benchmark calibration, and scope boundaries",
      "url": `${SITE_URL}/methodology/`,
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
