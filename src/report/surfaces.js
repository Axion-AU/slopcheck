/* Surface-level checks for UI/design tells, AI copy tells, and SEO/AI-agent readiness.
 *
 * Pure static inspection of HTML, CSS, JSX/TSX/Vue/Svelte, and discovery files
 * (robots.txt, sitemap.xml, llms.txt, pricing.md). Every finding states its
 * static-analysis boundary because rendered layout, contrast, and live crawler
 * behaviour cannot be proven from source text alone.
 */

const BUILD_OR_TEST = /(?:^|\/)(?:node_modules|dist|build|\.next|coverage|vendor|\.cloudflare|\.wrangler|\.vercel|\.netlify|\.nuxt|\.svelte-kit|\.astro|\.turbo|__tests__|tests?|spec|fixtures)\//i;
const UI_STYLE_EXT = /\.(?:css|scss|sass|less)$/i;
const UI_MARKUP_EXT = /\.(?:html?|jsx|tsx|vue|svelte)$/i;
const PROSE_EXT = /\.(?:html?|jsx|tsx|mdx|vue|svelte)$/i;
const WEB_FRAMEWORK_DEPS = new Set([
  "next",
  "react",
  "react-dom",
  "vite",
  "astro",
  "svelte",
  "@sveltejs/kit",
  "vue",
  "nuxt",
  "remix",
  "@remix-run/react",
]);

