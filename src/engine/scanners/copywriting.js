/* Deterministic user-facing copywriting extractor & analyser.
 *
 * Extracts visible UI copy from HTML, Astro, Vue, Svelte, JSX/TSX AST nodes,
 * localisation JSON resources, and CLI help definitions while excluding code
 * comments, internal logs, test files, and developer documentation.
 *
 * Uses Vale (MIT) with runner-owned plain-language rules when available, plus
 * structural copy checks (redundant headings, repeated messaging, weak CTAs,
 * unnecessary introductions, difficult readability). Never treats punctuation
 * alone as evidence of poor writing.
 */

import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";

const MARKUP_EXT = /\.(?:html?|astro|vue|svelte)$/i;
const JSX_EXT = /\.(?:jsx|tsx)$/i;
const LOCALE_JSON_RE = /(?:^|\/)(?:locales?|i18n|messages|translations)\/.*\.json$/i;
const LEGAL_PATH_RE = /(?:^|\/)(?:terms|privacy|legal|policy|cookies?|compliance|licence|license)/i;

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
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ");
}

function extractMarkupSegments(path, rawText) {
  const segments = [];
  const isLegal = LEGAL_PATH_RE.test(path);
  let text = rawText;

  // Strip Astro frontmatter block if at top of file
  if (/\.astro$/i.test(path) && text.startsWith("---")) {
    const endFm = text.indexOf("\n---", 3);
    if (endFm !== -1) {
      const prefixLines = text.slice(0, endFm + 4).replace(/[^\n]/g, " ");
      text = prefixLines + text.slice(endFm + 4);
    }
  }

  // Blank out <script>, <style>, and HTML comments while preserving line numbers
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
      startLine: lineAt(rawText, m.index),
      tag,
      isHeading: /^h[1-6]$/.test(tag),
      isCta: tag === "button" || tag === "a",
      isNavChrome: inNavChrome,
      isLegal,
      text: inner,
    });
  }

  // Also check standalone placeholder / aria-label / alt attributes
  for (const m of masked.matchAll(/\b(placeholder|aria-label)\s*=\s*["']([^"']{2,140})["']/gi)) {
    segments.push({
      path,
      startLine: lineAt(rawText, m.index),
      tag: m[1].toLowerCase(),
      isHeading: false,
      isCta: false,
      isNavChrome: false,
      isLegal,
      text: decodeHtmlEntities(m[2].trim()),
    });
  }

  return segments;
}

function extractJsxSegments(path, text) {
  const segments = [];
  const isLegal = LEGAL_PATH_RE.test(path);
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.JS);

  function visit(node, context) {
    let nextCtx = context;
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(sf).toLowerCase();
      nextCtx = {
        tag,
        inNavChrome: context.inNavChrome || tag === "nav" || tag === "header" || tag === "footer",
      };
    }

    if (ts.isJsxText(node)) {
      const cleaned = node.getText(sf).replace(/\s+/g, " ").trim();
      if (cleaned && cleaned.length >= 2 && /[a-zA-Z]{2,}/.test(cleaned)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        segments.push({
          path,
          startLine: pos.line + 1,
          tag: context.tag || "text",
          isHeading: /^h[1-6]$/.test(context.tag || ""),
          isCta: context.tag === "button" || context.tag === "a" || context.tag === "link",
          isNavChrome: context.inNavChrome,
          isLegal,
          text: cleaned,
        });
      }
    } else if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
      const attrName = node.name.getText(sf).toLowerCase();
      if (UI_ATTR_NAMES.has(attrName)) {
        const val = node.initializer.text.trim();
        if (val.length >= 2) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          segments.push({
            path,
            startLine: pos.line + 1,
            tag: attrName,
            isHeading: false,
            isCta: false,
            isNavChrome: context.inNavChrome,
            isLegal,
            text: val,
          });
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, nextCtx));
  }

  visit(sf, { tag: "div", inNavChrome: false });
  return segments;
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

const PROSE_PATTERNS = [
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
];

const WEAK_CTA_RE = /^(?:submit|click\s+here|learn\s+more|get\s+started|read\s+more)$/i;

