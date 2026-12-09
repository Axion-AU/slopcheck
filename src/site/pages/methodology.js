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
      For connected software systems (such as a frontend, backend, and extension repository, or mixed URL and ZIP inputs), SlopCheck applies deterministic semantic and structural matching. It combines normalised identifier matching, TF-IDF similarity, MinHash signatures, API route contracts, shared data models, host <code>tsconfig</code> aliases, and extension manifest fields. Unrelated repositories are rejected before paid assessment; ambiguous pairs (such as standalone utility libraries) prompt for brief customer clarification.
    </p>

    <h2>OWASP CWE / ASVS mapping, AST verification &amp; benchmark boundaries</h2>
    <p>
      In container and Node assessments, SlopCheck parses JavaScript and TypeScript modules in memory using the official TypeScript Compiler API alongside native scanners (Gitleaks, OSV-Scanner, Opengrep MIT SAST rules, Oxlint, dependency-cruiser, Lizard, Ruff, Trivy, Impeccable, and Vale). Where intra-file or browser heuristic checks cannot rule out upstream safeguards or promise rejections, findings are reported honestly as <strong>Investigate</strong> (inferred risk) rather than confirmed defects.
    </p>
    <p>
      Applicable security findings map deterministically to CWE identifiers and OWASP ASVS references (including <code>CWE-78</code> OS Command Injection, <code>CWE-79</code> XSS, <code>CWE-22</code> Path Traversal, <code>CWE-798</code> Hardcoded Credentials, and <code>CWE-1395</code> Vulnerable Components).
    </p>
    <p>
      <strong>Synthetic smoke vs external benchmarks (non-endorsement):</strong> CWE, OWASP Benchmark, and OWASP ASVS references are used solely for internal regression calibration and educational taxonomy. Our CI smoke suite reports metrics from 4 synthetic paired JS/TS checks clearly labelled as a synthetic smoke check (not a full OWASP Benchmark run), separate from pinned external OSS reference runs published at <a href="/benchmarks/results.json"><code>/benchmarks/results.json</code></a>. SlopCheck does not imply OWASP certification, endorsement, or full OWASP BenchmarkJava execution.
    </p>

    <h2>Composable architecture &amp; language coverage limits</h2>
    <ul>
      <li><strong>Composable characteristics:</strong> Applications are profiled by observed implementation capabilities (for example chat bot client + dynamic module loader + HTTP server + database persistence + container config) rather than assuming a single mutually exclusive archetype from dependencies alone.</li>
      <li><strong>Strongest static coverage:</strong> JavaScript, TypeScript, Astro, HTML/CSS/SCSS, JSX/TSX, Python, package manifests/lockfiles, Dockerfiles, and GitHub Actions CI.</li>
      <li><strong>Explicit partial coverage:</strong> Repositories containing C, C++, C#/.NET, Go, Rust, or Java currently receive package, configuration, complexity, and structural heuristics rather than full compiler taint tracing, and surface a prominent <code>Language coverage limitation</code> notice.</li>
      <li><strong>Free browser vs Paid container caps:</strong> Free browser checks inspect up to 250 prioritised GitHub files (3 MB) or 500 local ZIP text files (6 MB) using browser-native checks with zero source retention. The A$79 assessment runs inside isolated, network-disabled containers reading up to 1,500 files (single repo, 8 MB) or 2,500 files (multi-repo system, 14 MB). It runs Gitleaks, OSV-Scanner CVE DB, Opengrep MIT SAST rules, Oxlint, dependency-cruiser, Lizard, Ruff, Trivy, Impeccable CLI, and Vale.</li>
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