function isExcluded(path) {
  return BUILD_OR_TEST.test(path);
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function stripScriptAndStyle(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
}

function detectCssDesignTells(styleEntries, markupEntries) {
  const signals = [];

  const hairlineShadowFiles = styleEntries
    .filter(([, text]) =>
      /border(?:-width)?\s*:\s*1px\b/i.test(text) &&
      /box-shadow\s*:[^;]*\b(?:3\d|[4-9]\d|\d{3,})px\b/i.test(text)
    )
    .map(([path]) => path);
  if (hairlineShadowFiles.length > 0) {
    signals.push({
      id: "ui-hairline-shadow",
      title: "Hairline borders paired with wide blurred shadows",
      severity: "low",
      files: hairlineShadowFiles.slice(0, 5),
      detail: "1px borders combined with 30px+ box-shadow blurs read as generic template chrome.",
      fix: "Replace wide blurred shadows with crisp border contrast or subtle surface elevation.",
    });
  }

  const eyebrowFiles = [];
  for (const [path, text] of markupEntries) {
    if (/(?:class|className)\s*=\s*["'][^"']*\b(?:eyebrow|kicker)\b[^"']*["']/i.test(text)) {
      eyebrowFiles.push(path);
    }
  }
  if (eyebrowFiles.length > 0) {
    signals.push({
      id: "ui-eyebrow-kicker",
      title: "Eyebrow or kicker labels placed above headings",
      severity: "low",
      files: eyebrowFiles.slice(0, 5),
      detail: `${eyebrowFiles.length} UI file(s) use .eyebrow or .kicker labels above headings.`,
      fix: "Remove decorative kickers and let each heading carry its own hierarchy.",
    });
  }

  const pulseFiles = styleEntries
    .filter(([, text]) => /@keyframes\s+pulse\b/i.test(text) && /\binfinite\b/i.test(text))
    .map(([path]) => path);
  if (pulseFiles.length > 0) {
    signals.push({
      id: "ui-pulsing-dot",
      title: "Infinite pulsing status animation",
      severity: "low",
      files: pulseFiles.slice(0, 5),
      detail: "An infinite @keyframes pulse animation runs continuously in CSS.",
      fix: "Replace pulsing dots with static labels or a determinate progress indicator.",
    });
  }

  const thickSideBorderFiles = styleEntries
    .filter(([, text]) => /border-(?:left|right)(?:-width)?\s*:\s*(?:[3-9]|\d{2,})px\b/i.test(text))
    .map(([path]) => path);
  if (thickSideBorderFiles.length > 0) {
    signals.push({
      id: "ui-thick-accent-stripe",
      title: "Thick colored left/right accent borders on cards",
      severity: "low",
      files: thickSideBorderFiles.slice(0, 5),
      detail: "Thick (>= 3px) border-left/border-right stripes mimic stock alert templates.",
      fix: "Use clean uniform borders paired with explicit semantic status pills.",
    });
  }

  const tinyTextFiles = styleEntries
    .filter(([, text]) => /font-size\s*:\s*(?:0\.(?:[0-6]\d?)|[1-9]|10)px|font-size\s*:\s*0\.(?:[0-6]\d?|7[01])rem/i.test(text))
    .map(([path]) => path);
  if (tinyTextFiles.length > 0) {
    signals.push({
      id: "ui-undersized-text",
      title: "Functional UI text sized below 11.5px / 0.72rem",
      severity: "medium",
      files: tinyTextFiles.slice(0, 5),
      detail: "Sub-11px labels and badges fail legibility and accessibility floors.",
      fix: "Raise badges, metadata labels, and fine print to at least 0.75rem (12px).",
    });
  }

  const hiddenMobileNavFiles = styleEntries
    .filter(([, text]) => /@media\s*\([^)]*max-width[\s\S]{0,200}?nav\s*\{\s*display\s*:\s*none\b/i.test(text))
    .map(([path]) => path);
  if (hiddenMobileNavFiles.length > 0) {
    signals.push({
      id: "ui-hidden-mobile-nav",
      title: "Primary navigation hidden on mobile viewports",
      severity: "medium",
      files: hiddenMobileNavFiles.slice(0, 5),
      detail: "A max-width media query sets nav { display: none }, removing navigation on phones.",
      fix: "Keep navigation links visible and wrapped on small viewports or provide a toggle.",
    });
  }

  return signals;
}

function extractHrefList(fragment) {
  const hrefs = [];
  for (const m of fragment.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] ?? m[2] ?? "").trim();
    if (val) hrefs.push(val);
  }
  return hrefs.join("|");
}

function detectLayoutConsistency(markupEntries) {
  const htmlPages = markupEntries.filter(
    ([path, text]) =>
      /\.html?$/i.test(path) &&
      !/<meta[^>]+http-equiv=["']refresh["']/i.test(text)
  );
  if (htmlPages.length < 3) return [];

  const navSignatures = new Map();
  const footerSignatures = new Map();

  for (const [path, html] of htmlPages) {
    const headerMatch = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/i);
    if (headerMatch) {
      const navMatch = headerMatch[1].match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);
      const sig = extractHrefList(navMatch ? navMatch[1] : headerMatch[1]);
      if (sig) {
        if (!navSignatures.has(sig)) navSignatures.set(sig, []);
        navSignatures.get(sig).push(path);
      }
    }

    const footerMatch = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i);
    if (footerMatch) {
      const sig = extractHrefList(footerMatch[1]);
      if (sig) {
        if (!footerSignatures.has(sig)) footerSignatures.set(sig, []);
        footerSignatures.get(sig).push(path);
      }
    }
  }

  const navDiverges = navSignatures.size >= 2;
  const footerDiverges = footerSignatures.size >= 2;
  if (!navDiverges && !footerDiverges) return [];

  const divergentFiles = new Set();
  const pickRepresentatives = (map) => {
    const groups = [...map.values()].sort((a, b) => b.length - a.length);
    for (const group of groups.slice(0, 4)) {
      divergentFiles.add(group[0]);
    }
  };
  if (navDiverges) pickRepresentatives(navSignatures);
  if (footerDiverges) pickRepresentatives(footerSignatures);

  const parts = [];
  if (navDiverges) parts.push(`${navSignatures.size} distinct header navigation sets`);
  if (footerDiverges) parts.push(`${footerSignatures.size} distinct footer link sets`);

  return [
    {
      id: "ui-inconsistent-chrome",
      title: "Navigation or footer markup diverges across HTML pages",
      severity: "medium",
      files: [...divergentFiles].slice(0, 5),
      detail: `Across ${htmlPages.length} HTML pages, static inspection found ${parts.join(" and ")}. Duplicated layout chrome drifts across routes.`,
      fix: "Render header navigation and footer from one shared layout template at build time or runtime so every route shares one source of truth.",
    },
  ];
}

