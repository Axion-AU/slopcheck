/* Deterministic, reversible unified-diff (.patch) remediation generator.
 *
 * Generates mechanical fixes only when strict preconditions hold, with zero
 * AI inference, zero external network calls, and zero repository write access.
 */

import { normalizeRepoPath } from "./schema.js";

function splitLinesPreserve(text) {
  const normalized = String(text ?? "").replace(/\r\n/g, "\n");
  const hasTrailingNewline = normalized.endsWith("\n");
  const raw = hasTrailingNewline ? normalized.slice(0, -1).split("\n") : normalized.length ? normalized.split("\n") : [];
  return { lines: raw, hasTrailingNewline };
}

/**
 * Generate a standard unified diff with 3 context lines for one file change.
 * Uses minimal prefix/suffix trimming with multi-hunk support when separated.
 */
export function buildUnifiedDiff(filePath, oldText, newText, { isNewFile = false } = {}) {
  const path = normalizeRepoPath(filePath);
  if (oldText === newText) return "";

  const a = isNewFile ? [] : splitLinesPreserve(oldText).lines;
  const b = splitLinesPreserve(newText).lines;

  // Compute LCS-based line ops for bounded files (fallback to single hunk if large)
  const ops = computeLineDiffOps(a, b);
  const hunks = groupOpsIntoHunks(ops, 3);
  if (hunks.length === 0) return "";

  const header = [
    `--- ${isNewFile ? "/dev/null" : `a/${path}`}`,
    `+++ b/${path}`,
  ];
  for (const hunk of hunks) {
    header.push(`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`);
    header.push(...hunk.lines);
  }
  return header.join("\n") + "\n";
}

function computeLineDiffOps(a, b) {
  // Trim common prefix and suffix first so large files stay tiny in DP
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ type: " ", line: a[i], aIdx: i, bIdx: i });

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  if (midA.length * midB.length <= 200_000) {
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: " ", line: midA[i], aIdx: start + i, bIdx: start + j });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: "-", line: midA[i], aIdx: start + i, bIdx: start + j });
        i++;
      } else {
        ops.push({ type: "+", line: midB[j], aIdx: start + i, bIdx: start + j });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: "-", line: midA[i], aIdx: start + i, bIdx: start + j });
      i++;
    }
    while (j < n) {
      ops.push({ type: "+", line: midB[j], aIdx: start + i, bIdx: start + j });
      j++;
    }
  } else {
    for (let i = 0; i < midA.length; i++) ops.push({ type: "-", line: midA[i], aIdx: start + i, bIdx: start });
    for (let j = 0; j < midB.length; j++) ops.push({ type: "+", line: midB[j], aIdx: endA + 1, bIdx: start + j });
  }

  for (let k = endA + 1, kb = endB + 1; k < a.length; k++, kb++) {
    ops.push({ type: " ", line: a[k], aIdx: k, bIdx: kb });
  }
  return ops;
}

