/* Pure-JS user-facing copywriting extractor & structural auditor.
 *
 * Extracts visible UI copy from HTML, Astro, Vue, Svelte, JSX/TSX markup/attrs,
 * localisation JSON resources, and CLI help definitions without requiring Node
 * builtins or the TypeScript compiler package so Browser Free and Node Docker
 * assessments execute the exact same copywriting logic.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";

const MARKUP_EXT = /\.(?:html?|astro|vue|svelte)$/i;
const JSX_EXT = /\.(?:jsx|tsx)$/i;
const LOCALE_JSON_RE = /(?:^|\/)(?:locales?|i18n|messages|translations)\/.*\.json$/i;
const LEGAL_PATH_RE = /(?:^|\/)(?:terms|privacy|legal|policy|cookies?|compliance|licence|license)/i;
const TECHNICAL_DOCS_PATH_RE = /(?:^|\/)(?:methodology|docs|documentation|architecture|security|specs?|reference|api-docs)(?:\/|\.|$)/i;

const UI_ATTR_NAMES = new Set([
  "placeholder",
  "aria-label",
  "alt",
  "title",
  "label",
  "description",
  "emptymessage",
  "errormessage",
  "helpertext",
]);

function lineAt(text, index) {
  if (!text || index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function extractMarkupSegments(path, rawText) {
  const segments = [];
  const isLegal = LEGAL_PATH_RE.test(path);
  let text = rawText;

  if (/\.astro$/i.test(path) && text.startsWith("---")) {
    const endFm = text.indexOf("\n---", 3);
    if (endFm !== -1) {
      const prefixLines = text.slice(0, endFm + 4).replace(/[^\n]/g, " ");
      text = prefixLines + text.slice(endFm + 4);
    }
  }

  const masked = text
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => m.replace(/[^\n]/g, " "));

  const blockRe = /<(h[1-6]|p|li|button|a|label|td|th|figcaption|summary|dt|dd)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  for (const m of masked.matchAll(blockRe)) {
    const tag = m[1].toLowerCase();
    let stripped = m[3].replace(/<\/?(?:code|em|strong|b|i|span|a|small|kbd|mark|sub|sup)\b[^>]*>/gi, "");
    for (let pass = 0; pass < 3; pass++) {
      stripped = stripped.replace(/\{[^{}]*\}/g, " ");
    }
    stripped = stripped.replace(/<[^>]+>/g, " ");
    const inner = decodeHtmlEntities(stripped)
      .replace(/\s+/g, " ")
      .replace(/\s+([,.;:!?])/g, "$1")
      .replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")")
      .trim();
    if (!inner || inner.length < 2) continue;
    if (/\$\{|=>|\?\s*['"`]|:\s*['"`]\w|&&\s*\(|\|\|\s*\(|`[^`]*$/.test(inner)) continue;
    const before = masked.slice(Math.max(0, m.index - 800), m.index);
    const inNavChrome = /<(?:nav|header|footer)\b[^>]*>(?![\s\S]*<\/(?:nav|header|footer)>)/i.test(before);
    segments.push({
      path,
      startLine: lineAt(text, m.index),
      tag,
      isHeading: /^h[1-6]$/.test(tag),
      isCta: tag === "button" || (tag === "a" && /class\s*=\s*["'][^"']*btn/i.test(m[2] || "")),
      isNavChrome: inNavChrome,
      isLegal,
      text: inner,
    });
  }

  const attrRe = /\b(placeholder|aria-label|alt|title|label|description|emptyMessage|errorMessage|helperText)\s*=\s*(["'])([^"'\n]{3,200})\2/gi;
  for (const m of masked.matchAll(attrRe)) {
    const attrName = m[1].toLowerCase();
    if (!UI_ATTR_NAMES.has(attrName)) continue;
    const val = decodeHtmlEntities(m[3]).trim();
    if (!val || /\$\{/.test(val)) continue;
    segments.push({
      path,
      startLine: lineAt(text, m.index),
      tag: attrName,
      isHeading: false,
      isCta: false,
      isNavChrome: false,
      isLegal,
      text: val,
    });
  }

  return segments;
}

function extractJsxSegments(path, rawText) {
  // Mask line/block comments outside URLs and template logic while preserving line numbers
  const masked = rawText
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/^\s*\/\/.*$/gm, (m) => m.replace(/[^\n]/g, " "));
  return extractMarkupSegments(path, masked);
}

function extractLocaleSegments(path, text) {
  const segments = [];
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return segments;
  }
  const walk = (obj) => {
    if (!obj || typeof obj !== "object") return;
    for (const val of Object.values(obj)) {
      if (typeof val === "string") {
        const cleaned = val.replace(/\s+/g, " ").trim();
        if (cleaned.length >= 3 && /[a-zA-Z]{2,}/.test(cleaned)) {
          segments.push({
            path,
            startLine: 1,
            tag: "locale",
            isHeading: false,
            isCta: false,
            isNavChrome: false,
            isLegal: LEGAL_PATH_RE.test(path),
            text: cleaned,
          });
        }
      } else if (typeof val === "object") {
        walk(val);
      }
    }
  };
  walk(parsed);
  return segments;
}

function extractCliHelpSegments(path, text) {
  const segments = [];
  for (const m of text.matchAll(/\b(?:help|description|epilog)\s*[:=]\s*["']([^"'\n]{8,220})["']/gi)) {
    segments.push({
      path,
      startLine: lineAt(text, m.index),
      tag: "cli-help",
      isHeading: false,
      isCta: false,
      isNavChrome: false,
      isLegal: false,
      text: m[1].trim(),
    });
  }
  return segments;
}

export function extractUserFacingCopy(tree, profile) {
  const files = (tree && tree.files) || {};
  const segments = [];
  for (const [path, text] of Object.entries(files)) {
    if (typeof text !== "string") continue;
    const role = profile?.fileRoles?.[path] || "production";
    if (role !== "production" && role !== "framework-entrypoint" && !(role === "data-static" && LOCALE_JSON_RE.test(path))) {
      continue;
    }
    if (MARKUP_EXT.test(path)) {
      segments.push(...extractMarkupSegments(path, text));
    } else if (JSX_EXT.test(path)) {
      segments.push(...extractJsxSegments(path, text));
    } else if (LOCALE_JSON_RE.test(path)) {
      segments.push(...extractLocaleSegments(path, text));
    } else if (profile?.applicationType === "cli-application" && /\.(?:py|js|ts|mjs)$/i.test(path)) {
      segments.push(...extractCliHelpSegments(path, text));
    }
  }
  return segments;
}

export const PROSE_PATTERNS = [
  {
    ruleId: "copy-placeholder",
    re: /\b(?:lorem\s+ipsum|coming\s+soon|acme\s+corp|TBD|TODO:\s*\w+|placeholder\s+text)\b|\[insert\s+[^\]]+\]/i,
    classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
    severity: "high",
    title: "Placeholder or unfinished text visible to users",
    why: "Unfinished placeholder copy undermines trust and leaves users without real instructions.",
    suggestion: "Replace with the real product label or remove the unfinished block before release.",
    mustPreserve: "Ensure the visible control or section has an accurate final label.",
    certainty: "replace_or_delete",
  },
  {
    ruleId: "copy-empty-claims",
    re: /\b(?:revolutionary|game-changing|best-in-class|world-class|next-generation|cutting-edge|unlock\s+the\s+power|supercharge|seamless(?:ly)?|effortless(?:ly)?|paradigm\s+shift|transformative|industry-leading)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Empty marketing claims replace concrete product facts",
    why: "Abstract superlatives make promises without explaining what the software actually does.",
    suggestion: "Replace adjectives like 'revolutionary' or 'seamless' with one specific capability, time saving, or measurable outcome.",
    mustPreserve: "Keep the core feature or benefit being described.",
    certainty: "replace_or_delete",
  },
  {
    ruleId: "copy-ai-phrases",
    re: /\b(?:delve|tapestry|testament|in\s+today's\s+fast-paced|let's\s+dive\s+in|here's\s+what\s+you\s+need\s+to\s+know|at\s+its\s+core|what\s+really\s+matters|fundamentally|evolving\s+landscape|indelible\s+mark|exciting\s+times\s+ahead)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Generic AI-style phrasing adds staging without substance",
    why: "Stock staging phrases occupy screen space without helping the reader decide or act.",
    suggestion: "Delete the staging phrase and state the direct user benefit or next step.",
    mustPreserve: "Keep any factual detail that follows the introductory phrase.",
    certainty: "replace_or_delete",
  },
  {
    ruleId: "copy-manufactured-contrast",
    re: /\b(?:(?:it's|that's|this\s+is)\s+not\s+(?:just\s+|only\s+|merely\s+)?[^.\n]{2,50},\s*(?:it's|but)|not\s+(?:just|only|merely)\s+[^.\n]{2,50},\s*but)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Manufactured 'not X, but Y' contrast in product copy",
    why: "The negative half rejects a strawman instead of stating directly what the product does.",
    suggestion: "Cut the 'not just X' setup and state the positive claim in one direct sentence.",
    mustPreserve: "Preserve the real capability named in the second half.",
    certainty: "replace_or_delete",
  },
  {
    ruleId: "copy-verbose-wording",
    re: /\b(?:utilize|facilitate|in\s+order\s+to|due\s+to\s+the\s+fact\s+that|at\s+this\s+point\s+in\s+time|in\s+the\s+event\s+that|could\s+potentially|might\s+arguably|it\s+is\s+worth\s+noting\s+that)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Wordy or over-hedged instructions slow down reading",
    why: "Multi-word fillers and stacked hedges make simple actions harder to scan.",
    suggestion: "Use direct plain verbs ('use' instead of 'utilize', 'to' instead of 'in order to', 'may' instead of 'could potentially').",
    mustPreserve: "Keep any genuine safety, billing, or legal condition intact.",
    certainty: "replace_or_delete",
  },
  {
    ruleId: "copy-vague-condition",
    re: /\b(?:if|where|when)\s+(?:needed|necessary|appropriate|applicable|possible)\b|\bas\s+(?:needed|necessary|appropriate)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Vague condition or optionality obscures whether the reader must act",
    why: "Phrases like 'if needed' or 'where appropriate' leave the reader guessing about the condition. Treat this as a contextual signal, not an automatic failure.",
    suggestion: "State the exact trigger, requirement or exception, or make the instruction direct (for example 'If your invoice is overdue, pay it now' or 'Attach the receipt').",
    mustPreserve: "Keep meaningful legal, safety or eligibility qualifications explicit and intact.",
    certainty: "review_first",
  },
];

const COMMON_ACRONYMS = new Set([
  "ABN", "ACN", "ACT", "AI", "API", "APIs", "AUD", "CEO", "CFO", "CI", "CLI", "CMS", "CRM", "CSS", "CSV", "CTO",
  "DNS", "FAQ", "FAQs", "FTP", "GB", "GST", "HTML", "HTTP", "HTTPS", "ID", "IDs", "IT", "JSON", "KB", "MB", "MIT", "NSW", "NT", "NZ", "OK",
  "PDF", "PDFs", "PR", "QA", "QLD", "QR", "README", "SA", "SEO", "SHA", "SLA", "SMS", "SQL", "SSL", "TAS", "TB", "TLS", "UI", "UK", "URL",
  "URLs", "US", "USA", "UX", "VIC", "WA", "YAML", "ZIP", "XML",
]);

function acronymExpandedOnPage(pageText, code) {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const before = new RegExp(
    `\\b[A-Za-z][A-Za-z-]+(?:\\s+[A-Za-z][A-Za-z-]+){0,5}\\s*\\(\\s*${escaped}\\s*\\)`
  );
  const after = new RegExp(`\\b${escaped}\\s*\\([A-Za-z][^)]{3,}\\)`);
  return before.test(pageText) || after.test(pageText);
}

const WEAK_CTA_RE = /^(?:submit|click\s+here|learn\s+more|get\s+started|read\s+more)$/i;

const CTA_IMPL_TERM_RE = /\b(?:supports?|accepts?|powered\s+by|via\s+\w+|uses?\s+\w+|promo\s*codes?|coupons?|stripe|paypal|paddle|oauth|saml|sso|jwt|webhook|api|docker|container(?:ised|ized)?|serverless|isolated|encrypted|gdpr|soc\s*2|pci|json|markdown|async|queued|stays?\s+in\s+browser|runs?\s+in\s+browser|in[\s-]browser|zero\s+upload|no\s+upload|client[\s-]side)\b/i;
const CTA_IMPL_PHRASE_RE = /\b(?:supports?\s+promo(?:\s*codes?)?|promo\s*codes?\s+accepted|powered\s+by\s+\w+|via\s+(?:stripe|api|webhook|oauth)|container(?:ised|ized)\s+\w+|isolated\s+infrastructure)\b/i;

function hasImplQualifierInParens(text) {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (ch === ")" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        if (CTA_IMPL_TERM_RE.test(text.slice(start, i))) return true;
        start = -1;
      }
    }
  }
  return false;
}

const IMPL_LEAKAGE_PATTERNS = [
  {
    re: /\b(?:stripe|paypal|paddle|braintree)\s+(?:promotion|promo|coupon|discount)\s+codes?\s+(?:accepted|supported|enabled)\b|\b(?:supports?|accepts?)\s+(?:stripe\s+)?(?:promotion|promo)\s+codes?\s+at\s+checkout\b/i,
    why: "Payment processors handle promotion codes at checkout; advertising processor mechanics in sales copy clutters the decision.",
  },
  {
    re: /\b(?:stripe|paypal|paddle)\s+(?:sends?|emails?|issues?)\s+(?:your\s+)?(?:payment\s+)?receipts?\b/i,
    why: "Automated payment receipts are expected checkout hygiene, not a product benefit to highlight in sales copy.",
  },
  {
    re: /\bcontainer(?:ised|ized)\s+(?:assessment|analysis|scan|job|processing|pipeline|worker)s?\s+runs?\s+on\s+isolated\s+infrastructure\b|\bruns?\s+on\s+isolated\s+(?:container(?:ised|ized)?\s+)?infrastructure\b|\bexecuted?\s+in\s+(?:ephemeral|isolated)\s+(?:docker\s+)?containers?\b/i,
    why: "Infrastructure isolation and container execution are internal implementation details rather than customer outcomes.",
  },
  {
    re: /\bwave\s+1\s*(?:to|-|–|—)\s*\d+\s+(?:markdown\s+|coding-agent\s+|engineering\s+|ticket\s+)*backlog\b/i,
    why: "Internal sprint or wave numbering exposes engineering workflow jargon instead of describing the prioritised remediation backlog.",
  },
  {
    re: /\bpure-js\s+(?:engine|engineering|checks?|scanners?)\b|\boutside\s+browser\s+budget\b|\bcontainer-only\s+tools\s+deferred\b|\buploaded\s+encrypted\s+over\s+https\b/i,
    why: "Runtime implementation constraints ('pure-JS', 'browser budget', 'encrypted over HTTPS') expose engineering internals instead of clear user-facing limits.",
  },
];

const ROADMAP_LEAKAGE_RE = /\b(?:architecture\s+ready|pricing\s+pending\s+review|planned\s+(?:roadmap|low-cost\s+tier|future\s+tier)|feature\s+index\s+and\s+evidence\s+schema|internal\s+roadmap)\b/i;
const TOOL_STACK_TOKEN_RE = /\b(?:gitleaks|osv-scanner|opengrep|semgrep|sonarqube|snyk|trivy|bandit|eslint|oxlint|biome|prettier|stylelint|ruff|mypy|pylint|flake8|tsc|typescript\s+(?:compiler\s+)?ast|dependency-cruiser|dep-cruiser|lizard|impeccable(?:\s+cli)?|vale|codeql|checkov|tfsec|hadolint|shellcheck|docker|kubernetes|terraform|prometheus|grafana)\b/gi;

export function makeCopyEvidence({
  toolName,
  toolVersion,
  ruleId,
  commitSha,
  seg,
  classification,
  severity,
  title,
  why,
  suggestion,
  mustPreserve,
  certainty = "review_first",
  related = [],
}) {
  const loc = `${seg.path}:${seg.startLine}`;
  const snippet = seg.text.slice(0, 140);
  return makeEvidenceItem({
    tool: { name: toolName, version: toolVersion },
    ruleId,
    dimension: DIMENSIONS.COPYWRITING,
    commitSha,
    path: seg.path,
    startLine: seg.startLine,
    fileRole: "production",
    classification,
    severity,
    confidence: certainty === "replace_or_delete" ? "high" : "medium",
    title,
    summary: `${why} (${loc})`,
    evidence: {
      snippet,
      related,
      deletion: classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION ? suggestion : null,
      copy: {
        originalWording: snippet,
        location: loc,
        whyUnnecessary: why,
        suggestedChange: suggestion,
        mustPreserve,
        certainty,
      },
      consequence: why,
      recommendedAction: suggestion,
      verificationCriteria: [
        "Verify the updated wording fits the surrounding screen and preserves essential user instructions.",
      ],
    },
  });
}

export function runCopywritingStructuralAudit({ tree, profile, commitSha = "default-branch" }) {
  const started = Date.now();
  const appCheck = profile?.applicableChecks?.copywriting;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "copywriting-audit",
        version: "4.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const segments = extractUserFacingCopy(tree, profile);
  const contentSegs = segments.filter((s) => !s.isNavChrome && !s.isLegal);
  const evidence = [];

  for (const seg of contentSegs) {
    for (const pat of PROSE_PATTERNS) {
      const m = seg.text.match(pat.re);
      if (m) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: pat.ruleId,
            commitSha,
            seg,
            classification: pat.classification,
            severity: pat.severity,
            title: pat.title,
            why: pat.why,
            suggestion: `${pat.suggestion} (Matched "${m[0]}")`,
            mustPreserve: pat.mustPreserve,
            certainty: pat.certainty,
          })
        );
      }
    }
  }

  const weakCtas = contentSegs.filter((s) => s.isCta && WEAK_CTA_RE.test(s.text));
  if (weakCtas.length > 0) {
    evidence.push(
      makeCopyEvidence({
        toolName: "copywriting-audit",
        toolVersion: "4.0.0",
        ruleId: "copy-weak-cta",
        commitSha,
        seg: weakCtas[0],
        classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
        severity: "low",
        title: `Ambiguous button or link label ("${weakCtas[0].text}")`,
        why: "Generic action labels do not tell users what happens or what they receive when they click.",
        suggestion: "Use a specific verb and outcome, such as 'Create account', 'Download PDF report', or 'Save delivery settings'.",
        mustPreserve: "Keep the underlying action target and form submission behaviour unchanged.",
        certainty: "review_first",
        related: weakCtas.slice(1, 5).map((s) => ({ path: s.path, startLine: s.startLine })),
      })
    );
  }

  const implCtas = contentSegs.filter(
    (s) => s.isCta && (hasImplQualifierInParens(s.text) || CTA_IMPL_PHRASE_RE.test(s.text))
  );
  if (implCtas.length > 0) {
    evidence.push(
      makeCopyEvidence({
        toolName: "copywriting-audit",
        toolVersion: "4.0.0",
        ruleId: "copy-cta-implementation-detail",
        commitSha,
        seg: implCtas[0],
        classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
        severity: "medium",
        title: `Implementation detail inside CTA label ("${implCtas[0].text}")`,
        why: "Primary buttons and conversion links should state the customer outcome, not payment plumbing, vendor names, or technical capability qualifiers.",
        suggestion:
          "Remove the parenthetical or technical qualifier and keep a concise, outcome-focused action label (for example, 'Get my assessment' or 'Start free trial').",
        mustPreserve: "Keep the underlying checkout, form, or navigation behaviour intact.",
        certainty: "replace_or_delete",
        related: implCtas.slice(1, 5).map((s) => ({ path: s.path, startLine: s.startLine })),
      })
    );
  }

  for (const seg of contentSegs) {
    if (seg.isCta) continue;
    for (const pat of IMPL_LEAKAGE_PATTERNS) {
      const m = seg.text.match(pat.re);
      if (m) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: "copy-implementation-leakage",
            commitSha,
            seg,
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            title: "Internal implementation or checkout plumbing exposed in customer copy",
            why: pat.why,
            suggestion: `Remove the internal technical or processor detail ("${m[0]}") and state the customer benefit and delivery expectation in plain language.`,
            mustPreserve: "Keep accurate pricing, delivery timeframe, and essential customer expectations.",
            certainty: "replace_or_delete",
          })
        );
      }
    }

    const roadmapMatch = seg.text.match(ROADMAP_LEAKAGE_RE);
    if (roadmapMatch) {
      evidence.push(
        makeCopyEvidence({
          toolName: "copywriting-audit",
          toolVersion: "4.0.0",
          ruleId: "copy-roadmap-leakage",
          commitSha,
          seg,
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "medium",
          title: "Unlaunched roadmap or internal architecture status exposed on customer page",
          why: "Advertising unlaunched tiers, 'architecture ready' status, or internal schema names distracts buyers from what is actually for sale.",
          suggestion: `Remove the internal roadmap or architecture status ("${roadmapMatch[0]}") and present only active, purchasable options.`,
          mustPreserve: "Keep accurate pricing and scope for active offerings.",
          certainty: "replace_or_delete",
        })
      );
    }

    if (!seg.isHeading && !TECHNICAL_DOCS_PATH_RE.test(seg.path)) {
      const matchedTools = new Set(
        Array.from(seg.text.matchAll(TOOL_STACK_TOKEN_RE), (match) => match[0].toLowerCase().replace(/\s+/g, " "))
      );
      if (matchedTools.size >= 4) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: "copy-tool-stack-dump",
            commitSha,
            seg,
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            title: "Internal scanner or tool-stack inventory dumped into customer copy",
            why: `Listing ${matchedTools.size} internal scanner or tool names in sales copy forces customers to translate tooling into business outcomes.`,
            suggestion:
              "Summarise the customer outcomes (for example, security, dependency, and code-quality checks) and link to a technical methodology page for the full tool inventory.",
            mustPreserve: "Keep a link to technical documentation if buyers need exact tool details.",
            certainty: "review_first",
          })
        );
      }
    }
  }

  for (let i = 0; i < contentSegs.length - 1; i++) {
    const cur = contentSegs[i];
    const next = contentSegs[i + 1];
    if (!cur.isHeading || next.isHeading || cur.path !== next.path) continue;
    const hWords = new Set(cur.text.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
    if (hWords.size < 2) continue;
    const nextFirst = next.text.split(/[.!?]/)[0] || "";
    const nWords = nextFirst.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    if (nWords.length > 0 && nWords.length <= 12) {
      const overlap = nWords.filter((w) => hWords.has(w)).length;
      if (overlap / hWords.size >= 0.65 && nWords.length <= Math.max(8, hWords.size + 4)) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: "copy-redundant-heading",
            commitSha,
            seg: next,
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            title: "Opening sentence merely repeats the heading above it",
            why: "Repeating the heading slows down readers before giving them any useful detail.",
            suggestion: "Delete the repeated opening line and start directly with the concrete explanation or action.",
            mustPreserve: `Keep the heading "${cur.text}" and the factual details that follow.`,
            certainty: "replace_or_delete",
          })
        );
      }
    }
  }

  const acronymOccurrences = new Map();
  const pageText = contentSegs.map((seg) => seg.text).join("\n");
  for (const seg of contentSegs) {
    if (!/[a-z]/.test(seg.text)) continue;
    if (TECHNICAL_DOCS_PATH_RE.test(seg.path)) continue;
    for (const match of seg.text.matchAll(/\b[A-Z]{2,6}\b/g)) {
      const code = match[0];
      if (COMMON_ACRONYMS.has(code)) continue;
      if (!acronymOccurrences.has(code)) acronymOccurrences.set(code, { seg, count: 0 });
      acronymOccurrences.get(code).count += 1;
    }
  }
  for (const [code, occurrence] of acronymOccurrences) {
    if (acronymExpandedOnPage(pageText, code)) continue;
    evidence.push(
      makeCopyEvidence({
        toolName: "copywriting-audit",
        toolVersion: "4.0.0",
        ruleId: "copy-unexplained-acronym",
        commitSha,
        seg: occurrence.seg,
        classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
        severity: "low",
        title: `Acronym "${code}" appears without an expansion`,
        why: "Unexplained acronyms rely on knowledge some visitors may not share. Treat this as a contextual signal: check whether the intended audience knows the term or explain it on first use.",
        suggestion: `Spell out "${code}" on first use or link to a plain-English definition.`,
        mustPreserve: "Keep accurate technical, legal or brand terminology and any established product names.",
        certainty: "review_first",
      })
    );
  }

  const seenSentences = new Map();
  for (const seg of contentSegs) {
    if (seg.isHeading || seg.isCta) continue;
    for (const sentence of seg.text.split(/(?<=[.!?])\s+/)) {
      const clean = sentence.trim();
      const words = clean.split(/\s+/).filter(Boolean);
      if (words.length < 8) continue;
      const norm = clean.toLowerCase();
      const list = seenSentences.get(norm) || [];
      list.push({ ...seg, text: clean });
      seenSentences.set(norm, list);
    }
  }
  for (const [, occurrences] of seenSentences) {
    if (occurrences.length >= 2) {
      evidence.push(
        makeCopyEvidence({
          toolName: "copywriting-audit",
          toolVersion: "4.0.0",
          ruleId: "copy-repeated-messaging",
          commitSha,
          seg: occurrences[0],
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          title: `Identical promotional or explanatory sentence repeated ${occurrences.length} times`,
          why: "Repeating the same claim across multiple sections adds length without giving users new information.",
          suggestion: "State the point once where the user makes a decision and remove or tailor the repeated copy.",
          mustPreserve: "Keep the statement on the primary page or step where the user needs it.",
          certainty: "review_first",
          related: occurrences.slice(1, 5).map((o) => ({ path: o.path, startLine: o.startLine })),
        })
      );
      break;
    }
  }

  for (const seg of contentSegs) {
    if (seg.isHeading) continue;
    for (const sentence of seg.text.split(/(?<=[.!?])\s+/)) {
      const words = sentence.trim().split(/\s+/).filter(Boolean);
      if (words.length > 40) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: "copy-difficult-language",
            commitSha,
            seg: { ...seg, text: sentence.trim() },
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            title: `Long ${words.length}-word sentence may be hard to scan`,
            why: "Long multi-clause sentences can be harder to scan. Treat length as a contextual signal, not an automatic failure.",
            suggestion: "Split the sentence into shorter active sentences or a short list where that improves clarity.",
            mustPreserve: "Keep every factual condition, price, legal qualification or technical instruction intact.",
            certainty: "review_first",
          })
        );
        break;
      }
    }
  }

  return {
    scannerRun: {
      tool: "copywriting-audit",
      version: "4.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length,
    },
    evidence,
  };
}
