/* Trust classification for values interpolated into shell command strings.
 *
 * A shell interpolation is only a confirmed command injection when an
 * untrusted value can reach it. Values that are visibly closed over string
 * literals, cryptographic digests, validated numbers or process constants
 * cannot carry shell metacharacters, so they are reported as inferred risk
 * instead of a confirmed high-severity defect.
 */

export const SHELL_INTERPOLATION_REASONS = {
  LITERAL: "literal",
  CONSTANT: "constant",
  HASH_DERIVED: "hash-derived",
  NUMERIC_VALIDATED: "numeric-validated",
};

const CRYPTO_HASH_RE = /\b(?:createHash|createHmac)\s*\(/;
const ENCODED_DIGEST_RE = /\.digest\s*\(\s*['"](?:hex|base64|base64url|latin1)['"]\s*\)/;
const NAMED_HASH_RE = /\b(?:md5|sha1|sha224|sha256|sha384|sha512)\s*\(/;
const RANDOM_UUID_RE = /\brandomUUID\s*\(/;

const LITERAL_RE = /^(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\$]|\\.)*`|-?\d+(?:\.\d+)?|true|false|null)$/;
const SAFE_CONSTANT_FN_RE = /^(tmpdir|homedir|cwd|platform|arch)\s*\(\s*\)$/;
const SAFE_CONSTANT_MEMBER_RE = /^process\.(?:cwd|platform|arch|version|pid)$/;
const UNTRUSTED_HINT_RE = /\b(?:req|request|process\.argv|process\.env|import\.meta\.env|input|body|query|params|headers|cookies)\b/i;
const SAFE_WRAPPER_RE = /^(.*)\.(?:slice|substring|substr|trim|toString|toLowerCase|toUpperCase|padStart|padEnd)\s*\([^)]*\)$/;
const CONTROL_KEYWORDS = new Set([
  "if", "for", "while", "switch", "catch", "else", "do", "try", "finally", "with", "function", "return", "typeof", "new", "await", "yield", "super", "this", "constructor",
]);

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractTemplateExpressions(templateInner) {
  const out = [];
  let i = 0;
  while (i < templateInner.length) {
    const start = templateInner.indexOf("${", i);
    if (start < 0) break;
    let depth = 1;
    let j = start + 2;
    let quote = null;
    let lineComment = false;
    let blockComment = false;
    for (; j < templateInner.length && depth > 0; j++) {
      const ch = templateInner[j];
      const next = templateInner[j + 1];
      if (lineComment) {
        if (ch === "\n") lineComment = false;
        continue;
      }
      if (blockComment) {
        if (ch === "*" && next === "/") {
          blockComment = false;
          j++;
        }
        continue;
      }
      if (quote) {
        if (ch === "\\") j++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "/" && next === "/") {
        lineComment = true;
        j++;
        continue;
      }
      if (ch === "/" && next === "*") {
        blockComment = true;
        j++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depth !== 0) break;
    out.push(templateInner.slice(start + 2, j - 1).trim());
    i = j;
  }
  return out;
}

function splitTopLevel(input, separator) {
  const parts = [];
  let current = "";
  let quote = null;
  let depth = 0;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];
    if (lineComment) {
      current += ch;
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === "\\") {
        i++;
        if (i < input.length) current += input[i];
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      current += ch;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === separator && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function identifierTokens(text) {
  return text.match(/[A-Za-z_$][\w$]*/g) || [];
}

function parseParamNames(paramText) {
  const names = [];
  for (const rawPart of splitTopLevel(paramText, ",")) {
    let part = rawPart.trim();
    if (!part) continue;
    // Cut a top-level type annotation or default value.
    let cut = part.length;
    let quote = null;
    let depth = 0;
    for (let i = 0; i < part.length; i++) {
      const ch = part[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (depth === 0 && (ch === ":" || ch === "=")) {
        cut = i;
        break;
      }
    }
    part = part.slice(0, cut);
    for (const name of identifierTokens(part)) {
      if (!CONTROL_KEYWORDS.has(name)) names.push(name);
    }
  }
  return names;
}

function addParamsFromSignatures(source, params) {
  const add = (paramText) => {
    for (const name of parseParamNames(paramText)) params.add(name);
  };
  for (const match of source.matchAll(/\bfunction\s*[A-Za-z_$]?[\w$]*\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g)) add(match[1]);
  for (const match of source.matchAll(/<[^>]*>\s*\(([^()]*)\)\s*(?::[^=;{]+)?=>/g)) add(match[1]);
  for (const match of source.matchAll(/\(([^()]*)\)\s*(?::[^=;{]+)?=>/g)) add(match[1]);
  for (const match of source.matchAll(/(?:^|[\n;{}])\s*([A-Za-z_$][\w$]*)\s*=>/g)) {
    if (!CONTROL_KEYWORDS.has(match[1])) params.add(match[1]);
  }
  for (const match of source.matchAll(/^\s*(?:(?:public|private|protected|static|async|get|set|override)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::[^{;]+)?\{/gm)) {
    if (!CONTROL_KEYWORDS.has(match[1])) add(match[2]);
  }
}

function readInitializer(source, startIndex) {
  let quote = null;
  let depth = 0;
  let i = startIndex;
  for (; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (depth < 0) break;
    if (depth === 0 && ch === ";") break;
    if (depth === 0 && ch === "\n") {
      let next = i + 1;
      while (next < source.length && /\s/.test(source[next])) next++;
      if (!/[+\-*/%?.|&:]/.test(source[next] || "")) break;
    }
  }
  return source.slice(startIndex, i).trim();
}

/**
 * Collect depth-0 declarations and all declared parameter names in `source`.
 * Depth-0 prevents a nested helper's local constant from shadowing an outer
 * binding in the trust decision.
 */
export function collectDeclarations(source) {
  const decls = new Map();
  const params = new Set();
  const mutable = new Set();
  const ambiguous = new Set();
  if (typeof source !== "string" || source.length === 0) {
    return { decls, params, mutable, ambiguous };
  }
  addParamsFromSignatures(source, params);

  const baseDepth = outerBaseDepth(source);
  const declRe = /\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=/g;
  let match;
  const seen = new Set();
  while ((match = declRe.exec(source))) {
    const depth = braceDepthAt(source, match.index);
    const kind = match[1];
    const name = match[2];
    if (kind !== "const") {
      mutable.add(name);
      continue;
    }
    if (depth !== baseDepth) {
      ambiguous.add(name);
      continue;
    }
    const initStart = match.index + match[0].length;
    const init = readInitializer(source, initStart);
    if (seen.has(name)) {
      ambiguous.add(name);
    } else {
      seen.add(name);
      decls.set(name, init);
    }
  }
  // Destructuring declarations (any depth) are never trusted as constants.
  const destructureRe = /\b(?:const|let|var)\s*[{[]([^}=]*)[}\]]\s*(?::[^=;\n]+)?=/g;
  while ((match = destructureRe.exec(source))) {
    for (const name of identifierTokens(match[1])) {
      if (!CONTROL_KEYWORDS.has(name)) ambiguous.add(name);
    }
  }
  return { decls, params, mutable, ambiguous };
}

function outerBaseDepth(source) {
  const trimmed = String(source || "").trimStart();
  if (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b/.test(trimmed)) return 1;
  if (/^(?:export\s+)?(?:abstract\s+)?class\b/.test(trimmed)) return 0;
  if (/^(?:(?:public|private|protected|static|async|get|set|override|constructor)\s+)*[A-Za-z_$][\w$]*\s*\([^)]*\)\s*(?::[^{;]+)?\{/.test(trimmed)) {
    return 1;
  }
  if (/^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=;{]+)?=>\s*\{/.test(trimmed)) return 1;
  if (/^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=;{]+)?=>\s*\{/.test(trimmed)) {
    return 1;
  }
  return 0;
}

function braceDepthAt(source, index) {
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < index && i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
  }
  return depth;
}

function hasLocalDefinition(sourceText, name) {
  if (!sourceText) return false;
  const escaped = escapeRe(name);
  return new RegExp(`\\bfunction\\s+${escaped}\\b|\\b(?:const|let|var)\\s+${escaped}\\s*=`).test(sourceText);
}

function splitTopLevelOr(input) {
  const parts = [];
  let current = "";
  let quote = null;
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];
    if (quote) {
      current += ch;
      if (ch === "\\") {
        i++;
        if (i < input.length) current += input[i];
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (depth === 0 && ch === "|" && next === "|") {
      parts.push(current);
      current = "";
      i++;
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

/**
 * True only when an early-exit guard proves the identifier is a number at the
 * command site. Bare \`isNaN(x)\` does not constrain shell metacharacters.
 * The guard must appear before the command, at the same function body depth,
 * and be a top-level disjunct so an \`&&\` guard cannot weaken it.
 */
export function hasNumericGuard(name, scopeText, useOffset = null) {
  if (!name || !scopeText) return false;
  const n = escapeRe(name);
  const numericConditionRe = new RegExp(
    `^(?:!\\s*Number\\.(?:isInteger|isFinite)\\s*\\(\\s*${n}\\s*\\)|` +
      `Number\\.(?:isInteger|isFinite)\\s*\\(\\s*${n}\\s*\\)\\s*===?\\s*false|` +
      `typeof\\s+${n}\\s*!==?\\s*['"]number['"])$`
  );
  const limit = useOffset === null || useOffset === undefined ? scopeText.length : Math.min(useOffset, scopeText.length);
  const prefix = scopeText.slice(0, limit);
  const baseDepth = outerBaseDepth(scopeText);
  const ifRe = /\bif\s*\(/g;
  let match;
  while ((match = ifRe.exec(prefix))) {
    if (braceDepthAt(scopeText, match.index) !== baseDepth) continue;
    const start = match.index + match[0].length;
    let depth = 1;
    let quote = null;
    let i = start;
    for (; i < prefix.length && depth > 0; i++) {
      const ch = prefix[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
    }
    if (depth !== 0) continue;
    const condition = prefix.slice(start, i - 1);
    if (!splitTopLevelOr(condition).some((part) => numericConditionRe.test(part.trim()))) continue;
    let j = i;
    while (j < prefix.length && /\s/.test(prefix[j])) j++;
    const after = prefix.slice(j, j + 40);
    if (/^(?:\{\s*)?(?:return|throw)\b/.test(after)) return true;
  }
  return false;
}

function isHashDerivedExpression(expr, sourceText) {
  if (UNTRUSTED_HINT_RE.test(expr)) return false;
  if (/\.digest\s*\(\s*\)/.test(expr)) return false;
  if (CRYPTO_HASH_RE.test(expr) && ENCODED_DIGEST_RE.test(expr)) return true;
  for (const match of expr.matchAll(/\b(md5|sha1|sha224|sha256|sha384|sha512)\s*\(/g)) {
    if (hasLocalDefinition(sourceText, match[1])) return false;
  }
  if (NAMED_HASH_RE.test(expr)) return true;
  if (RANDOM_UUID_RE.test(expr)) return !hasLocalDefinition(sourceText, "randomUUID");
  return false;
}

function isSafeConstantExpression(expr, sourceText) {
  const call = SAFE_CONSTANT_FN_RE.exec(expr);
  if (call) return !hasLocalDefinition(sourceText, call[1]);
  if (SAFE_CONSTANT_MEMBER_RE.test(expr)) return !hasLocalDefinition(sourceText, "process");
  return false;
}

function isNumericExpression(expr, sourceText) {
  if (UNTRUSTED_HINT_RE.test(expr)) return false;
  const call = /^(parseInt|parseFloat|Number)\s*\(/.exec(expr);
  if (call) return !hasLocalDefinition(sourceText, call[1]);
  return /^Date\.now\s*\(|^Math\./.test(expr);
}

function sliceBraced(source, openIndex) {
  if (openIndex < 0 || source[openIndex] !== "{") return null;
  const close = matchingBraceIndex(source, openIndex);
  return close < 0 ? null : source.slice(openIndex + 1, close);
}

function matchingBraceIndex(source, openIndex) {
  if (openIndex < 0 || source[openIndex] !== "{") return -1;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Return the source of the innermost function-like block containing `index`,
 * including its signature so parameters can be read. Falls back to the whole
 * source when no enclosing function is found.
 */
export function findEnclosingFunctionRange(source, index) {
  const stack = [];
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < index && i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") stack.push(i);
    else if (ch === "}") stack.pop();
  }
  for (let s = stack.length - 1; s >= 0; s--) {
    const open = stack[s];
    const close = matchingBraceIndex(source, open);
    if (close < index) continue;
    const before = source.slice(0, open);
    const lastBoundary = Math.max(before.lastIndexOf("{"), before.lastIndexOf("}"), before.lastIndexOf(";"));
    const sig = before
      .slice(lastBoundary + 1)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .trim();
    const isControl = /^(?:if|for|while|switch|catch|with)\b/.test(sig);
    const isFunctionLike =
      !isControl &&
      (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b[^{};]*\([^)]*\)\s*(?::[^{};]+)?$/.test(sig) ||
        /^(?:(?:public|private|protected|static|async|get|set|override)\s+)*[A-Za-z_$][\w$]*\s*\([^)]*\)\s*(?::[^{};]+)?$/.test(sig) ||
        /^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=>$/.test(sig) ||
        /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=>$/.test(sig));
    if (isFunctionLike) {
      const lineStart = source.lastIndexOf("\n", open);
      const start = lineStart >= 0 ? lineStart + 1 : 0;
      return { start, end: close + 1 };
    }
  }
  return null;
}

export function findEnclosingFunctionText(source, index) {
  const range = findEnclosingFunctionRange(source, index);
  return range ? source.slice(range.start, range.end) : source;
}

export function findFunctionBody(source, name) {
  if (!source || !name) return null;
  const escaped = escapeRe(name);
  const declaration = new RegExp(`(?:async\\s+)?function\\s+${escaped}\\s*\\([^)]*\\)`).exec(source);
  if (declaration) {
    const brace = findBodyBrace(source, declaration.index + declaration[0].length);
    if (brace >= 0) return sliceBraced(source, brace);
  }
  const assigned = new RegExp(
    `(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*(?::[^{=;]+)?=>\\s*\\{`
  ).exec(source);
  if (assigned) return sliceBraced(source, assigned.index + assigned[0].length - 1);
  return null;
}

function findBodyBrace(source, afterParamsIndex) {
  let i = afterParamsIndex;
  while (i < source.length && /\s/.test(source[i])) i++;
  if (source[i] === ":") {
    i++;
    while (i < source.length && /\s/.test(source[i])) i++;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "{") {
        const close = matchingBraceIndex(source, i);
        if (close < 0) return -1;
        let next = close + 1;
        while (next < source.length && /\s/.test(source[next])) next++;
        if (source[next] === "{") return next;
        return i;
      }
      if (ch === "<") {
        let depth = 1;
        i++;
        while (i < source.length && depth > 0) {
          if (source[i] === "<") depth++;
          else if (source[i] === ">") depth--;
          i++;
        }
        continue;
      }
      if (ch === ";") return -1;
      i++;
    }
    return -1;
  }
  return source[i] === "{" ? i : -1;
}

function extractPropertyFromObject(objText, propName) {
  if (!objText) return [];
  const matches = [];
  const re = new RegExp(`(?:^|[,{\\s])${escapeRe(propName)}\\s*:`, "g");
  let match;
  while ((match = re.exec(objText))) {
    const start = match.index + match[0].length;
    let quote = null;
    let depth = 0;
    let end = objText.length;
    for (let i = start; i < objText.length; i++) {
      const ch = objText[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (ch === "," && depth === 0) {
        end = i;
        break;
      }
    }
    matches.push(objText.slice(start, end).trim());
  }
  return matches;
}

function findReturnedObjectProperties(body, propName) {
  if (!body) return [];
  const values = [];
  const returnRe = /return\s*\{/g;
  let match;
  while ((match = returnRe.exec(body))) {
    const obj = sliceBraced(body, match.index + match[0].length - 1);
    if (!obj) continue;
    values.push(...extractPropertyFromObject(obj, propName));
  }
  return values;
}

function findObjectLiteralProperties(initializer, propName) {
  const trimmed = (initializer || "").trim();
  if (!trimmed.startsWith("{")) return [];
  const obj = sliceBraced(trimmed, 0);
  if (obj === null) return [];
  return extractPropertyFromObject(obj, propName);
}

function joinReasons(results) {
  const out = new Set();
  for (const r of results) {
    const values = r.reason ? [r.reason] : r.reasons || [];
    for (const value of values) {
      for (const part of String(value).split(",")) {
        const trimmed = part.trim();
        if (trimmed) out.add(trimmed);
      }
    }
  }
  return [...out];
}

function detailOf(result) {
  return result.detail ?? (result.expressions || []).join(", ");
}

function reasonOf(result) {
  const reason = result.reason ?? (result.reasons || []).join(", ");
  return reason || "unknown";
}

function combine(results) {
  if (results.length === 0) return { safe: false, reasons: ["unknown"], expressions: [], unsafeExpression: "", unsafeReason: "unknown" };
  const unsafe = results.find((r) => !r.safe);
  if (unsafe) {
    return {
      safe: false,
      reasons: joinReasons(results),
      expressions: results.map(detailOf),
      unsafeExpression: detailOf(unsafe),
      unsafeReason: reasonOf(unsafe),
    };
  }
  return {
    safe: true,
    reasons: joinReasons(results),
    expressions: results.map(detailOf),
    unsafeExpression: null,
    unsafeReason: null,
  };
}

function classifyAll(expressions, sourceText, scopeText, seen, options) {
  const results = [];
  for (const expression of expressions) {
    results.push(classifyShellExpressionText(expression, sourceText, scopeText, new Set(seen), options));
  }
  return combine(results);
}

export function classifyShellExpressionText(exprText, sourceText, scopeText = sourceText, seen = new Set(), options = {}) {
  const expr = String(exprText || "").trim();
  if (!expr) return { safe: false, reason: "unknown", detail: "" };
  if (seen.has(expr)) return { safe: false, reason: "unknown", detail: expr };
  seen.add(expr);

  if (LITERAL_RE.test(expr)) return { safe: true, reason: SHELL_INTERPOLATION_REASONS.LITERAL, detail: expr };
  if (isHashDerivedExpression(expr, sourceText)) return { safe: true, reason: SHELL_INTERPOLATION_REASONS.HASH_DERIVED, detail: expr };
  if (isSafeConstantExpression(expr, sourceText)) return { safe: true, reason: SHELL_INTERPOLATION_REASONS.CONSTANT, detail: expr };
  if (isNumericExpression(expr, sourceText)) {
    return { safe: true, reason: SHELL_INTERPOLATION_REASONS.NUMERIC_VALIDATED, detail: expr };
  }

  if (expr.startsWith("`") && expr.endsWith("`") && expr.length >= 2) {
    return classifyAll(extractTemplateExpressions(expr.slice(1, -1)), sourceText, scopeText, seen, options);
  }

  const parts = splitTopLevel(expr, "+");
  if (parts.length > 1) {
    return classifyAll(parts, sourceText, scopeText, seen, options);
  }

  const wrapper = SAFE_WRAPPER_RE.exec(expr);
  if (wrapper) return classifyShellExpressionText(wrapper[1], sourceText, scopeText, new Set(seen), options);

  const scope = collectDeclarations(scopeText);
  const file = scopeText === sourceText ? scope : collectDeclarations(sourceText);

  const identifier = /^[A-Za-z_$][\w$]*$/.exec(expr);
  if (identifier) {
    if (hasNumericGuard(expr, scopeText, options.useOffset ?? null)) {
      return { safe: true, reason: SHELL_INTERPOLATION_REASONS.NUMERIC_VALIDATED, detail: expr };
    }
    if (scope.params.has(expr)) {
      return { safe: false, reason: "parameter", detail: expr };
    }
    if (scope.mutable.has(expr) || scope.ambiguous.has(expr)) {
      return { safe: false, reason: "mutable-binding", detail: expr };
    }
    if (scope.decls.has(expr)) {
      return classifyShellExpressionText(scope.decls.get(expr), sourceText, scopeText, new Set(seen), options);
    }
    if (scopeText !== sourceText) {
      if (file.params.has(expr)) {
        return { safe: false, reason: "parameter", detail: expr };
      }
      if (file.mutable.has(expr) || file.ambiguous.has(expr)) {
        return { safe: false, reason: "mutable-binding", detail: expr };
      }
      if (file.decls.has(expr)) {
        return classifyShellExpressionText(file.decls.get(expr), sourceText, sourceText, new Set(seen), {});
      }
    }
    return { safe: false, reason: "unknown", detail: expr };
  }

  const property = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(expr);
  if (property) {
    const [, objectName, propName] = property;
    if (objectName === "process" && /^(?:argv|env)$/.test(propName)) {
      return { safe: false, reason: "untrusted", detail: expr };
    }
    if (scope.mutable.has(objectName) || scope.ambiguous.has(objectName)) {
      return { safe: false, reason: "mutable-binding", detail: expr };
    }
    const mutationRe = new RegExp(`(?:^|[^\\w$.])${escapeRe(objectName)}\\.${escapeRe(propName)}\\s*=(?!=)`);
    if (mutationRe.test(scopeText)) {
      return { safe: false, reason: "mutated-property", detail: expr };
    }
    const initializer = scope.decls.get(objectName) ?? file.decls.get(objectName);
    if (initializer) {
      const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(initializer);
      if (call) {
        const body = findFunctionBody(sourceText, call[1]);
        const returned = findReturnedObjectProperties(body, propName);
        if (returned.length > 0) {
          const results = returned.map((value) => classifyShellExpressionText(value, sourceText, body, new Set(seen), {}));
          return combine(results);
        }
      }
      const literalProps = findObjectLiteralProperties(initializer, propName);
      if (literalProps.length > 0) {
        const results = literalProps.map((value) => classifyShellExpressionText(value, sourceText, scopeText, new Set(seen), {}));
        return combine(results);
      }
      if (LITERAL_RE.test(initializer)) {
        return { safe: true, reason: SHELL_INTERPOLATION_REASONS.LITERAL, detail: expr };
      }
    }
    return { safe: false, reason: "unknown", detail: expr };
  }

  if (UNTRUSTED_HINT_RE.test(expr)) return { safe: false, reason: "untrusted", detail: expr };
  return { safe: false, reason: "unknown", detail: expr };
}

/**
 * Classify a command expression: a backtick template, a string concatenation or
 * a single expression. Returns safe=true only when every interpolated part is
 * provably closed over literals, digests, validated numbers or constants.
 */
export function classifyShellCommandText(commandText, sourceText, scopeText = sourceText, options = {}) {
  const text = String(commandText || "").trim();
  if (!text) return { safe: false, reasons: [], expressions: [], unsafeExpression: "", unsafeReason: "empty" };
  if (text.startsWith("`") && text.endsWith("`") && text.length >= 2) {
    const expressions = extractTemplateExpressions(text.slice(1, -1));
    return classifyAll(expressions, sourceText, scopeText, new Set(), options);
  }
  const parts = text.includes("+") ? splitTopLevel(text, "+") : [text];
  const dynamicParts = parts.filter((part) => !LITERAL_RE.test(part.trim()));
  if (dynamicParts.length === 0) {
    return { safe: false, reasons: [], expressions: [], unsafeExpression: "", unsafeReason: "no-interpolation" };
  }
  return classifyAll(dynamicParts, sourceText, scopeText, new Set(), options);
}

export function shellInterpolationFindingReason(reasons) {
  const labels = [...new Set(reasons || [])].filter(Boolean);
  return labels.length > 0 ? labels.join(", ") : "program-derived";
}

export function extractFirstArgument(source, callStartIndex) {
  const open = source.indexOf("(", callStartIndex);
  if (open < 0) return "";
  let quote = null;
  let depth = 0;
  for (let i = open + 1; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (ch === ")" && depth === 0) return source.slice(open + 1, i).trim();
      depth--;
    } else if (ch === "," && depth === 0) {
      return source.slice(open + 1, i).trim();
    }
  }
  return "";
}
