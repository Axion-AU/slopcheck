import { renderPage, renderRelatedBlock, SITE_URL } from "../layout.js";

export function renderTeardownsIndexPage() {
  const mainHtml = `  <section class="page-hero wrap">
    <h1>Teardowns: live scans of real repositories</h1>
    <p class="lede">Every fortnight we run Slopcheck on a public repository and publish the exact score, every finding with its file paths, what the finding means, and what manual reading adds. Starting with our own app.</p>
    <p class="cta-row"><a class="btn" href="/#scan-form">Scan a public repo</a> <a class="btn ghost" href="/?repo=Axion-AU%2Fzetto">Re-run Zetto live</a></p>
  </section>

  <section class="block wrap">
    <h2>Published teardowns</h2>
    <p class="section-lede">Scores are quoted verbatim from the live scanner. Where we decide to leave a finding alone, we explain the trade-off.</p>
    <div class="grid">
      <article>
        <h3><a href="/teardowns/zetto/">Zetto: our own app, 19 out of 100</a></h3>
        <p>Axion's AI-built Japanese tutor. 1,642 lines of TypeScript, zero test files, two deliberate Safari audio casts, and a deploy workflow that skips the type checker.</p>
        <p class="fine">5 December 2026 &middot; <code>Axion-AU/zetto</code> &middot; 19/100, Ship with fixes</p>
      </article>
    </div>
  </section>

  <section class="block wrap narrow">
    ${renderRelatedBlock([
      { href: "/", label: "Slopcheck home and scanner" },
      { href: "/methodology/", label: "Methodology and limits" },
      { href: "/report/", label: "Automated A$79 report" },
      { href: "/ai-code-review/", label: "AI code review guide" },
    ])}
  </section>`;

  return renderPage({
    title: "Teardowns: public codebases, scanned and explained | Slopcheck",
    description:
      "Public repositories scanned with Slopcheck: exact scores, every finding with evidence paths, remediation order, and manual findings beyond static checks.",
    canonicalPath: "/teardowns/",
    activeNav: "/teardowns/",
    ogTitle: "Slopcheck teardowns: public codebases, scanned and explained",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "name": "Slopcheck teardowns",
      "description": "Public repositories scanned with Slopcheck, with every finding explained.",
      "url": `${SITE_URL}/teardowns/`,
      "publisher": { "@type": "Organization", "name": "Slopcheck", "url": `${SITE_URL}/` },
      "inLanguage": "en-AU",
    },
    mainHtml,
  });
}