function groupOpsIntoHunks(ops, context) {
  const changeIndices = [];
  ops.forEach((op, idx) => {
    if (op.type !== " ") changeIndices.push(idx);
  });
  if (changeIndices.length === 0) return [];

  const ranges = [];
  let curStart = Math.max(0, changeIndices[0] - context);
  let curEnd = Math.min(ops.length - 1, changeIndices[0] + context);
  for (let i = 1; i < changeIndices.length; i++) {
    const nextStart = Math.max(0, changeIndices[i] - context);
    const nextEnd = Math.min(ops.length - 1, changeIndices[i] + context);
    if (nextStart <= curEnd + 1) {
      curEnd = nextEnd;
    } else {
      ranges.push([curStart, curEnd]);
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  ranges.push([curStart, curEnd]);

  return ranges.map(([from, to]) => {
    const slice = ops.slice(from, to + 1);
    let oldCount = 0;
    let newCount = 0;
    const lines = [];
    for (const op of slice) {
      lines.push(`${op.type}${op.line}`);
      if (op.type === " " || op.type === "-") oldCount++;
      if (op.type === " " || op.type === "+") newCount++;
    }
    const firstOld = slice.find((o) => o.type !== "+");
    const firstNew = slice.find((o) => o.type !== "-");
    const oldStart = oldCount === 0 ? 0 : (firstOld ? firstOld.aIdx + 1 : 1);
    const newStart = newCount === 0 ? 0 : (firstNew ? firstNew.bIdx + 1 : 1);
    return { oldStart, oldCount, newStart, newCount, lines };
  });
}

function fixGitignoreEnv(files, paths) {
  const hasDotEnv = paths.some((p) => /(?:^|\/)\.env(?:\.|$)/i.test(p) && !/\.(?:example|sample|template|dist)$/i.test(p));
  const gitignorePath = Object.hasOwn(files, ".gitignore") ? ".gitignore" : null;
  if (!gitignorePath && !hasDotEnv) return null;

  const original = gitignorePath ? String(files[gitignorePath]) : "";
  const lines = original.replace(/\r\n/g, "\n").split("\n");
  const alreadyIgnoresEnv = lines.some((l) => /^\s*(?:\/)?\.env(?:\.\*|\/)?\s*(?:#.*)?$/.test(l));
  if (alreadyIgnoresEnv) return null;

  const addition = "# Environment secrets\n.env\n.env.*\n!.env.example\n!.env.template\n";
  const prefix = original && !original.endsWith("\n") ? `${original}\n` : original;
  const updated = `${prefix}${prefix ? "\n" : ""}${addition}`;
  const isNewFile = !gitignorePath;
  const patch = buildUnifiedDiff(".gitignore", original, updated, { isNewFile });
  if (!patch) return null;

  return {
    id: "rem_gitignore_env",
    ruleId: "committed-env",
    title: "Ignore .env files in .gitignore",
    filePath: ".gitignore",
    whatChanged: isNewFile
      ? "Created .gitignore rules excluding .env and .env.* while keeping .env.example and .env.template."
      : "Appended .env and .env.* ignore patterns to .gitignore while keeping .env.example and .env.template.",
    limitations: "Prevents future commits of .env files; does not scrub secrets already committed in git history.",
    verificationInstructions: "Run `git status` after adding a test .env file to confirm git ignores it, and rotate any previously committed credentials.",
    patch,
    updatedText: updated,
    isNewFile,
  };
}

function fixTargetBlankRel(files) {
  const results = [];
  const markupRe = /\.(?:html?|astro|vue|svelte|jsx|tsx)$/i;

  for (const [rawPath, text] of Object.entries(files)) {
    const path = normalizeRepoPath(rawPath);
    if (!markupRe.test(path) || typeof text !== "string") continue;
    if (!/target\s*=\s*["']_blank["']/i.test(text)) continue;

    let changed = false;
    const updated = text.replace(/<a\b([^<>]*?)>/gi, (full, attrs) => {
      if (!/\btarget\s*=\s*["']_blank["']/i.test(attrs)) return full;
      // Refuse dynamic spread or dynamic rel expressions
      if (/\{\s*\.\.\./.test(attrs) || /\brel\s*=\s*\{/.test(attrs)) return full;

      const relMatch = attrs.match(/\brel\s*=\s*(["'])([^"']*)\1/i);
      if (!relMatch) {
        changed = true;
        const nextAttrs = attrs.replace(/(\btarget\s*=\s*["']_blank["'])/i, '$1 rel="noopener noreferrer"');
        return `<a${nextAttrs}>`;
      }

      const tokens = relMatch[2].split(/\s+/).filter(Boolean);
      const lower = new Set(tokens.map((t) => t.toLowerCase()));
      if (lower.has("noopener") && lower.has("noreferrer")) return full;
      if (!lower.has("noopener")) tokens.push("noopener");
      if (!lower.has("noreferrer")) tokens.push("noreferrer");
      changed = true;
      const nextAttrs = attrs.replace(relMatch[0], `rel=${relMatch[1]}${tokens.join(" ")}${relMatch[1]}`);
      return `<a${nextAttrs}>`;
    });

    if (!changed || updated === text) continue;
    const patch = buildUnifiedDiff(path, text, updated);
    if (!patch) continue;

    results.push({
      id: `rem_target_blank_${results.length + 1}`,
      ruleId: "target-blank-noopener",
      title: `Add rel="noopener noreferrer" to external target="_blank" links in ${path}`,
      filePath: path,
      whatChanged: `Updated static <a target="_blank"> tags in ${path} to include rel="noopener noreferrer".`,
      limitations: "Dynamic JSX spread props ({...props}) or computed rel={...} attributes are skipped safely.",
      verificationInstructions: `Inspect the diff in ${path} and verify external links still open and pass your UI tests.`,
      patch,
      updatedText: updated,
      isNewFile: false,
    });
    if (results.length >= 10) break;
  }

  return results;
}

function fixHtmlLangAndViewport(files) {
  const results = [];
  for (const [rawPath, text] of Object.entries(files)) {
    const path = normalizeRepoPath(rawPath);
    if (!/\.html?$/i.test(path) || typeof text !== "string") continue;
    if (!/<html\b/i.test(text) || !/<head\b/i.test(text)) continue;

    // Refuse server/client template syntax inside the <head> shell
    const headOpenIdx = text.search(/<head\b/i);
    const headCloseIdx = text.search(/<\/head>/i);
    if (headCloseIdx === -1 || headCloseIdx < headOpenIdx) continue;
    const docHeadPrefix = text.slice(0, headCloseIdx);
    if (/\{\{|\{\%|\$\{/.test(docHeadPrefix)) continue;

    let updated = text;
    const changes = [];

    const htmlMatch = updated.match(/<html\b([^>]*)>/i);
    if (htmlMatch && !/\blang\s*=/i.test(htmlMatch[1])) {
      updated = updated.replace(htmlMatch[0], `<html${htmlMatch[1]} lang="en">`);
      changes.push('added lang="en" to <html>');
    }

    if (!/<meta\b[^>]*\bname\s*=\s*["']viewport["'][^>]*>/i.test(updated)) {
      updated = updated.replace(
        /(<head\b[^>]*>)/i,
        '$1\n<meta name="viewport" content="width=device-width, initial-scale=1">'
      );
      changes.push("added responsive viewport meta tag");
    }

    if (changes.length === 0 || updated === text) continue;
    const patch = buildUnifiedDiff(path, text, updated);
    if (!patch) continue;

    results.push({
      id: `rem_html_meta_${results.length + 1}`,
      ruleId: "html-lang-viewport",
      title: `Add missing HTML document metadata (${changes.join(", ")}) in ${path}`,
      filePath: path,
      whatChanged: `${changes.join(" and ")} in ${path}.`,
      limitations: "Assumes English (lang=\"en\") when language was omitted; adjust if your primary UI language differs.",
      verificationInstructions: `Verify ${path} renders cleanly at mobile widths (390px) and passes HTML validation.`,
      patch,
      updatedText: updated,
      isNewFile: false,
    });
    if (results.length >= 6) break;
  }
  return results;
}

function fixStaticSecurityHeaders(files) {
  const candidates = ["public/_headers", "_headers"];
  for (const path of candidates) {
    if (!Object.hasOwn(files, path)) continue;
    const text = String(files[path]);
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const globalIdx = lines.findIndex((l) => l.trim() === "/*");
    if (globalIdx === -1) continue;

    // Collect existing headers inside the /* block
    let blockEnd = globalIdx + 1;
    while (blockEnd < lines.length && (lines[blockEnd].startsWith(" ") || lines[blockEnd].startsWith("\t") || lines[blockEnd].trim() === "")) {
      if (lines[blockEnd].trim() === "") break;
      blockEnd++;
    }
    const blockText = lines.slice(globalIdx + 1, blockEnd).join("\n");
    const added = [];
    if (!/^\s*X-Content-Type-Options\s*:/im.test(blockText)) {
      added.push("  X-Content-Type-Options: nosniff");
    }
    if (!/^\s*Referrer-Policy\s*:/im.test(blockText)) {
      added.push("  Referrer-Policy: strict-origin-when-cross-origin");
    }
    if (added.length === 0) continue;

    const nextLines = [...lines.slice(0, blockEnd), ...added, ...lines.slice(blockEnd)];
    const updated = nextLines.join("\n");
    const patch = buildUnifiedDiff(path, text, updated);
    if (!patch) continue;

    return {
      id: "rem_static_headers",
      ruleId: "static-headers-security",
      title: `Add baseline security headers to ${path}`,
      filePath: path,
      whatChanged: `Added ${added.map((l) => l.trim()).join(" and ")} under /* in ${path}.`,
      limitations: "Does not modify Content-Security-Policy or route-specific overrides.",
      verificationInstructions: `Deploy or preview static assets and confirm response headers include X-Content-Type-Options and Referrer-Policy.`,
      patch,
      updatedText: updated,
      isNewFile: false,
    };
  }
  return null;
}

/**
 * Generate deterministic, non-destructive unified diffs for eligible mechanical defects.
 */
export function generateDeterministicRemediations({ files = {}, paths = [] } = {}) {
  const normFiles = {};
  for (const [k, v] of Object.entries(files || {})) {
    if (typeof v === "string") normFiles[normalizeRepoPath(k)] = v;
  }
  const normPaths = Array.isArray(paths) && paths.length > 0
    ? paths.map(normalizeRepoPath)
    : Object.keys(normFiles);

  const remediations = [];
  const gitignoreFix = fixGitignoreEnv(normFiles, normPaths);
  if (gitignoreFix) remediations.push(gitignoreFix);

  remediations.push(...fixTargetBlankRel(normFiles));
  remediations.push(...fixHtmlLangAndViewport(normFiles));

  const headersFix = fixStaticSecurityHeaders(normFiles);
  if (headersFix) remediations.push(headersFix);

  return remediations;
}

export function formatUnifiedPatchBundle(remediations = []) {
  return remediations.map((r) => r.patch).filter(Boolean).join("\n");
}

/**
 * Apply a single unified diff string in memory to a file map, failing closed on
 * context mismatch (stale snapshot / conflict) so unrelated code is never corrupted.
 */
export function applyUnifiedPatch(files, patchText) {
  const next = { ...files };
  const raw = String(patchText || "").replace(/\r\n/g, "\n");
  const fileSections = raw.split(/^(?=--- )/m).filter((s) => s.trim());

  for (const section of fileSections) {
    const lines = section.split("\n");
    const oldHeader = lines[0] || "";
    const newHeader = lines[1] || "";
    if (!oldHeader.startsWith("--- ") || !newHeader.startsWith("+++ ")) {
      return { ok: false, error: "Malformed unified diff header." };
    }
    const isNewFile = oldHeader.trim() === "--- /dev/null";
    const targetPath = normalizeRepoPath(newHeader.slice(4).replace(/^b\//, "").trim());
    if (!targetPath || targetPath.includes("..")) {
      return { ok: false, error: `Unsafe patch target path: ${targetPath}` };
    }

    const existing = isNewFile ? "" : next[targetPath];
    if (!isNewFile && typeof existing !== "string") {
      return { ok: false, error: `Target file missing in snapshot: ${targetPath}` };
    }

    const origSplit = isNewFile ? { lines: [], hasTrailingNewline: true } : splitLinesPreserve(existing);
    const srcLines = origSplit.lines;
    const outLines = [];
    let srcCursor = 0;

    let i = 2;
    while (i < lines.length) {
      const line = lines[i];
      if (line === "") {
        i++;
        continue;
      }
      const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!hunkMatch) {
        return { ok: false, error: `Unexpected line in diff for ${targetPath}: ${line}` };
      }
      const oldStart = Number.parseInt(hunkMatch[1], 10);
      const targetIdx = isNewFile ? 0 : Math.max(0, oldStart - 1);
      if (targetIdx < srcCursor || targetIdx > srcLines.length) {
        return { ok: false, error: `Hunk offset out of range for ${targetPath}.` };
      }
      while (srcCursor < targetIdx) {
        outLines.push(srcLines[srcCursor++]);
      }
      i++;
      while (i < lines.length && !lines[i].startsWith("@@ ") && !lines[i].startsWith("--- ")) {
        const hLine = lines[i];
        if (hLine === "") {
          i++;
          break;
        }
        const prefix = hLine[0];
        const body = hLine.slice(1);
        if (prefix === " ") {
          if (srcLines[srcCursor] !== body) {
            return { ok: false, error: `Context mismatch in ${targetPath} at line ${srcCursor + 1}.` };
          }
          outLines.push(srcLines[srcCursor++]);
        } else if (prefix === "-") {
          if (srcLines[srcCursor] !== body) {
            return { ok: false, error: `Deletion mismatch in ${targetPath} at line ${srcCursor + 1}.` };
          }
          srcCursor++;
        } else if (prefix === "+") {
          outLines.push(body);
        } else if (hLine.startsWith("\\ No newline")) {
          /* ignore */
        } else {
          return { ok: false, error: `Invalid diff op "${prefix}" in ${targetPath}.` };
        }
        i++;
      }
    }
    while (srcCursor < srcLines.length) {
      outLines.push(srcLines[srcCursor++]);
    }

    next[targetPath] = outLines.join("\n") + (origSplit.hasTrailingNewline || isNewFile ? "\n" : "");
  }

  return { ok: true, files: next };
}
