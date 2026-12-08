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
    confidence: "medium",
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
