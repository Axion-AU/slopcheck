/* Pure static UI & interface design inspector across HTML, CSS/SCSS, Astro,
 * JSX/TSX, Vue, Svelte, and Tailwind utility classes.
 *
 * Calibrates findings by `interfacePurpose` (dashboard-admin, editorial-content,
 * checkout-commerce, marketing-landing, web-app-workspace) and marks every item
 * with `sourceOnly: true` since rendered visual layout cannot be proven without
 * a browser.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";

const STYLE_EXT = /\.(?:css|scss|sass|less)$/i;
const MARKUP_EXT = /\.(?:html?|astro|jsx|tsx|vue|svelte)$/i;

function lineAt(text, index) {
  if (!text || index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}

function makeUiFinding({
  ruleId,
  commitSha,
  path,
  startLine = 1,
  classification = CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
  severity = "low",
  title,
  summary,
  consequence,
  action,
  verify,
  interfacePurpose,
  patternKind = "design",
  related = [],
  confidence = "medium",
}) {
  return makeEvidenceItem({
    tool: { name: "ui-design", version: "4.0.0" },
    ruleId,
    dimension: DIMENSIONS.INTERFACE_DESIGN,
    commitSha,
    path,
    startLine,
    fileRole: "production",
    classification,
    severity,
    confidence,
    title,
    summary: `${summary} (Source inspection only.)`,
    evidence: {
      related,
      design: { interfacePurpose, sourceOnly: true, patternKind },
      consequence,
      recommendedAction: action,
      deletion: classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION ? action : null,
      verificationCriteria: verify || [
        "Inspect the rendered page at desktop (1280px) and mobile (390px) widths.",
      ],
    },
  });
}

function extractHrefList(fragment) {
  const hrefs = [];
  for (const m of fragment.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] ?? m[2] ?? "").trim();
    if (val) hrefs.push(val);
  }
  return hrefs.join("|");
}

export function runUiDesignScanner({ tree, profile, commitSha = "default-branch" }) {
  const started = Date.now();
  const appCheck = profile?.applicableChecks?.impeccable || profile?.applicableChecks?.uiDesignAndCopy;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "ui-design",
        version: "4.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const files = (tree && tree.files) || {};
  const paths = Object.keys(files).filter((p) => {
    const role = profile?.fileRoles?.[p] || "production";
    return (role === "production" || role === "framework-entrypoint") && typeof files[p] === "string";
  });

  const styleEntries = paths.filter((p) => STYLE_EXT.test(p)).map((p) => [p, files[p]]);
  const markupEntries = paths.filter((p) => MARKUP_EXT.test(p)).map((p) => [p, files[p]]);
  if (styleEntries.length === 0 && markupEntries.length === 0) {
    return {
      scannerRun: {
        tool: "ui-design",
        version: "4.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No production stylesheets or UI markup files found",
      },
      evidence: [],
    };
  }

  const interfacePurpose = profile?.interfacePurpose || "web-app-workspace";
  const isDashboard = interfacePurpose === "dashboard-admin";
  const evidence = [];

  // 1. Nested card containers (card inside card / heavy shadow + border box inside another)
  for (const [path, text] of markupEntries) {
    const nestedCardMatch =
      text.match(/<(?:div|section|article)\b[^>]*\b(?:class|className)\s*=\s*["'][^"']*\bcard\b[^"']*["'][^>]*>[\s\S]{0,600}?<(?:div|section|article)\b[^>]*\b(?:class|className)\s*=\s*["'][^"']*\bcard\b[^"']*["']/i) ||
      text.match(/<(?:div|section)\b[^>]*\bclassName\s*=\s*["'][^"']*rounded-(?:lg|xl|2xl)[^"']*border[^"']*shadow[^"']*["'][^>]*>[\s\S]{0,600}?<(?:div|section)\b[^>]*\bclassName\s*=\s*["'][^"']*rounded-(?:lg|xl|2xl)[^"']*border[^"']*shadow[^"']*["']/i);
    if (nestedCardMatch) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-nested-cards",
          commitSha,
          path,
          startLine: lineAt(text, nestedCardMatch.index),
          title: "Nested card containers add extra boxes inside boxes",
          summary: `Found a bordered/shadowed card container nested directly inside another card in ${path}.`,
          consequence: "Stacked boxes crowd content, waste spacing, and obscure visual hierarchy.",
          action: "Remove the inner or outer box border/shadow and separate items with spacing or a simple divider line.",
          interfacePurpose,
        })
      );
      break;
    }
  }

  // 2. Excessive decoration density (badges, gradients, wide shadows, thick accent stripes)
  for (const [path, text] of [...markupEntries, ...styleEntries]) {
    const badgeHits = (text.match(/\b(?:badge|pill|chip)\b|rounded-full\s+(?:px-|bg-)/gi) || []).length;
    const gradientHits = (text.match(/linear-gradient|radial-gradient|bg-gradient-to-/gi) || []).length;
    const shadowHits = (text.match(/shadow-(?:lg|xl|2xl)|box-shadow\s*:[^;]*\b(?:2[5-9]|[3-9]\d|\d{3,})px\b/gi) || []).length;
    const stripeHits = (text.match(/border-(?:left|right)(?:-width)?\s*:\s*(?:[3-9]|\d{2,})px\b|border-[lr]-(?:4|8)\b/gi) || []).length;
    const threshold = isDashboard ? 14 : 9;
    const score = badgeHits + gradientHits * 2 + shadowHits * 2 + stripeHits * 2;
    if (score >= threshold && gradientHits + shadowHits + stripeHits >= 2) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-excessive-decoration",
          commitSha,
          path,
          startLine: 1,
          title: "High density of decorative boxes, gradients, or heavy shadows",
          summary: `${path} combines ${badgeHits} badge/pill patterns, ${gradientHits} gradient(s), ${shadowHits} heavy shadow(s), and ${stripeHits} accent stripe(s).`,
          consequence: "Excessive visual ornament competes with the actual information and primary actions.",
          action: "Remove decorative gradients, stripes, and wide drop shadows; keep badges only where status changes user action.",
          interfacePurpose,
        })
      );
      break;
    }
  }

  // 3. Eyebrow / kicker labels above headings
  const eyebrowSites = [];
  for (const [path, text] of markupEntries) {
    const m = text.match(/(?:class|className)\s*=\s*["'][^"']*\b(?:eyebrow|kicker)\b[^"']*["']/i);
    if (m) eyebrowSites.push({ path, startLine: lineAt(text, m.index) });
  }
  if (eyebrowSites.length > 0) {
    evidence.push(
      makeUiFinding({
        ruleId: "ui-eyebrow-kicker",
        commitSha,
        path: eyebrowSites[0].path,
        startLine: eyebrowSites[0].startLine,
        title: "Decorative eyebrow or kicker labels sit above headings",
        summary: `${eyebrowSites.length} file(s) place small .eyebrow or .kicker labels above section headings.`,
        consequence: "Extra pre-heading labels add visual clutter and rarely carry information the heading does not already state.",
        action: "Remove decorative kickers and let clear headings establish hierarchy on their own.",
        interfacePurpose,
        related: eyebrowSites.slice(1, 5),
      })
    );
  }

  // 4. Inconsistent design tokens across stylesheets (hardcoded colours without CSS variables)
  if (styleEntries.length > 0) {
    const allCss = styleEntries.map(([, txt]) => txt).join("\n");
    const hasTokens = /--[a-z0-9-]+\s*:/i.test(allCss);
    const hexMatches = allCss.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    const uniqueHex = new Set(hexMatches.map((h) => h.toLowerCase()));
    if (!hasTokens && uniqueHex.size >= 14) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-inconsistent-tokens",
          commitSha,
          path: styleEntries[0][0],
          startLine: 1,
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          title: `${uniqueHex.size} hardcoded colours used without shared design tokens`,
          summary: `Stylesheets define ${uniqueHex.size} distinct hex colours with no CSS custom properties (--color-* / --token-*).`,
          consequence: "Unshared colours drift across screens and make contrast or theme fixes repetitive.",
          action: "Consolidate recurring colours into a small set of CSS variables or Tailwind theme tokens.",
          interfacePurpose,
          related: styleEntries.slice(1, 4).map(([p]) => ({ path: p })),
        })
      );
    }
  }

  // 5. Competing calls to action in a single section / form
  for (const [path, text] of markupEntries) {
    const sections = text.match(/<(?:section|header|main|div)\b[^>]*class(?:Name)?=["'][^"']*(?:hero|cta|actions|banner)[^"']*["'][^>]*>[\s\S]{0,1200}?<\/(?:section|header|main|div)>/gi) || [];
    for (const block of sections) {
      const primaryBtns = (block.match(/<(?:button|a)\b[^>]*class(?:Name)?=["'][^"']*(?:\bbtn-primary\b|\bbg-(?:indigo|blue|violet|emerald|teal)-[56]00\b|\bprimary\b)[^"']*["']/gi) || []).length;
      if (primaryBtns >= 3) {
        const idx = text.indexOf(block);
        evidence.push(
          makeUiFinding({
            ruleId: "ui-competing-ctas",
            commitSha,
            path,
            startLine: lineAt(text, idx),
            title: "Multiple primary calls to action compete in the same section",
            summary: `${path} places ${primaryBtns} primary-styled buttons inside one hero or action group.`,
            consequence: "Users hesitate when multiple buttons claim equal priority.",
            action: "Keep one primary action per section and demote secondary options to plain links or subtle outlines.",
            interfacePurpose,
          })
        );
        break;
      }
    }
  }

  // 6. Heading hierarchy issues (multiple <h1> or skipped heading levels h1 -> h3)
  for (const [path, text] of markupEntries) {
    const headings = [...text.matchAll(/<h([1-6])\b/gi)].map((m) => ({
      level: Number.parseInt(m[1], 10),
      index: m.index,
    }));
    if (headings.length < 2) continue;
    const h1Count = headings.filter((h) => h.level === 1).length;
    let skipped = null;
    for (let i = 1; i < headings.length; i++) {
      if (headings[i].level - headings[i - 1].level > 1) {
        skipped = { from: headings[i - 1].level, to: headings[i].level, index: headings[i].index };
        break;
      }
    }
    if (h1Count > 1 || skipped) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-heading-hierarchy",
          commitSha,
          path,
          startLine: lineAt(text, skipped ? skipped.index : headings[1].index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "low",
          title: h1Count > 1 ? "Multiple top-level <h1> headings in one view" : `Heading hierarchy skips from <h${skipped.from}> to <h${skipped.to}>`,
          summary: h1Count > 1
            ? `${path} declares ${h1Count} <h1> elements.`
            : `${path} jumps directly from <h${skipped.from}> to <h${skipped.to}>.`,
          consequence: "Skipped heading levels confuse screen-reader outline navigation and weaken visual scanning.",
          action: "Use one <h1> per page and step heading levels sequentially (h1 -> h2 -> h3), using CSS for visual size.",
          interfacePurpose,
          patternKind: "accessibility",
        })
      );
      break;
    }
  }

  // 7. Inconsistent navigation / footer chrome across static HTML pages
  const htmlPages = markupEntries.filter(([p, txt]) => /\.html?$/i.test(p) && !/<meta[^>]+http-equiv=["']refresh["']/i.test(txt));
  if (htmlPages.length >= 3) {
    const navSigs = new Map();
    const footerSigs = new Map();
    for (const [p, html] of htmlPages) {
      const h = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/i);
      if (h) {
        const nav = h[1].match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);
        const sig = extractHrefList(nav ? nav[1] : h[1]);
        if (sig) navSigs.set(sig, [...(navSigs.get(sig) || []), p]);
      }
      const f = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i);
      if (f) {
        const sig = extractHrefList(f[1]);
        if (sig) footerSigs.set(sig, [...(footerSigs.get(sig) || []), p]);
      }
    }
    if (navSigs.size >= 2 || footerSigs.size >= 2) {
      const filesList = [];
      for (const grp of [...navSigs.values(), ...footerSigs.values()]) {
        if (!filesList.includes(grp[0])) filesList.push(grp[0]);
      }
      evidence.push(
        makeUiFinding({
          ruleId: "ui-inconsistent-chrome",
          commitSha,
          path: filesList[0] || htmlPages[0][0],
          startLine: 1,
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Navigation or footer links diverge across pages",
          summary: `Across ${htmlPages.length} HTML pages, header or footer link structures differ (${navSigs.size} header variant(s), ${footerSigs.size} footer variant(s)).`,
          consequence: "Visitors see shifting navigation menus as they move between pages.",
          action: "Generate header navigation and footer from one shared layout template.",
          interfacePurpose,
          related: filesList.slice(1, 5).map((p) => ({ path: p })),
        })
      );
    }
  }

  // 8. Static accessibility checks (missing alt, clickable div/span, focus outline removed, undersized text)
  const missingAlt = [];
  const clickableDivs = [];
  for (const [path, text] of markupEntries) {
    for (const m of text.matchAll(/<img\b([^>]*)>/gi)) {
      if (!/\balt\s*=/i.test(m[1])) {
        missingAlt.push({ path, startLine: lineAt(text, m.index) });
      }
    }
    for (const m of text.matchAll(/<(?:div|span)\b([^>]*\b(?:onClick|@click|on:click)\s*=[^>]*)>/gi)) {
      if (!/\brole\s*=/i.test(m[1]) || !/\btabIndex\s*=/i.test(m[1])) {
        clickableDivs.push({ path, startLine: lineAt(text, m.index) });
      }
    }
  }
  if (missingAlt.length > 0) {
    evidence.push(
      makeUiFinding({
        ruleId: "ui-a11y-missing-alt",
        commitSha,
        path: missingAlt[0].path,
        startLine: missingAlt[0].startLine,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        title: `Image element lacks alt text (${missingAlt.length} site${missingAlt.length === 1 ? "" : "s"})`,
        summary: `<img> tag(s) omit an alt attribute in ${missingAlt[0].path}.`,
        consequence: "Screen readers announce raw filenames or skip meaningful visual context.",
        action: 'Add descriptive alt text for informative images, or alt="" for purely decorative graphics.',
        interfacePurpose,
        patternKind: "accessibility",
        related: missingAlt.slice(1, 5),
      })
    );
  }
  if (clickableDivs.length > 0) {
    evidence.push(
      makeUiFinding({
        ruleId: "ui-a11y-clickable-non-interactive",
        commitSha,
        path: clickableDivs[0].path,
        startLine: clickableDivs[0].startLine,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        title: `Clickable non-interactive element without keyboard access (${clickableDivs.length} site${clickableDivs.length === 1 ? "" : "s"})`,
        summary: `Found <div> or <span> with a click handler missing role and keyboard tabIndex.`,
        consequence: "Keyboard-only and assistive-technology users cannot activate the control.",
        action: "Use a native <button> or <a> element instead of a clickable <div> or <span>.",
        interfacePurpose,
        patternKind: "accessibility",
        related: clickableDivs.slice(1, 5),
      })
    );
  }

  for (const [path, text] of styleEntries) {
    const tiny = text.match(/font-size\s*:\s*(?:0\.(?:[0-6]\d?)|[1-9]|10)px|font-size\s*:\s*0\.(?:[0-6]\d?|7[01])rem/i);
    if (tiny) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-undersized-text",
          commitSha,
          path,
          startLine: lineAt(text, tiny.index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Functional text sized below 11.5px / 0.72rem",
          summary: `${path} sets font-size below legible limits (${tiny[0]}).`,
          consequence: "Small labels and badges strain readability, especially on mobile screens.",
          action: "Increase small labels and metadata to at least 0.75rem (12px).",
          interfacePurpose,
          patternKind: "accessibility",
        })
      );
    }

    const focusNone = text.match(/outline\s*:\s*(?:none|0)\b/i);
    if (focusNone && !/:focus-visible\b/i.test(text)) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-a11y-focus-removed",
          commitSha,
          path,
          startLine: lineAt(text, focusNone.index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Focus outline removed without a visible keyboard indicator",
          summary: `${path} sets outline: none/0 with no :focus-visible replacement in the stylesheet.`,
          consequence: "Keyboard users lose track of which button or link currently has focus.",
          action: "Restore a clear :focus-visible outline or high-contrast focus ring on interactive elements.",
          interfacePurpose,
          patternKind: "accessibility",
        })
      );
    }

    const hiddenNav = text.match(/@media\s*\([^)]*max-width[\s\S]{0,200}?nav\s*\{\s*display\s*:\s*none\b/i);
    if (hiddenNav) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-hidden-mobile-nav",
          commitSha,
          path,
          startLine: lineAt(text, hiddenNav.index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Primary navigation hidden on narrow mobile viewports",
          summary: `${path} hides <nav> inside a max-width media query.`,
          consequence: "Phone visitors may be unable to reach other pages unless a separate mobile menu is wired.",
          action: "Verify mobile navigation in a narrow viewport and ensure every route stays reachable.",
          interfacePurpose,
          patternKind: "responsive",
        })
      );
    }
  }


  // ---- Design-slop taxonomy v1 (2026-12-14): Ethan benchmark findings ----
  // Corpus: test/corpus/design-slop/ (ethan-2026-12-14, adversarial, exceptions, held-out).
  // Taxonomy: docs/design-slop-taxonomy.md. Pattern-substitution aware: detection
  // keys on the underlying visual pattern (orientation/property/implementation),
  // never on a single literal class name or CSS property.
  const cssByPath = new Map();
  for (const [path, text] of styleEntries) cssByPath.set(path, text);
  for (const [path, text] of markupEntries) {
    const blocks = [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
    if (blocks.length) cssByPath.set(path, (cssByPath.get(path) || "") + "\n" + blocks.join("\n"));
  }
  const cssEntries = [...cssByPath.entries()];
  const stripTags = (s) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  const normWords = (s) => new Set(stripTags(s).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2));

  // 9. Accent stripe on ANY edge (border property, Tailwind class, pseudo-element bar,
  //    inset box-shadow stripe, or SVG rect) — decorative side/top/bottom stripes.
  const accentExempt = (ctx) => /focus-visible|:focus\b|aria-selected|role\s*=\s*["']tab|progress|meter/i.test(ctx);
  const accentSites = [];
  for (const [path, text] of cssEntries) {
    const hits = [];
    for (const m of text.matchAll(/\bborder-(?:left|right|top|bottom)\s*:\s*(?:[2-9]|\d{2,})px\s+(solid|double)\s+([^;}\n]+)/gi)) {
      // Transparent reserve borders (hover underlines that are invisible at rest) are not visible accent stripes.
      if (/transparent/i.test(m[2] || "")) continue;
      const before = text.slice(Math.max(0, m.index - 160), m.index);
      const braceIdx = before.lastIndexOf("}");
      const sel = braceIdx >= 0 ? before.slice(braceIdx) : before;
      if (accentExempt(sel)) continue;
      if (/blockquote/i.test(sel)) continue; // editorial pull-quote rule: legitimate exception (corpus: exceptions)
      if (/\b(?:table|thead|tbody|tfoot|tr|th|td)\b/i.test(sel)) continue; // table structure rule: functional, not decorative accent
      hits.push(m.index);
    }
    for (const m of text.matchAll(/([^{}]+)::?(?:before|after)\s*\{([^}]*)\}/gi)) {
      const sel = m[1], body = m[2];
      if (accentExempt(sel)) continue;
      const abs = /position\s*:\s*absolute/i.test(body);
      const edge = /\b(?:left|right|top|bottom)\s*:\s*0(?:px|rem|em)?\s*[;]/i.test(body);
      const thin = /\b(?:width|height)\s*:\s*(?:[1-6]px|0\.\d+rem|0\.\d+em)\b/i.test(body);
      const painted = /background(?:-color)?\s*:\s*(?!none|transparent|inherit|initial)/i.test(body);
      if (abs && edge && thin && painted) hits.push(m.index);
    }
    for (const m of text.matchAll(/box-shadow\s*:[^;]*inset\s+(?:(?:[2-9]|\d{2,})px\s+0\s+0|0\s+(?:[2-9]|\d{2,})px\s+0)/gi)) {
      hits.push(m.index);
    }
    if (hits.length) accentSites.push({ path, startLine: lineAt(text, hits[0]), count: hits.length });
  }
  for (const [path, text] of markupEntries) {
    const hits = [];
    // A selected tab's edge encodes state, so exempt only that element/state, never the component.
    const selectedTabAt = (idx) => {
      const start = text.lastIndexOf("<", idx);
      const end = text.indexOf(">", idx);
      if (start < 0 || end <= start) return false;
      const tag = text.slice(start, end + 1);
      return /role\s*=\s*["']tab["']/i.test(tag) && /aria-selected\s*=\s*["']true["']/i.test(tag);
    };
    for (const m of text.matchAll(/\bborder-([lrtb])-(?:\[[^\]]+\]|[248]|px)\b/g)) { if (!selectedTabAt(m.index)) hits.push(m.index); }
    for (const m of text.matchAll(/\bstyle\s*=\s*["'][^"']*border-(?:left|right|top|bottom)\s*:\s*(?:[2-9]|\d{2,})px/gi)) { if (!selectedTabAt(m.index)) hits.push(m.index); }
    // SVG stripe = thin rect spanning the container (100% / >=100px in the long axis).
    // Thin rects inside diagrams/charts (wires, bars, schematic parts) are not stripes.
    for (const m of text.matchAll(/<rect\b[^>]*>/gi)) {
      const tag = m[0];
      const w = (tag.match(/\bwidth\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
      const h = (tag.match(/\bheight\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
      const thin = (v) => /^[2-6]$/.test(v);
      const span = (v) => v === "100%" || /^\d{3,}(?:px)?$/.test(v);
      if ((thin(w) && span(h)) || (thin(h) && span(w))) hits.push(m.index);
    }
    if (hits.length) accentSites.push({ path, startLine: lineAt(text, hits[0]), count: hits.length });
  }
  if (accentSites.length > 0) {
    const total = accentSites.reduce((n, s) => n + s.count, 0);
    evidence.push(makeUiFinding({
      ruleId: "ui-accent-border",
      commitSha, path: accentSites[0].path, startLine: accentSites[0].startLine,
      classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
      severity: total >= 3 ? "medium" : "low", confidence: "high",
      title: "Decorative accent stripe on a card, callout, or heading edge",
      summary: `${total} accent-stripe treatment(s) across ${accentSites.length} file(s): a coloured band on one edge (any orientation or CSS technique) used as decoration rather than to encode state or structure.`,
      consequence: "Edge stripes are a recognisable generated-template convention; they add ornament without information and draw the eye to container edges instead of content.",
      action: "Remove the decorative stripe. If the edge encodes real state (selected tab, focus, progress, table structure), keep it and document that purpose; pattern substitution to another edge or technique does not resolve the finding.",
      interfacePurpose, related: accentSites.slice(1, 5),
    }));
  }

  // 10. Eyebrow/kicker broadening: tracked-uppercase labels by computed style signature,
  //     regardless of class name (pattern substitution), plus redundancy vs following heading.
  const trackedCapsClasses = new Set();
  for (const [, text] of cssEntries) {
    for (const m of text.matchAll(/\.([a-zA-Z0-9_-]+)\s*\{([^}]*)\}/g)) {
      const body = m[2];
      if (/text-transform\s*:\s*uppercase/i.test(body) && /letter-spacing\s*:\s*(?:0?\.[1-9]\d*|[1-9]\d*(?:\.\d+)?)em/i.test(body)) trackedCapsClasses.add(m[1]);
    }
  }
  const eyebrowTextBySite = [];
  const eyebrowSiteKeys = new Set();
  const recordEyebrow = (path, text, index, textual) => {
    const key = `${path}:${index}`;
    if (eyebrowSiteKeys.has(key)) return;
    eyebrowSiteKeys.add(key);
    eyebrowTextBySite.push({ path, startLine: lineAt(text, index), text: textual, hasHeadingAfter: true });
  };
  const INLINE_LABEL_TAGS = new Set(["span", "small", "em", "mark"]);
  const maskBlocks = (raw) => raw.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, (block) => block.replace(/[^\n]/g, " "));
  const rangesOf = (text, tag) => {
    const out = [];
    const lower = text.toLowerCase();
    const open = `<${tag}`;
    const close = `</${tag}>`;
    let i = 0;
    for (;;) {
      let s = lower.indexOf(open, i);
      while (s >= 0 && !/[\s>]/.test(lower[s + open.length] || "")) s = lower.indexOf(open, s + 1);
      if (s < 0) break;
      const e = lower.indexOf(close, s + open.length);
      if (e < 0) break;
      out.push([s, e + close.length]);
      i = e + close.length;
    }
    return out;
  };
  const inRanges = (idx, ranges) => ranges.some(([a, b]) => idx >= a && idx < b);
  for (const [path, rawText] of markupEntries) {
    const text = maskBlocks(rawText);

    // 10a. Existing class/style signature (literal names, tracked-uppercase CSS,
    //      inline tracked-caps). Behaviour preserved; line numbers stay exact
    //      because style/script blocks are masked with newlines, not collapsed.
    const styleTagRe = /<([a-z][a-z0-9]*)\b(?=[^>]*(?:class|className|style)\s*=)([^>]*)>([\s\S]{0,120}?)<\/\1>/gi;
    for (const m of text.matchAll(styleTagRe)) {
      const attrs = m[2];
      const classVal = (attrs.match(/(?:class|className)\s*=\s*["']([^"']*)["']/i) || [])[1] || "";
      const styleVal = (attrs.match(/style\s*=\s*["']([^"']*)["']/i) || [])[1] || "";
      const classes = classVal.split(/\s+/).filter(Boolean);
      const textual = stripTags(m[3]);
      if (!textual || textual.length > 80) continue;
      const literal = classes.some((c) => /eyebrow|kicker|pretitle|overline|suptitle|section-label/i.test(c));
      const tracked = classes.some((c) => trackedCapsClasses.has(c));
      const inlineTracked = /text-transform\s*:\s*uppercase[^'"]*letter-spacing\s*:\s*(?:0?\.[1-9]|1)/i.test(styleVal) || /letter-spacing\s*:\s*(?:0?\.[1-9]|1)[^'"]*text-transform\s*:\s*uppercase/i.test(styleVal);
      if (!literal && !tracked && !inlineTracked) continue;
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 400);
      const beforeEl = text.slice(0, m.index);
      const lastNavOpen = beforeEl.lastIndexOf("<nav");
      const lastNavClose = beforeEl.lastIndexOf("</nav>");
      const insideNav = lastNavOpen > lastNavClose;
      const navTag = insideNav ? beforeEl.slice(lastNavOpen, lastNavOpen + 220) : "";
      if (insideNav && (/breadcrumb/i.test(navTag) || /breadcrumb|crumbs/i.test(classVal))) continue;
      // Eyebrow = label that immediately precedes a heading. Tracked-caps labels
      // elsewhere (brand sublines, table heads, badges) are not eyebrows.
      if (!/<h[1-3]\b/i.test(after)) continue;
      const headingSoon = after.slice(0, after.search(/<h[1-3]\b/i) + 8);
      const interveningBlocks = (headingSoon.match(/<(?:p|div|section|article|header|footer)\b/gi) || []).length;
      if (interveningBlocks > 1) continue;
      recordEyebrow(path, text, m.index, textual);
    }

    // 10a-2. Structural signature: a short inline label sitting immediately before
    //      a heading is an eyebrow even when it is sentence case or a bare
    //      number and uses no semantic class name. Pattern-level only; never
    //      keyed to a specific class, business, or wording.
    const navRanges = rangesOf(text, "nav");
    const svgRanges = rangesOf(text, "svg");
    const linkRanges = rangesOf(text, "a");
    const buttonRanges = rangesOf(text, "button");
    const headingRanges = ["h1", "h2", "h3", "h4", "h5", "h6"].flatMap((h) => rangesOf(text, h));
    const leafTagRe = /<([a-z][a-z0-9]*)\b([^>]*)>([^<]{0,120}?)<\/\1>/gi;
    for (const m of text.matchAll(leafTagRe)) {
      const tag = m[1].toLowerCase();
      if (!INLINE_LABEL_TAGS.has(tag)) continue;
      const textual = stripTags(m[3]);
      if (!textual || textual.length > 40) continue;
      if (textual.split(/\s+/).filter(Boolean).length > 4 || /[.!?]$/.test(textual)) continue;
      if (inRanges(m.index, navRanges) || inRanges(m.index, svgRanges) || inRanges(m.index, linkRanges) || inRanges(m.index, buttonRanges) || inRanges(m.index, headingRanges)) continue;
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 400);
      // Must be directly adjacent to its heading, optionally separated only by
      // one wrapper element (e.g. <span>01</span><div><h3>).
      if (!/^\s*(?:<div\b[^>]*>\s*)?<h[1-3]\b/i.test(after)) continue;
      recordEyebrow(path, text, m.index, textual);
    }
  }
  if (eyebrowTextBySite.length > 0 && !evidence.some((e) => e.ruleId === "ui-eyebrow-kicker")) {
    evidence.push(makeUiFinding({
      ruleId: "ui-eyebrow-kicker", commitSha, path: eyebrowTextBySite[0].path, startLine: eyebrowTextBySite[0].startLine,
      classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION, severity: "low", confidence: "high",
      title: "Decorative eyebrow or kicker labels sit above headings",
      summary: `${eyebrowTextBySite.length} pre-heading label(s) found by style signature or structural position (short inline label immediately before a heading, class name independent): small labels above headings are a recognisable generated-template convention even when renamed or restyled.`,
      consequence: "Pre-heading labels add clutter and rarely carry information the heading does not state; renamed classes do not change the visual pattern.",
      action: "Delete the label and let the heading speak, or fold genuinely needed words into the heading/body. Keep only true breadcrumbs or navigational indices.",
      interfacePurpose, related: eyebrowTextBySite.slice(1, 5).map((s) => ({ path: s.path, startLine: s.startLine })),
    }));
  }
  // 10b. Redundant label: eyebrow text duplicates the following heading.
  for (const [path, text] of markupEntries) {
    const seq = [...text.matchAll(/<(?:p|span|div)\b[^>]*>([\s\S]{0,120}?)<\/(?:p|span|div)>\s*<h([1-3])\b[^>]*>([\s\S]{0,200}?)<\/h\2>/gi)];
    let done = false;
    for (const m of seq) {
      const label = stripTags(m[1]), heading = stripTags(m[3]);
      if (!label || label.length > 60 || !heading) continue;
      const lw = normWords(label), hw = normWords(heading);
      if (lw.size === 0) continue;
      const overlap = [...lw].filter((w) => hw.has(w)).length / lw.size;
      const styled = /eyebrow|kicker|pretitle|overline|label/i.test(m[0]) || trackedCapsClasses.size > 0;
      if (overlap >= 0.6 && styled) {
        evidence.push(makeUiFinding({
          ruleId: "ui-redundant-label", commitSha, path, startLine: lineAt(text, m.index),
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION, severity: "low", confidence: "medium",
          title: "Section label repeats the heading beneath it",
          summary: `Label "${label.slice(0, 60)}" restates heading "${heading.slice(0, 80)}" instead of adding information.`,
          consequence: "Duplicated labels make pages feel auto-generated and slower to scan.",
          action: "Remove one of the two; keep the clearer heading.",
          interfacePurpose,
        }));
        done = true; break;
      }
    }
    if (done) break;
  }

  // 11. Hero headline construction: overlong / keyword-list headlines + name/location repetition.
  for (const [path, text] of markupEntries) {
    const h1 = text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    if (!h1) continue;
    const h1Text = stripTags(h1[1]);
    const words = h1Text.split(/\s+/).filter(Boolean);
    const commas = h1Text.split(",").map((s) => s.trim()).filter(Boolean);
    const keywordList = commas.length >= 3 && commas.every((c) => c.split(/\s+/).length <= 6) && words.length >= 7;
    const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const bizName = titleMatch ? stripTags(titleMatch[1]).split(/[|–—-]/)[0].trim() : "";
    let repetitions = 0;
    if (bizName && bizName.length > 3 && bizName.split(/\s+/).filter(Boolean).length >= 2) {
      const zoneStart = Math.max(0, h1.index - 2500);
      const zone = stripTags(text.slice(zoneStart, h1.index + h1[0].length + 600));
      repetitions = zone.toLowerCase().split(bizName.toLowerCase()).length - 1;
    }
    if (words.length > 14 || h1Text.length > 110 || keywordList || repetitions > 2) {
      evidence.push(makeUiFinding({
        ruleId: "ui-hero-headline-construction", commitSha, path, startLine: lineAt(text, h1.index),
        classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION, severity: "low", confidence: "medium",
        title: "Hero headline is overlong, keyword-stuffed, or repeats business name/location",
        summary: `H1 "${h1Text.slice(0, 90)}" (${words.length} words${keywordList ? ", comma-list of services" : ""}${repetitions > 2 ? `, business name repeated ${repetitions}x around the hero` : ""}) reads as constructed for search engines rather than written for a person.`,
        consequence: "Oversized constructed headlines dominate the page, repeat information shown elsewhere, and read as generated marketing copy.",
        action: "Write one short, specific headline a person would say; put service lists and location in the subhead or body once.",
        interfacePurpose,
      }));
      break;
    }
  }

  // 12. Arbitrary emphasis fragments inside headings (italic/coloured partial-phrase spans).
  for (const [path, text] of markupEntries) {
    const heads = [...text.matchAll(/<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
    const fragHeads = heads.filter((m) => /<(?:em|i|span|strong)\b/i.test(m[2]));
    const h1Frag = fragHeads.some((m) => m[1] === "1");
    if (h1Frag || fragHeads.length >= 2) {
      evidence.push(makeUiFinding({
        ruleId: "ui-heading-emphasis-fragment", commitSha, path, startLine: lineAt(text, fragHeads[0].index),
        classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT, severity: "low", confidence: "medium",
        title: "Partial-phrase emphasis fragments inside headings",
        summary: `${fragHeads.length} heading(s) emphasise a fragment with italic/accent styling (e.g. "${stripTags(fragHeads[0][2]).slice(0, 70)}").`,
        consequence: "Mid-heading colour/italic switches are a recognisable generated-hero mannerism and imply meaning the words should carry themselves.",
        action: "Set headings in one voice; if a phrase truly matters, give it its own line or sentence instead of styling a fragment.",
        interfacePurpose,
      }));
      break;
    }
  }

  // 13. Fake affordances: dotted leaders implying prices/values that are absent; dead # CTAs.
  for (const [path, text] of markupEntries) {
    const css = cssByPath.get(path) || "";
    const dottedLeader = /::?(?:after|before)\s*\{[^}]*border-bottom\s*:[^;]*dotted/i.test(css) || /leader|dot-leader/i.test(text) && /dotted/i.test(css);
    // Locality: a price mentioned anywhere else on the page (or in a script) does not
    // redeem leaders in a specific list. Strip scripts, then look for values near the list.
    const noScript = text.replace(/<script[\s\S]*?<\/script>/gi, " ");
    const leaderAt = noScript.search(/class\s*=\s*["'][^"']*(?:board-list|leader|menu-list)[^"']*["']/i);
    const localZone = leaderAt >= 0 ? noScript.slice(leaderAt, leaderAt + 2500) : noScript;
    const hasPrices = /\$\s?\d|AUD\s?\d|\bprice\b|\bfrom\s+\$/i.test(localZone);
    if (dottedLeader && !hasPrices) {
      evidence.push(makeUiFinding({
        ruleId: "ui-fake-affordance", commitSha, path, startLine: 1,
        classification: CLASSIFICATIONS.INFERRED_RISK, severity: "low", confidence: "medium",
        title: "Dotted leaders imply prices or values that the page never shows",
        summary: `${path} renders dotted menu/price leaders but shows no price or value for the items they align.`,
        consequence: "The layout promises priced information and delivers none, which reads as unfinished template chrome.",
        action: "Either show the values the leaders point to, or drop the leaders and list items plainly.",
        interfacePurpose,
      }));
      break;
    }
    const deadCta = text.match(/<a\b[^>]*href\s*=\s*["']#["'][^>]*class\s*=\s*["'][^"']*\bbtn\b/i);
    if (deadCta) {
      evidence.push(makeUiFinding({
        ruleId: "ui-fake-affordance", commitSha, path, startLine: lineAt(text, deadCta.index),
        classification: CLASSIFICATIONS.INFERRED_RISK, severity: "medium", confidence: "high",
        title: "Primary-looking button links nowhere (href=\"#\")",
        summary: `${path} styles an anchor as a button but points it at "#".`,
        consequence: "Visitors are promised an action that does nothing.",
        action: "Point the control at a real destination (tel:, mailto:, or a real route) or remove the button styling.",
        interfacePurpose,
      }));
      break;
    }
  }

  // 15. Floating caption cards overlapping hero imagery.
  for (const [path, text] of markupEntries) {
    const css = cssByPath.get(path) || "";
    const capClass = [...css.matchAll(/\.([a-zA-Z0-9_-]*(?:caption|hero-cap)[a-zA-Z0-9_-]*)\s*\{([^}]*)\}/gi)]
      .filter((m) => /position\s*:\s*absolute/i.test(m[2])).map((m) => m[1]);
    const used = capClass.find((c) => text.includes(c));
    if (used) {
      evidence.push(makeUiFinding({
        ruleId: "ui-floating-caption", commitSha, path, startLine: lineAt(text, text.indexOf(used)),
        classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT, severity: "low", confidence: "medium",
        title: "Floating caption card overlays the hero image",
        summary: `Absolutely-positioned caption card (".${used}") floats over imagery instead of sitting in the page flow.`,
        consequence: "Floating captions are a generated-hero mannerism; they detach description from content and can obscure the photo.",
        action: "Place the caption in normal flow (figcaption under the image) or fold its words into the adjacent copy.",
        interfacePurpose,
      }));
      break;
    }
  }


  // 16. Tracked-caps label system (taxonomy v1.1, round-4 founder-pattern pass):
  // short tracked-uppercase labels in label/furniture roles — caption titles,
  // column subheads, step markers, panel heads — under ANY class name or via
  // descendant selectors. Exemptions: nav links, table headers, brand lockup
  // sublines, interactive elements, and SVG-internal simulated labels.
  {
    const trackedSelClasses = new Set(trackedCapsClasses);
    const trackedSelTags = []; // {tag, ancestorClasses[]}
    for (const [, cssText] of cssEntries) {
      for (const m of cssText.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const sel = m[1].trim(), body = m[2];
        if (!/text-transform\s*:\s*uppercase/i.test(body)) continue;
        if (!/letter-spacing\s*:\s*(?:0?\.[1-9]\d*|[1-9]\d*(?:\.\d+)?)em/i.test(body)) continue;
        const lastCompound = sel.split(/[\s>+~]+/).pop() || "";
        const tagM = lastCompound.match(/^([a-z][a-z0-9]*)/i);
        const selClasses = [...sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((x) => x[1]);
        const finalClasses = [...lastCompound.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((x) => x[1]);
        for (const c of finalClasses) trackedSelClasses.add(c);
        if (tagM) {
          const ancestorTags = sel.split(/[\s>+~]+/).slice(0, -1).map((c) => (c.match(/^([a-z][a-z0-9]*)/i) || [])[1]).filter(Boolean).map((x) => x.toLowerCase());
          trackedSelTags.push({ tag: tagM[1].toLowerCase(), classes: selClasses, ancestorTags });
        }
      }
    }
    const spanOf = (text, open, close) => {
      const spans = [];
      let i = 0;
      for (;;) {
        const s = text.indexOf(open, i); if (s < 0) break;
        const e = text.indexOf(close, s); if (e < 0) break;
        spans.push([s, e + close.length]); i = e + close.length;
      }
      return spans;
    };
    const inAny = (idx, spans) => spans.some(([a, b]) => idx >= a && idx < b);
    const trackedSites = [];
    const TRACKED_TAGS = ["span", "b", "strong", "small", "div", "p", "h1", "h2", "h3", "h4", "figcaption"];
    for (const [path, rawText] of markupEntries) {
      const text = rawText.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ");
      const navSpans = spanOf(text.toLowerCase(), "<nav", "</nav>");
      const linkSpans = spanOf(text.toLowerCase(), "<a", "</a>");
      const svgSpans = spanOf(text.toLowerCase(), "<svg", "</svg>");
      for (const tag of TRACKED_TAGS) {
        const tagRe = new RegExp(`<(${tag})\\b([^>]*)>([\\s\\S]{0,120}?)<\\/\\1>`, "gi");
        for (const m of text.matchAll(tagRe)) {
          if (inAny(m.index, navSpans) || inAny(m.index, svgSpans) || inAny(m.index, linkSpans)) continue;
          const attrs = m[2];
          const classVal = (attrs.match(/(?:class|className)\s*=\s*["']([^"']*)["']/i) || [])[1] || "";
          const styleVal = (attrs.match(/style\s*=\s*["']([^"']*)["']/i) || [])[1] || "";
          const classes = classVal.split(/\s+/).filter(Boolean);
          if (classes.some((c) => /wordmark|brand|logo|wm-|bsub/i.test(c))) continue;
          const textual = stripTags(m[3]);
          if (!textual || textual.length > 60 || textual.split(/\s+/).filter(Boolean).length > 7) continue;
          const inlineTracked = /text-transform\s*:\s*uppercase/i.test(styleVal) && /letter-spacing\s*:\s*(?:0?\.[1-9]|1)/i.test(styleVal);
          const byClass = classes.some((c) => trackedSelClasses.has(c));
          let byTag = false;
          if (!byClass && !inlineTracked) {
            const before = text.slice(Math.max(0, m.index - 2000), m.index);
            byTag = trackedSelTags.some((ts) => ts.tag === tag && (ts.classes.some((c) => before.includes(c)) || (ts.ancestorTags && ts.ancestorTags.length && ts.ancestorTags.every((at) => before.includes(`<${at}`)))));
          }
          if (byClass || inlineTracked || byTag) {
            trackedSites.push({ path, startLine: lineAt(text, m.index), text: textual });
          }
        }
      }
    }
    if (trackedSites.length > 0) {
      evidence.push(makeUiFinding({
        ruleId: "ui-tracked-label", commitSha, path: trackedSites[0].path, startLine: trackedSites[0].startLine,
        classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
        severity: trackedSites.length >= 4 ? "medium" : "low", confidence: "medium",
        title: "Tracked-uppercase micro-labels used as section furniture",
        summary: `${trackedSites.length} short tracked-caps label(s) (e.g. "${trackedSites[0].text.slice(0, 40)}"): renamed classes and liquidated eyebrows still render as the same label system. Navigation, table headers, brand lockups and SVG-internal labels are exempt.`,
        consequence: "A page built from tracked-caps micro-labels reads as generated template chrome even when each label is small; the repetition is the tell.",
        action: "Restyle labels in sentence case (keep the typeface/genre, drop tracking+uppercase), fold them into the adjacent heading or caption text, or delete where the heading already says it.",
        interfacePurpose, related: trackedSites.slice(1, 6).map((s) => ({ path: s.path, startLine: s.startLine })),
      }));
    }
  }

  return {
    scannerRun: {
      tool: "ui-design",
      version: "4.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length,
    },
    evidence,
  };
}