function makeCopyEvidence({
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

function mapValeCheckToRule(checkName) {
  if (checkName.includes("PlaceholderCopy")) return PROSE_PATTERNS[0];
  if (checkName.includes("EmptyMarketingClaims")) return PROSE_PATTERNS[1];
  if (checkName.includes("AiPhrases")) return PROSE_PATTERNS[2];
  if (checkName.includes("ManufacturedContrasts")) return PROSE_PATTERNS[3];
  return PROSE_PATTERNS[4];
}

export async function runValeCopywritingScanner({ tree, profile, commitSha = "default-branch" }) {
  const appCheck = profile?.applicableChecks?.copywriting;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("vale");
  const versionRaw = await probeVersion(bin, ["--version"]);
  if (!versionRaw) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: "vale binary not installed on host",
      },
      evidence: [],
    };
  }
  const version = versionRaw.replace(/^vale\s+version\s+/i, "").trim();

  const segments = extractUserFacingCopy(tree, profile).filter((s) => !s.isNavChrome && !s.isLegal);
  if (segments.length === 0) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No non-navigation user-facing copy extracted",
      },
      evidence: [],
    };
  }

  const configPath = process.env.SLOPCHECK_VALE_CONFIG || join(process.cwd(), "src/engine/vale-styles/.vale.ini");
  if (!existsSync(configPath)) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        error: `Vale config missing at ${configPath}`,
      },
      evidence: [],
    };
  }

  const stageDir = await mkdtemp(join(tmpdir(), "slopcheck-vale-"));
  const txtPath = join(stageDir, "copy.txt");
  try {
    await writeFile(txtPath, segments.map((s) => s.text.replace(/\r?\n/g, " ")).join("\n"), "utf8");
    const res = await runProcess(
      bin,
      ["--config", configPath, "--no-global", "--output=JSON", txtPath],
      {
        timeoutMs: 25000,
        allowedExitCodes: [0, 1],
        env: { ...process.env, HOME: stageDir },
      }
    );

    if (!res.ok) {
      return {
        scannerRun: {
          tool: "vale-copywriting",
          version,
          status: SCANNER_STATUS.FAILED,
          durationMs: res.durationMs,
          findingsCount: 0,
          error: res.errorMessage || res.stderr.slice(0, 200),
        },
        evidence: [],
      };
    }

    let parsed = {};
    try {
      parsed = JSON.parse(res.stdout || "{}");
    } catch {
      parsed = {};
    }

    const alerts = Object.values(parsed).flat();
    const seen = new Set();
    const evidence = [];

    for (const alert of alerts) {
      const idx = (alert.Line || 1) - 1;
      const seg = segments[idx];
      if (!seg) continue;
      const rule = mapValeCheckToRule(String(alert.Check || ""));
      const dedupeKey = `${rule.ruleId}:${seg.path}:${seg.startLine}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      evidence.push(
        makeCopyEvidence({
          toolName: "vale-copywriting",
          toolVersion: version,
          ruleId: rule.ruleId,
          commitSha,
          seg,
          classification: rule.classification,
          severity: rule.severity,
          title: rule.title,
          why: rule.why,
          suggestion: `${rule.suggestion} (Matched "${alert.Match || ""}")`,
          mustPreserve: rule.mustPreserve,
          certainty: rule.certainty,
        })
      );
    }

    return {
      scannerRun: {
        tool: "vale-copywriting",
        version,
        status: SCANNER_STATUS.OK,
        durationMs: res.durationMs,
        findingsCount: evidence.length,
        attribution: "Vale prose linter (MIT) + SlopCheck plain-language rules",
      },
      evidence,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

/**
 * Pure-JS structural & prose copywriting audit (always runs deterministically,
 * deduplicated in triage when Vale already reported the same line/rule).
 */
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

  // 1. Prose rules (covers local runs without Vale binary too; deduped in triage)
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

  // 2. Weak / ambiguous CTAs (outside nav chrome)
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

  // 3. Redundant headings repeated in the immediate opening line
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

  // 4. Repeated identical messaging across separate content blocks (ignoring nav/footer & legal)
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

  // 5. Overly long / difficult sentences (> 40 words) in non-legal instructional copy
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
            title: `Dense ${words.length}-word sentence is hard to scan on screen`,
            why: "Long multi-clause sentences force users to re-read instructions before acting.",
            suggestion: "Split the sentence into two short, active sentences or a 2-3 item list.",
            mustPreserve: "Keep every factual condition, price, or instruction intact.",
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