export function renderZettoTeardownPage() {
  const mainHtml = `  <section class="page-hero wrap">
    <p class="meta-line">Teardown · 5 December 2026</p>
    <h1>We scanned our own app. It scored 19 out of 100.</h1>
    <p class="lede">Zetto is our Japanese tutor, built with Claude Code and published at <a href="https://github.com/Axion-AU/zetto">Axion-AU/zetto</a>. We ran Slopcheck against it; the most valuable engineering fix turned out to be one the scanner highlighted indirectly.</p>
    <p class="cta-row"><a class="btn" href="/?repo=Axion-AU%2Fzetto">Run live scan on Zetto</a> <a class="btn ghost" href="/report/">See the A$79 report</a></p>
  </section>

  <section class="block wrap narrow prose">
    <div class="teardown-verdict">
      <dl>
        <div><dt>Repository</dt><dd><a href="https://github.com/Axion-AU/zetto">Axion-AU/zetto</a> at <code>bb0db92</code></dd></div>
        <div><dt>Score</dt><dd><b>19</b> / 100 &middot; Ship with fixes</dd></div>
        <div><dt>Findings</dt><dd>1 high, 0 medium, 1 low</dd></div>
        <div><dt>Coverage</dt><dd>24 of 49 files sampled, 69 KB read</dd></div>
      </dl>
      <p class="fine">Run on 5 December 2026. The repository had 24 source/config files worth reading, so the 40-file browser cap covered the entire source tree.</p>
    </div>

    <h2>What the scan found</h2>
    <p>The scan returned 19 out of 100 (<strong>Ship with fixes</strong>) from two findings:</p>
    <p><strong>1. No test files in the repository (high, 16 points).</strong> Neither test files nor a real test script existed across 1,642 lines of TypeScript covering a live WebSocket audio pipeline (Float32 to 16-bit PCM conversion, chunking, playback scheduling, and auth state over Supabase). Manual microphone testing proves a build worked once, yet silent regressions easily slip in when sample rates change.</p>
    <p><strong>2. Type escapes: two casts worth keeping (low, 3 points).</strong> Zero <code>@ts-ignore</code> markers and two <code>as any</code> casts, both in <code>src/hooks/useGeminiRealtime.ts</code> lines 117 and 167 for Safari's <code>webkitAudioContext</code> fallback. A global declaration could silence the rule, yet the cast carries no real ambiguity and we kept it as-is.</p>

    <h2>What passed clean</h2>
    <p>TypeScript <code>strict</code> mode is enabled in <code>tsconfig.json</code>, one lockfile governs installs, only <code>.env.example</code> is committed, no build folders or unsafe HTML sinks exist, and no file exceeds 900 lines.</p>

    <h2>What manual reading added</h2>
    <ul>
      <li>The deploy workflow ran <code>npm ci</code> and exported the bundle without running <code>tsc --noEmit</code>, motivating our paid-report CI gate audit.</li>
      <li>Three separate deploy configs (Pages workflow, <code>netlify.toml</code>, <code>vercel.json</code>) sat side by side without shared checks.</li>
      <li>Supabase RLS policies and socket reconnect behaviour require inspecting runtime auth boundaries directly.</li>
    </ul>

    <h2>Prioritised fix plan</h2>
    <ol>
      <li><strong>Run <code>tsc --noEmit</code> in CI (~20 minutes).</strong> High return per minute even though it leaves the free scan score unchanged.</li>
      <li><strong>Test pure PCM conversion and session reducers first (~1 to 2 days).</strong> Cuts real regression risk cleanly.</li>
      <li><strong>Pick one deploy target (~15 minutes).</strong> Removes dead deploy configuration drift.</li>
    </ol>
  </section>

  <section class="block wrap narrow">
    ${renderRelatedBlock([
      { href: "/teardowns/", label: "All teardowns" },
      { href: "/sample-report/", label: "Live A$79 sample report" },
      { href: "/methodology/", label: "Methodology and limits" },
      { href: "/ci/", label: "Install the GitHub Action" },
    ])}
  </section>`;

  return renderPage({
    title: "Teardown: Zetto scores 19/100 on our own scan | Slopcheck",
    description:
      "Slopcheck teardown of Axion-AU/zetto: 1,642 lines of TypeScript, zero test files, two defensible casts, and a missing CI typecheck gate.",
    canonicalPath: "/teardowns/zetto/",
    activeNav: "/teardowns/",
    ogType: "article",
    ogTitle: "We scanned our own app. It scored 19 out of 100.",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Article",
      "headline": "We scanned our own app. It scored 19 out of 100.",
      "description":
        "Slopcheck teardown of Axion-AU/zetto: zero test files in 1,642 lines of TypeScript, two casts, and a missing CI typecheck gate.",
      "datePublished": "2026-12-05",
      "dateModified": "2026-12-05",
      "author": { "@type": "Organization", "name": "Axion Ventures", "url": "https://axionventures.com.au" },
      "publisher": { "@type": "Organization", "name": "Slopcheck", "url": `${SITE_URL}/` },
      "mainEntityOfPage": { "@type": "WebPage", "@id": `${SITE_URL}/teardowns/zetto/` },
      "inLanguage": "en-AU",
    },
    mainHtml,
  });
}
