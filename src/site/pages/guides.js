import { renderFaqBlock, renderPage, renderRelatedBlock, SITE_URL } from "../layout.js";

function guideSchema({ path, headline, description, faq }) {
  const list = [
    {
      "@context": "https://schema.org",
      "@type": "Article",
      "headline": headline,
      "description": description,
      "datePublished": "2026-12-05",
      "dateModified": "2026-12-05",
      "author": { "@type": "Organization", "name": "Axion Ventures", "url": "https://axionventures.com.au" },
      "publisher": { "@type": "Organization", "name": "Slopcheck", "url": `${SITE_URL}/` },
      "mainEntityOfPage": { "@type": "WebPage", "@id": `${SITE_URL}${path}` },
      "inLanguage": "en-AU",
    },
  ];
  if (faq && faq.length > 0) {
    list.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": faq.map((item) => ({
        "@type": "Question",
        "name": item.q,
        "acceptedAnswer": { "@type": "Answer", "text": item.a },
      })),
    });
  }
  return list;
}

const GUIDES = [
  {
    route: "/check/",
    title: "Codebase risk check: scan a fast-built repo free | Slopcheck",
    description:
      "Check a public GitHub codebase in your browser for missing tests, type suppressions, exposed keys, lockfile issues, and unsafe HTML.",
    h1: "Run a codebase risk check before you inherit a build",
    lede: "Most maintenance surprises show up in repository structure before you read a single business rule. Scan a public repo free or generate a full-tree backlog for your team.",
    bodyHtml: `<p>Before quoting maintenance or taking over a project, you need an objective answer to a simple question: is this repository cheap or expensive to change safely?</p>
<h2>Six structural signals to verify first</h2>
<ul>
  <li><strong>Test suite coverage:</strong> Whether real test files exist and scale with source code volume.</li>
  <li><strong>Type enforcement:</strong> Whether TypeScript <code>strict</code> mode is enabled and free of widespread <code>as any</code> or <code>@ts-ignore</code> bypasses.</li>
  <li><strong>Secrets and environment hygiene:</strong> Whether <code>.env</code> files or key-shaped tokens sit inside tracked source files.</li>
  <li><strong>Deterministic installs:</strong> Whether one package-manager lockfile governs dependencies cleanly.</li>
  <li><strong>Clean source tracking:</strong> Whether generated output like <code>node_modules/</code>, <code>dist/</code>, or <code>.next/</code> is ignored properly.</li>
  <li><strong>Safe rendering and file cohesion:</strong> Whether raw HTML injection sinks or 900-line monoliths concentrate change risk.</li>
</ul>
<h2>Move from initial triage to execution</h2>
<p>Run the <a href="/#scan-form">free browser scan</a> in under a minute with zero account required. When scoping a client handover or full codebase takeover, the <a href="/report/">automated A$79 report</a> reads up to 1,500 files, checks CI gates and module seams, and delivers an ordered Markdown backlog ready for developers or coding agents.</p>
<p class="muted">For full technical boundaries and scoring details, see <a href="/methodology/">Methodology and limits</a>.</p>`,
    faq: [
      {
        q: "Does Slopcheck store repositories scanned in the browser?",
        a: "No. Browser scans fetch public repository data directly from GitHub APIs in your browser session with no signup or server storage.",
      },
      {
        q: "How does the A$79 report expand on the free scan?",
        a: "The paid report reads up to 1,500 text files from the tarball rather than a 40-file sample, audits CI workflows and import architecture, inspects dependency lockfiles, and generates an ordered Wave 1 to 3 ticket backlog.",
      },
    ],
    related: [
      { href: "/", label: "Free browser scanner" },
      { href: "/report/", label: "Automated A$79 report" },
      { href: "/ai-code-review/", label: "AI code review checklist" },
      { href: "/teardowns/zetto/", label: "Zetto teardown (19/100)" },
    ],
  },
  {
    route: "/ai-code-review/",
    title: "AI code review: what to check in generated code | Slopcheck",
    description:
      "AI-generated code often reads cleanly on the surface. Inspect test coverage, type integrity, secrets, lockfiles, and HTML sinks before shipping.",
    h1: "AI code review: verify structure, not formatting",
    lede: "Generated code usually matches idiomatic syntax at first glance. Review the structural controls underneath so the second month of iteration does not stall.",
    bodyHtml: `<p>Line-by-line PR reading misses codebase-wide gaps. AI coding assistants optimize for making the current screen work, which frequently leaves gaps across test suites, compiler configuration, and dependency pinning.</p>
<h2>What a structural AI code review checks</h2>
<ul>
  <li><strong>Behaviour tests over manual clicking:</strong> Verify real test files exist for critical billing, auth, and state-transition modules.</li>
  <li><strong>Real compiler guarantees:</strong> Audit <code>tsconfig.json</code> <code>strict</code> flags and remove accumulated type escapes.</li>
  <li><strong>Credential separation:</strong> Confirm keys live in runtime environment configuration rather than tracked config files.</li>
  <li><strong>Single-lockfile reproducibility:</strong> Ensure clean installs produce identical dependency trees across developer laptops and CI.</li>
  <li><strong>HTML sanitisation at boundaries:</strong> Audit every <code>dangerouslySetInnerHTML</code> or <code>innerHTML</code> sink handling user input.</li>
</ul>
<h2>Start with evidence</h2>
<p>Paste any public repository into the <a href="/#scan-form">Slopcheck scanner</a> to pinpoint file-level risk in one pass, or order the <a href="/report/">full-tree A$79 report and backlog</a> to turn structural findings into an ordered implementation queue.</p>`,
    faq: [
      {
        q: "Can AI tools safely review their own code?",
        a: "Models catch syntax patterns well, yet static structural checks establish objective facts about test presence, lockfiles, CI gates, and dependency licences without guessing.",
      },
      {
        q: "What should we fix first after running a scan?",
        a: "Rotate any exposed credentials first, lock down CI tests and type checking second, then isolate large modules and UI/copy issues.",
      },
    ],
    related: [
      { href: "/", label: "Free browser scanner" },
      { href: "/vibe-coding-risks/", label: "Vibe coding risks" },
      { href: "/nextjs-code-review/", label: "Next.js code review" },
      { href: "/report/", label: "Automated A$79 report" },
    ],
  },
  {
    route: "/technical-due-diligence/",
    title: "Technical due diligence on an AI-built app | Slopcheck",
    description:
      "Count the structural maintenance risks in an inherited or acquired codebase before committing engineering budget or signing a takeover.",
    h1: "Technical due diligence on an AI-built codebase",
    lede: "A working demo proves a UI can run once. Structural due diligence tells you whether an engineering team can safely change it twelve months from now.",
    bodyHtml: `<p>Founders and acquirers often spend diligence hours testing product UI while missing the structural habits that double ownership costs after handover.</p>
<h2>Separate objective counts from specialist review</h2>
<ul>
  <li><strong>Count first, fast:</strong> Check test ratios, lockfile reproducibility, committed build folders, type escapes, and package licences across the entire tree automatically.</li>
  <li><strong>Pinpoint architectural hotspots:</strong> Identify circular dependencies, high fan-in modules without tests, and repeated external SDK calls before opening every file manually.</li>
  <li><strong>Focus expensive engineering time cleanly:</strong> Once static counts establish the baseline, spend manual specialist hours on auth rules, payment flows, infrastructure ownership, and private deployment configuration.</li>
</ul>
<p>Run a quick pass with the <a href="/#scan-form">free scanner</a>, download our <a href="/sample-report/">sample A$79 deliverable</a>, or order a full-tree report for a public repo. For private pre-acquisition codebases, use the <a href="/report/#human-review">human review option</a>.</p>`,
    faq: [
      {
        q: "Is a Slopcheck report accepted as a complete security audit?",
        a: "No. It provides fast, reproducible static evidence of maintainability, licence obligations, and exposed patterns. Always pair it with specialist review of runtime authentication and infrastructure.",
      },
    ],
    related: [
      { href: "/", label: "Free browser scanner" },
      { href: "/report/", label: "Paid report & human review" },
      { href: "/sample-report/", label: "Live sample output" },
      { href: "/methodology/", label: "Methodology and limits" },
    ],
  },
  {
    route: "/vibe-coding-risks/",
    title: "Vibe coding risks that surface after launch | Slopcheck",
    description:
      "Why fast AI-built MVPs accumulate brittle tests, disabled type checks, missing lockfiles, and oversized monoliths unless checked early.",
    h1: "Vibe coding risks that arrive six months later",
    lede: "Prompt-driven apps ship remarkably fast. Most post-launch slowdowns come from skipping the small structural safeguards that keep teams moving safely.",
    bodyHtml: `<p>When every prompt optimizes for shipping the next screen, structural debt accumulates uniformly across six areas:</p>
<ol>
  <li><strong>Zero regression safety net:</strong> Manual clicking works until checkout or onboarding changes quietly break older paths.</li>
  <li><strong>Silenced type checks:</strong> Adding <code>as any</code> or disabling <code>strict</code> makes green builds trivial today and debugging slow later.</li>
  <li><strong>Leaked integration secrets:</strong> Copy-pasting API keys into tracked files creates permanent rotation obligations in git history.</li>
  <li><strong>Unpinned installs:</strong> Missing or competing lockfiles break repeatable deploys months down the road.</li>
  <li><strong>Committed build caches:</strong> Tracking <code>.next/</code> or <code>node_modules/</code> obscures diffs and lets built assets drift from source.</li>
  <li><strong>Monolithic files:</strong> Appending features to one growing component turns routine updates into risky cross-cutting edits.</li>
</ol>
<p>Check where your project stands in one minute with the <a href="/#scan-form">free scan</a>, or get a sequenced Wave 1 to 3 recovery backlog with the <a href="/report/">A$79 automated report</a>.</p>`,
    faq: [],
    related: [
      { href: "/", label: "Free browser scanner" },
      { href: "/lovable-app-review/", label: "Lovable app review" },
      { href: "/bolt-app-review/", label: "Bolt app review" },
      { href: "/report/", label: "Automated A$79 report" },
    ],
  },
  {
    route: "/nextjs-code-review/",
    title: "Next.js code review: where generated apps break | Slopcheck",
    description:
      "Check App Router boundaries, public env variable leaks, committed .next caches, suppressed builds, and test coverage in Next.js repos.",
    h1: "Next.js code review: high-leverage structural checks",
    lede: "Next.js App Router apps built quickly share predictable failure clusters across client boundaries, environment prefixes, and build hygiene.",
    bodyHtml: `<h2>Five structural hotspots in fast-built Next.js apps</h2>
<ul>
  <li><strong>Blurred <code>"use client"</code> boundaries:</strong> Pushing interactive directives too high in the component tree pulls data orchestration into browser bundles.</li>
  <li><strong><code>NEXT_PUBLIC_</code> secrets:</strong> Every variable carrying that prefix compiles directly into client JavaScript.</li>
  <li><strong>Committed <code>.next/</code> folders:</strong> Bloats clones and lets stale artifacts diverge from source components.</li>
  <li><strong>Build suppression flags:</strong> Disabling TypeScript or lint checks during builds hides breaking contract mismatches until production.</li>
  <li><strong>Untested route handlers and actions:</strong> Server actions and payment webhooks can and should be tested directly through exported interfaces.</li>
</ul>
<p>Start by scanning the repository with <a href="/#scan-form">Slopcheck</a>, then automate checks on pull requests via the free <a href="/ci/">GitHub Action</a>.</p>`,
    faq: [],
    related: [
      { href: "/", label: "Free browser scanner" },
      { href: "/ci/", label: "GitHub Action setup" },
      { href: "/ai-code-review/", label: "AI code review" },
      { href: "/report/", label: "Automated A$79 report" },
    ],
  },
  {
    route: "/lovable-app-review/",
    title: "Lovable app review: pre-launch and handover checks | Slopcheck",
    description:
      "Review exported Lovable React and Supabase repositories for key exposure, row-level security verification, type checks, tests, and clean builds.",
    h1: "Lovable app review: check your export before launch",
    lede: "Lovable exports standard React and Vite applications backed by Supabase. Verify row-level security, keys, type strictness, and install hygiene before real users arrive.",
    bodyHtml: `<h2>Key checks for exported Lovable builds</h2>
<ul>
  <li><strong>Verify Supabase row-level security:</strong> Confirm every customer table enforces RLS from a signed-out browser session, and ensure no service role key sits anywhere in frontend code.</li>
  <li><strong>Lock down TypeScript strictness:</strong> Inspect <code>tsconfig.json</code> and clear any <code>as any</code> bypasses around database responses.</li>
  <li><strong>Establish clean installs:</strong> Confirm build artifacts are gitignored and a single lockfile pins dependencies.</li>
  <li><strong>Add smoke tests on core user journeys:</strong> Protect auth, billing, and data mutation hooks before iterating further.</li>
</ul>
<p>Run the exported GitHub repo through <a href="/#scan-form">Slopcheck</a> to surface file-level evidence automatically. For runtime Supabase policy inspection on private repositories, consider a <a href="/report/#human-review">human review</a>.</p>`,
    faq: [],
    related: [
      { href: "/", label: "Free browser scanner" },
      { href: "/bolt-app-review/", label: "Bolt app review" },
      { href: "/vibe-coding-risks/", label: "Vibe coding risks" },
      { href: "/report/", label: "Paid report & human review" },
    ],
  },
  {
    route: "/bolt-app-review/",
    title: "Bolt app review: checking a StackBlitz export | Slopcheck",
    description:
      "Verify that an exported Bolt project builds outside the browser sandbox, keeps secrets server-side, and carries deterministic lockfiles.",
    h1: "Bolt app review: checking a browser IDE export",
    lede: "Bolt exports clean standard Vite or Next.js repositories. Confirm clean local builds, secret separation, and pinned installs before handover.",
    bodyHtml: `<h2>What to inspect immediately after exporting from Bolt</h2>
<ul>
  <li><strong>Verify clean local builds:</strong> Clone into a clean Node environment and confirm scripts execute without sandbox-specific port or URL assumptions.</li>
  <li><strong>Audit tracked environment files:</strong> Ensure any preview <code>.env</code> credentials were never committed and rotate keys cleanly.</li>
  <li><strong>Standardise the lockfile:</strong> Remove duplicate lockfiles if switching package managers outside WebContainers.</li>
  <li><strong>Identify core monolith files:</strong> Large central view files should be split around domain seams with basic behaviour tests pinned first.</li>
</ul>
<p>Scan your exported GitHub repository free at <a href="/#scan-form">Slopcheck</a>, or turn the entire codebase into an ordered ticket plan with the <a href="/report/">A$79 automated report</a>.</p>`,
    faq: [
      {
        q: "Can Bolt exports go straight into Slopcheck?",
        a: "Yes. Export the Bolt workspace to a public GitHub repository and paste the owner/repo path into Slopcheck.",
      },
    ],
    related: [
      { href: "/", label: "Free browser scanner" },
      { href: "/lovable-app-review/", label: "Lovable app review" },
      { href: "/report/", label: "Automated A$79 report" },
      { href: "/methodology/", label: "Methodology and limits" },
    ],
  },
];

export function renderGuidePages() {
  return GUIDES.map((g) => {
    const mainHtml = `  <section class="page-hero wrap">
    <h1>${g.h1}</h1>
    <p class="lede">${g.lede}</p>
    <p class="cta-row">
      <a class="btn" href="/#scan-form">Scan a public repo</a>
      <a class="btn ghost" href="/report/">A$79 full-tree report</a>
    </p>
  </section>

  <section class="block wrap narrow prose">
    ${g.bodyHtml}
  </section>

  ${g.faq.length ? renderFaqBlock(g.faq, "Questions on this guide") : ""}

  <section class="block wrap narrow">
    ${renderRelatedBlock(g.related)}
  </section>`;

    return {
      route: g.route,
      html: renderPage({
        title: g.title,
        description: g.description,
        canonicalPath: g.route,
        activeNav: "/",
        ogType: "article",
        ogTitle: g.h1,
        jsonLd: guideSchema({
          path: g.route,
          headline: g.h1,
          description: g.description,
          faq: g.faq,
        }),
        mainHtml,
      }),
    };
  });
}
