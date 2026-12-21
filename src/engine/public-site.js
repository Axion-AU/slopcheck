/**
 * Free public-site preview.
 *
 * Runs the existing design and copywriting scanners over the HTML and CSS a
 * visitor can already see, groups duplicate rule hits, ranks by what most
 * affects trust and conversion, and returns a small number of findings. The
 * full report stays a source-level assessment, not an unlock of this list.
 */

import { classifyRepository } from "./classify.js";
import { runUiDesignScanner } from "./scanners/ui-design.js";
import { runCopywritingStructuralAudit } from "./scanners/copywriting-core.js";

export const PUBLIC_SITE_PRIORITY = {
  "copy-placeholder": 100,
  "copy-empty-claims": 45,
  "ui-undersized-text": 90,
  "ui-hidden-mobile-nav": 88,
  "ui-a11y-focus-removed": 85,
  "ui-a11y-missing-alt": 82,
  "ui-excessive-decoration": 80,
  "ui-eyebrow-kicker": 76,
  "ui-nested-cards": 72,
  "ui-accent-border": 70,
  "ui-tracked-label": 68,
  "ui-heading-hierarchy": 64,
  "copy-redundant-heading": 40,
  "copy-repeated-messaging": 60,
  "copy-difficult-language": 58,
  "ui-heading-emphasis-fragment": 54,
  "ui-inconsistent-tokens": 50,
  "ui-redundant-label": 46,
};

const PUBLIC_TITLES = {
  "copy-placeholder": "Unfinished placeholder text is visible to visitors",
  "copy-empty-claims": "The page makes claims without saying what the product does",
  "ui-undersized-text": "Important text is too small to read comfortably",
  "ui-hidden-mobile-nav": "The main navigation disappears on mobile",
  "ui-a11y-focus-removed": "Keyboard focus is invisible",
  "ui-a11y-missing-alt": "Images are missing text alternatives",
  "ui-excessive-decoration": "The page is overloaded with decorative boxes, gradients and shadows",
  "ui-eyebrow-kicker": "Small label text sits above headings",
  "ui-nested-cards": "Cards are nested inside other cards",
  "ui-accent-border": "Decorative accent stripes are doing the visual work",
  "ui-tracked-label": "Tiny uppercase labels are used as section decoration",
  "ui-heading-hierarchy": "Heading levels skip, which breaks the page outline",
  "copy-redundant-heading": "The first sentence repeats the heading",
  "copy-repeated-messaging": "The same claim is repeated across sections",
  "copy-difficult-language": "Sentences are too long to scan",
  "ui-heading-emphasis-fragment": "Headings emphasise fragments rather than the point",
  "ui-inconsistent-tokens": "Dozens of one-off colours instead of a system",
  "ui-redundant-label": "A section label repeats the heading beneath it",
};

function cleanSummary(value) {
  return String(value || "")
    .replace(/\s*\(Source inspection only\.\)\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function areaFor(ruleId) {
  return String(ruleId || "").startsWith("copy-") ? "copy" : "design";
}

export function runPublicSitePreview({ html, css = [], url = "", limit = 3 } = {}) {
  const files = { "index.html": String(html || "") };
  let index = 0;
  const cssList = typeof css === "string" ? [css] : Array.isArray(css) ? css : [];
  for (const item of cssList) {
    const text = typeof item === "string" ? item : item?.text;
    if (typeof text === "string" && text.trim()) {
      files[`styles-${++index}.css`] = text;
    }
  }
  const paths = Object.keys(files);
  const tree = {
    paths,
    files,
    meta: { source: "public-url", url },
    bytesRead: files["index.html"].length,
    truncated: false,
  };
  const profile = classifyRepository(tree);
  const ui = runUiDesignScanner({ tree, profile, commitSha: "public-url" });
  const copy = runCopywritingStructuralAudit({ tree, profile, commitSha: "public-url" });
  const snippetOf = (finding) =>
    String(finding.evidence?.snippet || finding.evidence?.copy?.originalWording || "");
  const truePlaceholder = /\b(?:lorem\s+ipsum|acme\s+corp|TBD|TODO:\s*\w+|placeholder\s+text)\b|\[insert\s+[^\]]+\]/i;
  const pageHasComingSoon = /coming\s+soon/i.test(String(html || ""));
  const pageHasTruePlaceholder = truePlaceholder.test(String(html || ""));
  const isContentIndex = (String(html || "").match(/<article\b/gi) || []).length >= 3;
  const combined = [...(ui.evidence || []), ...(copy.evidence || [])].filter((finding) => {
    const snippet = snippetOf(finding);
    if (finding.ruleId === "copy-placeholder" && pageHasComingSoon && !pageHasTruePlaceholder) {
      return false;
    }
    if (finding.ruleId === "copy-placeholder" && /coming\s+soon/i.test(snippet) && !truePlaceholder.test(snippet)) {
      return false;
    }
    if (isContentIndex && (finding.ruleId === "copy-empty-claims" || finding.ruleId === "copy-redundant-heading")) {
      return false;
    }
    if (finding.ruleId === "copy-repeated-messaging" && snippet && !/[a-z0-9]/i.test(snippet)) {
      return false;
    }
    return true;
  });

  const groups = new Map();
  for (const finding of combined) {
    const ruleId = finding.ruleId || "unknown";
    if (!groups.has(ruleId)) groups.set(ruleId, []);
    groups.get(ruleId).push(finding);
  }

  const ranked = [...groups.entries()]
    .map(([ruleId, items]) => {
      const first = items[0];
      const count = items.length;
      const summary = cleanSummary(first.summary);
      const withCount = count > 1 && !/badge|gradient|shadow|accent|colour/i.test(summary)
        ? `${summary} Found ${count} times on the page.`
        : summary;
      const quote = cleanSummary(
        first.evidence?.snippet || first.evidence?.copy?.originalWording || "",
      ).slice(0, 240);
      return {
        ruleId,
        area: areaFor(ruleId),
        severity: first.severity || "low",
        title: PUBLIC_TITLES[ruleId] || first.title || "Design or copy issue",
        why: cleanSummary(first.evidence?.consequence) || "This affects how visitors read and trust the page.",
        evidence: quote
          ? `“${quote}”${count > 1 ? ` Found ${count} times on the page.` : ""}`
          : withCount || cleanSummary(first.title),
        action: cleanSummary(first.evidence?.recommendedAction) || "Review the cited element and correct it.",
        path: first.path || null,
        count,
        priority: PUBLIC_SITE_PRIORITY[ruleId] || 10,
      };
    })
    .sort((a, b) => b.priority - a.priority || b.count - a.count || a.title.localeCompare(b.title));

  const findings = ranked.slice(0, Math.max(1, Math.min(Number(limit) || 3, 10)));
  const designCount = combined.filter((f) => !String(f.ruleId || "").startsWith("copy-")).length;
  const copyCount = combined.length - designCount;

  return {
    url,
    findings,
    totalFindings: combined.length,
    totalGroups: ranked.length,
    counts: { design: designCount, copy: copyCount },
    checkedAt: new Date().toISOString(),
  };
}