function detectCopyTells(proseEntries) {
  const signals = [];

  const emDashFiles = [];
  let totalEmDashes = 0;
  for (const [path, raw] of proseEntries) {
    const cleaned = path.endsWith(".html") || path.endsWith(".htm") ? stripScriptAndStyle(raw) : raw;
    const count = (cleaned.match(/&mdash;|\u2014/g) || []).length;
    if (count > 0) {
      totalEmDashes += count;
      emDashFiles.push(path);
    }
  }
  if (totalEmDashes >= 3) {
    signals.push({
      id: "copy-em-dashes",
      title: "Heavy em-dash usage across user-facing copy",
      severity: "low",
      files: emDashFiles.slice(0, 5),
      detail: `Found ${totalEmDashes} em-dash occurrences across ${emDashFiles.length} file(s).`,
      fix: "Replace em-dashes with periods, commas, colons, or parentheses.",
    });
  }

  const contrastRe = /\b(?:it's\s+not\s+[^.!?\n]{2,40},\s*it's|not\s+just\s+[^.!?\n]{2,40},\s*but)\b/i;
  const contrastFiles = proseEntries
    .filter(([path, raw]) => {
      const cleaned = path.endsWith(".html") || path.endsWith(".htm") ? stripScriptAndStyle(raw) : raw;
      return contrastRe.test(cleaned);
    })
    .map(([path]) => path);
  if (contrastFiles.length > 0) {
    signals.push({
      id: "copy-contrast-reveals",
      title: "Manufactured 'not X, but Y' contrast reveals in prose",
      severity: "low",
      files: contrastFiles.slice(0, 5),
      detail: "Formulaic contrast framing adds drama without adding facts.",
      fix: "State the concrete claim directly using plain, active prose.",
    });
  }

  const stockAiRe = /\b(?:delve|tapestry|testament|game-changing|revolutionary|unlock\s+the\s+power|in\s+today's\s+fast-paced|let's\s+dive\s+in|seamless(?:ly)?)\b/i;
  const stockAiFiles = proseEntries
    .filter(([path, raw]) => {
      const cleaned = path.endsWith(".html") || path.endsWith(".htm") ? stripScriptAndStyle(raw) : raw;
      return stockAiRe.test(cleaned);
    })
    .map(([path]) => path);
  if (stockAiFiles.length > 0) {
    signals.push({
      id: "copy-stock-ai-phrases",
      title: "Stock AI buzzwords in product copy",
      severity: "low",
      files: stockAiFiles.slice(0, 5),
      detail: "Overused phrases ('delve', 'testament', 'game-changing', 'seamless') signal generic copy.",
      fix: "Replace abstract buzzwords with specific mechanisms, numbers, or outcomes.",
    });
  }

  const weakCtaRe = />(?:\s*(?:Submit|Click\s+here|Learn\s+more|Get\s+started)\s*)</i;
  const weakCtaFiles = proseEntries
    .filter(([path]) => UI_MARKUP_EXT.test(path))
    .filter(([, raw]) => weakCtaRe.test(raw))
    .map(([path]) => path);
  if (weakCtaFiles.length > 0) {
    signals.push({
      id: "copy-weak-cta",
      title: "Generic call-to-action labels ('Submit' / 'Learn more')",
      severity: "low",
      files: weakCtaFiles.slice(0, 5),
      detail: "Generic button or link text hides what the user receives on click.",
      fix: "Use action + deliverable labels such as 'Scan repo' or 'Buy the report (A$79)'.",
    });
  }

  return signals;
}

