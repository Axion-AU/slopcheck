/* Single-source-of-truth HTML shell, navigation, footer, and reusable blocks. */

export const SITE_URL = "https://slopcheck.axionventures.com.au";
const verifiedCheckout = process.env.SLOPCHECK_CHECKOUT_URL || "";
export const CHECKOUT_ENABLED = /^https:\/\/buy\.stripe\.com\/[A-Za-z0-9]+$/.test(verifiedCheckout);
export const STRIPE_URL = CHECKOUT_ENABLED ? verifiedCheckout : "/report/#purchase";
export const ACTION_REPO_URL = "https://github.com/Axion-AU/slopcheck-action";
export const CONTACT_EMAIL = "hello@axionventures.com.au";

const FAVICON_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%230d5e56'/%3E%3Cpath d='M9 22l5-13 4 9 5-9' stroke='%23ffffff' stroke-width='2.6' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E";

export const PRIMARY_NAV = [
  { href: "/", label: "Scanner" },
  { href: "/report/", label: "Paid report" },
  { href: "/methodology/", label: "Methodology" },
  { href: "/ci/", label: "GitHub Action" },
  { href: "/teardowns/", label: "Teardowns" },
];

export const FOOTER_GROUPS = [
  {
    heading: "Product",
    links: [
      { href: "/", label: "Free browser scanner" },
      { href: "/report/", label: "Paid report (A$79)" },
      { href: "/sample-report/", label: "Sample report" },
      { href: "/methodology/", label: "Methodology and limits" },
      { href: "/ci/", label: "GitHub Action" },
      { href: "/teardowns/", label: "Teardowns" },
    ],
  },
  {
    heading: "Guides",
    links: [
      { href: "/check/", label: "Codebase risk check" },
      { href: "/ai-code-review/", label: "AI code review" },
      { href: "/technical-due-diligence/", label: "Technical due diligence" },
      { href: "/vibe-coding-risks/", label: "Vibe coding risks" },
      { href: "/nextjs-code-review/", label: "Next.js code review" },
      { href: "/lovable-app-review/", label: "Lovable app review" },
      { href: "/bolt-app-review/", label: "Bolt app review" },
    ],
  },
  {
    heading: "Terms and access",
    links: [
      { href: "/terms/", label: "Terms of sale" },
      { href: "/pricing.md", label: "Pricing (Markdown)" },
      { href: "/llms.txt", label: "llms.txt" },
      { href: `mailto:${CONTACT_EMAIL}`, label: "Contact" },
    ],
  },
];

export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderHeader(activeNav) {
  const links = PRIMARY_NAV.map((item) => {
    const current = item.href === activeNav ? ' aria-current="page"' : "";
    return `<a href="${esc(item.href)}"${current}>${esc(item.label)}</a>`;
  }).join("\n      ");

  return `<header class="site">
  <div class="wrap site-inner">
    <a class="brand" href="/" aria-label="Slopcheck home">
      <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path d="M5 24l6-16 5 11 6-11"></path></svg>
      <span>Slopcheck</span>
    </a>
    <nav aria-label="Main">
      ${links}
    </nav>
  </div>
</header>`;
}

function renderFooter() {
  const columns = FOOTER_GROUPS.map((group) => {
    const items = group.links
      .map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`)
      .join("\n          ");
    return `<div class="footer-col">
        <h2>${esc(group.heading)}</h2>
        <ul>
          ${items}
        </ul>
      </div>`;
  }).join("\n      ");

  return `<footer class="site">
  <div class="wrap footer-grid">
    <div class="footer-brand">
      <p><strong>Slopcheck</strong> by <a href="https://axionventures.com.au">Axion Ventures</a>, Melbourne.</p>
      <p class="muted">ABN 31 279 957 127. Browser scans run locally against GitHub; paid reports discard source after build.</p>
    </div>
    ${columns}
  </div>
</footer>`;
}

export function renderPage({
  title,
  description,
  canonicalPath = "/",
  activeNav = "/",
  robots = "index,follow",
  ogType = "website",
  ogTitle = title,
  jsonLd = [],
  skipTarget = "#main",
  skipLabel = "Skip to content",
  mainId = "main",
  mainHtml,
  scripts = [],
}) {
  const canonicalUrl = `${SITE_URL}${canonicalPath}`;
  const schemas = Array.isArray(jsonLd) ? jsonLd : [jsonLd];
  const jsonLdTags = schemas
    .filter(Boolean)
    .map((obj) => `<script type="application/ld+json">\n${JSON.stringify(obj, null, 2)}\n</script>`)
    .join("\n");
  const scriptTags = scripts
    .map((s) => `<script type="module" src="${esc(s)}"></script>`)
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${robots ? `<meta name="robots" content="${esc(robots)}">\n` : ""}${canonicalPath !== null ? `<link rel="canonical" href="${esc(canonicalUrl)}">\n` : ""}<meta property="og:title" content="${esc(ogTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="${esc(ogType)}">
<meta property="og:url" content="${esc(canonicalUrl)}">
<link rel="icon" href="${FAVICON_URI}">
<link rel="stylesheet" href="/styles.css">
${jsonLdTags}
<script defer src="/analytics.js"></script>
</head>
<body>
<a class="skip" href="${esc(skipTarget)}">${esc(skipLabel)}</a>

${renderHeader(activeNav)}

<main${mainId ? ` id="${esc(mainId)}"` : ""}>
${mainHtml}
</main>

${renderFooter()}
${scriptTags}
</body>
</html>
`;
}

export function renderFaqBlock(items, heading = "Frequently asked questions") {
  const cards = items
    .map(
      (item) => `<article>
        <h3>${esc(item.q)}</h3>
        <p>${item.a}</p>
      </article>`
    )
    .join("\n      ");

  return `<section id="faq" class="block wrap narrow">
    <h2>${esc(heading)}</h2>
    <div class="faq">
      ${cards}
    </div>
  </section>`;
}

export function renderRelatedBlock(links) {
  const items = links
    .map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`)
    .join("\n        ");

  return `<div class="related">
      <h2>Keep reading</h2>
      <ul>
        ${items}
      </ul>
    </div>`;
}
