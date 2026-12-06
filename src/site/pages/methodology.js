import { renderPage, SITE_URL } from "../layout.js";

export function renderMethodologyPage() {
  const mainHtml = `  <section class="page-hero wrap narrow">
    <h1>Methodology, accuracy calibration, and scope boundaries</h1>
    <p class="lede">
      SlopCheck runs deterministic static analysis of source text, package manifests, and system contracts across four areas. Free and paid assessments share one methodology and verdict system; container scanners extend depth where native binaries and live advisories are required.
    </p>
  </section>

  <section class="block wrap narrow prose">
    <h2>Unified four-area methodology (Free and Paid)</h2>
    <p>Both SlopCheck Free and the A$79 assessment evaluate four complementary areas using identical verdicts (<code>Fix now</code>, <code>Investigate</code>, <code>Simplify</code>, <code>Working well</code>, <code>Partial coverage</code>, and <code>Not applicable</code>):</p>
    <ul>
      <li><strong>Engineering quality:</strong> Command injection sinks, hardcoded fallback credentials, unvalidated external manifest paths, unsafe HTML/eval, CLI exit error propagation, type integrity (<code>tsconfig</code> preset resolution + suppressions), CI test gates, dependency drift, and runtime module architecture.</li>
      <li><strong>Interface design:</strong> Contrast, heading order, focus states, decorative style clutter, and responsive/accessible HTML, Astro, JSX/TSX, Vue, Svelte, and CSS inspection.</li>
      <li><strong>Copywriting:</strong> Unfinished placeholder wording, empty claims, redundant headings, weak button labels, and dense instructional prose outside comments and tests.</li>
      <li><strong>Product simplicity and user journeys:</strong> Reachable pages, dead-end routes, duplicate workflows, subsystem responsibilities, and preservation of essential auth, consent, and payment safeguards.</li>
    </ul>

    <h2>Multi-repository system &amp; extension contract detection</h2>
    <p>
      For connected software systems (frontend + backend + extension repositories or mixed URL + ZIP inputs), SlopCheck applies inference-free semantic and structural matching, combining identifier normalisation (excluding boilerplate framework keywords such as <code>discord.js</code> or <code>react</code>), TF-IDF similarity, MinHash signatures, API client-to-server route contracts, shared data models, host-stub <code>tsconfig</code> aliases, and extension manifests such as <code>info.json</code>. Unrelated repositories are flagged before payment rather than concatenated into an artificial report.
    </p>

    <h2>OWASP CWE / ASVS mapping &amp; independent benchmark corpus</h2>
    <p>
      Applicable security findings map deterministically to CWE identifiers and OWASP Application Security Verification Standard (ASVS) references (for example <code>CWE-78</code> OS Command Injection, <code>CWE-79</code> XSS, <code>CWE-22</code> Path Traversal, <code>CWE-798</code> Hardcoded Credentials, <code>CWE-1395</code> Vulnerable Components). We calibrate detector sensitivity and false-positive rejection using an open benchmark manifest covering paired vulnerable/remediated revisions, intentionally vulnerable apps, mature OSS projects, AI-generated code datasets (<code>qualityclouds/state-of-ai-code-2026</code> and <code>yueyueL/tech-debt-ai-coding</code>), and multi-repository host/extension systems.
    </p>
    <p>
      <strong>Non-endorsement boundary:</strong> CWE, OWASP Benchmark, and OWASP ASVS references are used solely as internal calibration standards and educational taxonomy links. SlopCheck does not imply OWASP certification, endorsement, or a comprehensive security audit. Machine-readable smoke metrics are published at <a href="/benchmarks/results.json"><code>/benchmarks/results.json</code></a>.
    </p>

    <h2>Language coverage &amp; technical limits</h2>
    <ul>
      <li><strong>Strongest static coverage:</strong> JavaScript, TypeScript, Astro, HTML/CSS/SCSS, JSX/TSX, Python, package manifests/lockfiles, Dockerfiles, and GitHub Actions CI.</li>
      <li><strong>Explicit partial coverage:</strong> Repositories dominated by C, C++, C#/.NET, Go, or Rust currently receive package, configuration, structural heuristic, and relationship analysis rather than full language-specific compiler taint tracing, and report <code>Partial coverage</code> honestly rather than claiming a clean pass.</li>
      <li><strong>Free browser vs Paid container caps:</strong> Free browser checks inspect up to 250 prioritised GitHub files (3 MB) or 500 local ZIP text files (6 MB) using pure-JS scanners with zero source retention. Paid A$79 runs inside isolated <code>--network=none</code> containers reading up to 1,500 files (single repo, 8 MB) or 2,500 files (multi-repo system, 14 MB) and runs native Gitleaks, OSV-Scanner CVE DB, Opengrep MIT SAST rules, Oxlint, dependency-cruiser, Lizard, Ruff, Trivy, Impeccable CLI, and Vale.</li>
      <li><strong>What static analysis cannot verify:</strong> Neither tier boots your application, executes untrusted submitted code, runs production database probes, or replaces penetration testing or legal counsel.</li>
    </ul>
    <p class="cta-row">
      <a class="btn" href="/#scan-form">Run SlopCheck Free</a>
      <a class="btn ghost" href="/report/">Prepare an A$79 system assessment</a>
    </p>
  </section>`;

  return renderPage({
    title: "Methodology, OWASP CWE/ASVS mapping, and limits | SlopCheck",
    description:
      "Unified four-area methodology across SlopCheck Free and Paid, multi-repo system contract matching, OWASP calibration limits, language coverage, and technical bounds.",
    canonicalPath: "/methodology/",
    activeNav: "/methodology/",
    ogTitle: "SlopCheck methodology and scope boundaries",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "headline": "SlopCheck methodology, OWASP calibration, and scope boundaries",
      "url": `${SITE_URL}/methodology/`,
      "inLanguage": "en-AU",
    },
    mainHtml,
  });
}