function detectGrowthReadiness(paths, files, markupEntries) {
  const pkg = typeof files["package.json"] === "string" ? safeJson(files["package.json"]) : null;
  const allDeps = {
    ...(pkg && pkg.dependencies),
    ...(pkg && pkg.devDependencies),
  };
  const hasWebDeps = Object.keys(allDeps).some((name) => WEB_FRAMEWORK_DEPS.has(name));
  const htmlEntries = markupEntries.filter(([path]) => /\.html?$/i.test(path));
  const applicable = htmlEntries.length > 0 || hasWebDeps;

  if (!applicable) {
    return { applicable: false, checks: [], signals: [] };
  }

  const nonRedirectHtml = htmlEntries.filter(
    ([, text]) => !/<meta[^>]+http-equiv=["']refresh["']/i.test(text)
  );
  const entryPool = nonRedirectHtml.length > 0 ? nonRedirectHtml : htmlEntries;
  const indexHtml = entryPool.find(([path]) => /(?:^|\/)index\.html?$/i.test(path)) || entryPool[0];
  const hasRobots = paths.some((p) => /(?:^|\/)robots\.txt$/i.test(p));
  const hasSitemap = paths.some((p) => /(?:^|\/)sitemap\.xml$/i.test(p));
  const hasLlms = paths.some((p) => /(?:^|\/)llms\.txt$/i.test(p));
  const hasPricingMd = paths.some((p) => /(?:^|\/)pricing\.md$/i.test(p));

  const checks = [];
  const signals = [];

  if (indexHtml) {
    const [indexPath, html] = indexHtml;
    const hasTitle = /<title>[\s\S]+?<\/title>/i.test(html);
    const hasMetaDesc = /<meta\s+[^>]*name=["']description["'][^>]*content=["'][^"']{10,}["']/i.test(html);
    const hasCanonical = /<link\s+[^>]*rel=["']canonical["'][^>]*>/i.test(html);
    const hasSchema = /<script\s+[^>]*type=["']application\/ld\+json["'][^>]*>/i.test(html);

    checks.push(
      { control: "Title and meta description", status: hasTitle && hasMetaDesc ? "Pass" : "Gap", detail: indexPath },
      { control: "Canonical link tag", status: hasCanonical ? "Pass" : "Gap", detail: indexPath },
      { control: "Structured data (JSON-LD)", status: hasSchema ? "Pass" : "Gap", detail: indexPath }
    );

    if (!hasTitle || !hasMetaDesc || !hasCanonical) {
      signals.push({
        id: "growth-missing-meta",
        title: "Missing canonical link or core SEO metadata",
        severity: "medium",
        files: [indexPath],
        detail: "Entry HTML lacks a canonical link, title, or meta description.",
        fix: "Add unique <title>, 140-160 character meta description, and self-referencing <link rel=\"canonical\">.",
      });
    }
    if (!hasSchema) {
      signals.push({
        id: "growth-missing-schema",
        title: "No JSON-LD structured data on entry page",
        severity: "low",
        files: [indexPath],
        detail: "Search engines and AI answer systems lack machine-readable Offer/Product or WebSite markup.",
        fix: "Add valid JSON-LD (@graph with Organization, WebSite, SoftwareApplication/Product Offers).",
      });
    }
  } else {
    // Framework app without static index.html
    const hasNextMetadata = Object.entries(files).some(
      ([path, text]) => /\.(?:ts|tsx|js|jsx)$/i.test(path) && /\bexport\s+(?:const\s+metadata|async\s+function\s+generateMetadata)\b/.test(text)
    );
    checks.push({
      control: "Framework metadata export",
      status: hasNextMetadata ? "Pass" : "Unknown",
      detail: hasNextMetadata ? "Found metadata export in app files" : "No static index.html or metadata export found",
    });
  }

  checks.push(
    { control: "robots.txt and sitemap.xml", status: hasRobots && hasSitemap ? "Pass" : "Gap", detail: `${hasRobots ? "robots.txt" : "no robots.txt"} / ${hasSitemap ? "sitemap.xml" : "no sitemap.xml"}` },
    { control: "AI discovery (llms.txt / pricing.md)", status: hasLlms || hasPricingMd ? "Pass" : "Gap", detail: `${hasLlms ? "llms.txt" : "no llms.txt"} / ${hasPricingMd ? "pricing.md" : "no pricing.md"}` }
  );

  if (!hasRobots || !hasSitemap) {
    signals.push({
      id: "growth-missing-crawl-files",
      title: "Missing robots.txt or sitemap.xml",
      severity: "low",
      files: [hasRobots ? "robots.txt" : "public/robots.txt"],
      detail: "Crawler discovery files are incomplete for a public web application.",
      fix: "Publish robots.txt referencing sitemap.xml with all canonical indexable routes.",
    });
  }

  if (!hasLlms && !hasPricingMd) {
    signals.push({
      id: "growth-missing-ai-discovery",
      title: "Missing machine-readable AI discovery files (llms.txt / pricing.md)",
      severity: "low",
      files: ["public/llms.txt"],
      detail: "AI search and buying agents have no plain-text summary or structured pricing sheet.",
      fix: "Add /llms.txt and /pricing.md with exact pricing, limits, and canonical URLs.",
    });
  }

  return { applicable: true, checks, signals };
}

/**
 * Run deterministic static surface checks across design, copy, and SEO/AI-readiness.
 * @param {{paths?: string[], files?: Record<string, string>}} tree
 */
export function analyseSurfaces(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = (tree && tree.files) || {};

  const styleEntries = [];
  const markupEntries = [];
  const proseEntries = [];

  for (const path of paths) {
    if (isExcluded(path)) continue;
    const text = files[path];
    if (typeof text !== "string") continue;

    if (UI_STYLE_EXT.test(path)) styleEntries.push([path, text]);
    if (UI_MARKUP_EXT.test(path)) markupEntries.push([path, text]);
    if (PROSE_EXT.test(path) || /^readme\.md$/i.test(path)) proseEntries.push([path, text]);
  }

  const designSignals = [
    ...detectCssDesignTells(styleEntries, markupEntries),
    ...detectLayoutConsistency(markupEntries),
  ];
  const copySignals = detectCopyTells(proseEntries);
  const growth = detectGrowthReadiness(paths, files, markupEntries);

  return {
    design: {
      applicable: styleEntries.length > 0 || markupEntries.length > 0,
      scannedFiles: styleEntries.length + markupEntries.length,
      signals: designSignals,
    },
    copy: {
      applicable: proseEntries.length > 0,
      scannedFiles: proseEntries.length,
      signals: copySignals,
    },
    growth,
    limitations: [
      "Static source scan only: computed contrast, rendered layout overflow, and live crawler headers require a headless browser check.",
      "Copy heuristics flag structural tells in text files and do not evaluate domain accuracy.",
    ],
  };
}
