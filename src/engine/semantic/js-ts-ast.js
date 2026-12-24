/* Semantic AST analysis engine for JavaScript & TypeScript (Node / container runtime).
 *
 * Parses production and framework-entrypoint modules strictly in memory using
 * the official TypeScript Compiler API (`ts.createSourceFile`, zero code execution).
 * Provides intra-procedural and intra-module analysis of:
 *   - Subprocess command construction vs static argv execution (CWE-78)
 *   - Environment fallback credential literals (CWE-798)
 *   - Manifest/external path resolution reaching filesystem sinks without containment guards (CWE-22)
 *   - Async boundary blocking subprocesses (`execSync` / `spawnSync` inside async functions)
 *   - CLI exit status discarding (`.then(() => process.exit(0))`) verified against local callee returns
 *   - Statement-ordered persistence-before-remote-sync in async blocks (identifier-agnostic)
 *   - Dynamic registry `.set()` inside loops without duplicate checks (identifier-agnostic)
 *   - Shared fixed temp-dir mutation across async workflows & non-transactional directory replacement
 *   - Event listener attachment in reloadable handlers without cleanup
 *
 * Where intra-module AST analysis cannot rule out an external guard or promise rejection,
 * findings are classified honestly as INFERRED_RISK rather than CONFIRMED_DEFECT.
 */

import ts from "typescript";
import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";
import { classifyShellCommandText, shellInterpolationFindingReason } from "../scanners/shell-interpolation.js";

const JS_TS_EXT_RE = /\.(?:[cm]?[jt]sx?|mjs|cjs)$/i;
const SECRET_ENV_NAME_RE = /(?:API_KEY|SECRET|TOKEN|PASSWORD|SIGNING_KEY|PRIVATE_KEY)/i;
const PLACEHOLDER_LITERAL_RE = /^(?:test|mock|example|placeholder|dummy|changeme)/i;
const PROVIDER_SECRET_RE = /(?:sk_(?:live|test)_[A-Za-z0-9]{12,}|whsec_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})/;
const SQL_KEYWORD_RE = /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|WITH)\b/i;
const SQL_METHOD_NAMES = new Set(["query", "execute", "all", "get", "run", "raw"]);
const REQUEST_INPUT_RE = /\b(?:req|request)\.(?:query|body|params|headers|cookies)\b|\bsearchParams\.get\s*\(/;
const FS_SINK_NAMES = new Set([
  "cp", "cpSync", "copyFile", "copyFileSync",
  "readFile", "readFileSync", "writeFile", "writeFileSync",
  "rm", "rmSync", "rmdir", "rmdirSync", "unlink", "unlinkSync",
  "mkdir", "mkdirSync", "createReadStream", "createWriteStream",
  "readdir", "readdirSync", "sendFile",
]);
const WRITE_SINK_NAMES = new Set([
  "writeFile", "writeFileSync", "appendFile", "appendFileSync",
]);
const REMOVE_SINK_NAMES = new Set(["rm", "rmSync", "rimraf", "unlink", "unlinkSync"]);
const REPLACE_SINK_NAMES = new Set(["cp", "cpSync", "copyFile", "copyFileSync", "mkdirSync", "mkdir", "writeFile", "writeFileSync"]);

function isProductionRole(role) {
  return role === "production" || role === "framework-entrypoint";
}

function scriptKindFor(path) {
  if (/\.tsx$/i.test(path)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(path)) return ts.ScriptKind.JSX;
  if (/\.(?:ts|mts|cts)$/i.test(path)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function getCalleeName(expr) {
  if (!expr) return null;
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

function getLine(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function unwrapParens(node) {
  let cur = node;
  while (cur && ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
}

function isStringLiteralLike(node) {
  const n = unwrapParens(node);
  return Boolean(n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)));
}

function hasDynamicConcatOrTemplate(expr) {
  const n = unwrapParens(expr);
  if (!n) return false;
  if (ts.isTemplateExpression(n) && n.templateSpans.length > 0) return true;
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return !isStringLiteralLike(n.left) || !isStringLiteralLike(n.right);
  }
  return false;
}

function foldStringLiteralConcat(expr) {
  const n = unwrapParens(expr);
  if (!n) return null;
  if (isStringLiteralLike(n)) return n.text;
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = foldStringLiteralConcat(n.left);
    const right = foldStringLiteralConcat(n.right);
    if (left !== null && right !== null) return left + right;
  }
  return null;
}

function isDynamicSqlExpression(expr, sf) {
  const n = unwrapParens(expr);
  if (!n) return false;
  if (ts.isTemplateExpression(n) && n.templateSpans.length > 0) {
    return SQL_KEYWORD_RE.test(n.getText(sf));
  }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    if (foldStringLiteralConcat(n) !== null) return false;
    return SQL_KEYWORD_RE.test(n.getText(sf));
  }
  return false;
}

function getEnclosingFunctionNode(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur)
    ) {
      return cur;
    }
    cur = cur.parent;
  }
  return null;
}

function isRequestDerivedNode(expr, sf, reqVars) {
  const n = unwrapParens(expr);
  if (!n) return false;
  const txt = n.getText(sf);
  if (REQUEST_INPUT_RE.test(txt)) return true;
  if (ts.isIdentifier(n) && reqVars.has(n.text)) return true;
  if (ts.isBinaryExpression(n)) {
    return isRequestDerivedNode(n.left, sf, reqVars) || isRequestDerivedNode(n.right, sf, reqVars);
  }
  return false;
}

function shellCommandSpec({ path, ln, calKind, snippet, verdict, spawnShell = false }) {
  if (verdict.safe) {
    return {
      ruleId: "shell-command-injection",
      dimension: DIMENSIONS.SECRETS_SECURITY,
      path,
      startLine: ln,
      classification: CLASSIFICATIONS.INFERRED_RISK,
      severity: "low",
      confidence: "medium",
      title: spawnShell
        ? "Subprocess `shell: true` interpolation uses program-derived values"
        : "Shell command interpolation uses program-derived values",
      summary: `${path}:${ln} interpolates ${shellInterpolationFindingReason(verdict.reasons)} value(s) into a shell command passed to \`${calKind}\`; no untrusted input path is visible in this module.`,
      evidence: {
        snippet,
        consequence: "The observed values cannot carry shell metacharacters, but the command still passes through a shell parser. If a value's derivation changes to include external input, command injection becomes possible.",
        recommendedAction: "Prefer `execFile`/`execFileSync` or `spawn` with a static binary name, an explicit `argv` array and `shell: false` so safety does not depend on value provenance.",
      },
    };
  }
  return spawnShell
    ? {
        ruleId: "shell-command-injection",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "high",
        confidence: "high",
        title: "Subprocess spawned with `shell: true` and interpolated command expression",
        summary: `${path}:${ln} invokes \`${calKind}\` with \`shell: true\` and a concatenated/interpolated command string.`,
        evidence: {
          snippet,
          consequence: "Shell metacharacters in arguments can execute arbitrary host commands.",
          recommendedAction: "Pass argv elements separately and remove `shell: true`.",
        },
      }
    : {
        ruleId: "shell-command-injection",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        path,
        startLine: ln,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "high",
        confidence: "high",
        title: "Shell command constructed with non-literal expression passed to exec/execSync",
        summary: `${path}:${ln} passes a dynamically interpolated command string to \`${calKind}\`, invoking a shell parser.`,
        evidence: {
          snippet,
          consequence: "Untrusted URLs, branch refs, or arguments can inject arbitrary shell commands.",
          recommendedAction: "Use `execFile`/`execFileSync` or `spawn` with a static binary name, explicit argument array, and `shell: false`.",
        },
      };
}

function hasShellTrueOption(args) {
  if (!Array.isArray(args)) return false;
  for (const arg of args) {
    const n = unwrapParens(arg);
    if (!n || !ts.isObjectLiteralExpression(n)) continue;
    for (const prop of n.properties) {
      if (ts.isPropertyAssignment(prop) && getCalleeName(prop.name) === "shell") {
        if (unwrapParens(prop.initializer)?.kind === ts.SyntaxKind.TrueKeyword) return true;
      }
    }
  }
  return false;
}

function extractEnvSecretKey(expr) {
  const n = unwrapParens(expr);
  if (!n) return null;
  if (ts.isPropertyAccessExpression(n)) {
    const key = n.name.text;
    if (!SECRET_ENV_NAME_RE.test(key)) return null;
    const obj = n.expression.getText();
    return obj === "process.env" || obj === "import.meta.env" ? key : null;
  }
  if (ts.isElementAccessExpression(n) && n.argumentExpression && isStringLiteralLike(n.argumentExpression)) {
    const key = n.argumentExpression.text;
    const obj = n.expression.getText();
    return SECRET_ENV_NAME_RE.test(key) && (obj === "process.env" || obj === "import.meta.env") ? key : null;
  }
  return null;
}

function findEnvStartupGuard(files, fileRoles, envKey, excludePath, guardCache) {
  if (!envKey) return null;
  const cacheKey = `${envKey}::${excludePath}`;
  if (guardCache.has(cacheKey)) return guardCache.get(cacheKey);
  const envRefRe = new RegExp(`\\b(?:process\\.env|import\\.meta\\.env)\\s*(?:\\.\\s*${envKey}\\b|\\[\\s*['"]${envKey}['"]\\s*\\])`);
  let found = null;
  for (const [p, src] of Object.entries(files)) {
    if (p === excludePath || !JS_TS_EXT_RE.test(p) || typeof src !== "string" || !src.includes(envKey)) continue;
    const role = fileRoles[p] || "production";
    if (!isProductionRole(role)) continue;
    const otherSf = ts.createSourceFile(p, src, ts.ScriptTarget.Latest, true, scriptKindFor(p));
    const envFlagVars = new Set();
    const collectFlagVars = (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && envRefRe.test(n.initializer.getText(otherSf))) {
        const init = unwrapParens(n.initializer);
        const isLiteralFallback =
          ts.isBinaryExpression(init) &&
          (init.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
            init.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
          isStringLiteralLike(init.right);
        if (!isLiteralFallback) envFlagVars.add(n.name.text);
      }
      ts.forEachChild(n, collectFlagVars);
    };
    collectFlagVars(otherSf);
    const varGuardRe = envFlagVars.size > 0
      ? new RegExp(`\\b(?:${[...envFlagVars].map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`)
      : null;
    const walkGuard = (n) => {
      if (found) return;
      const cond = ts.isIfStatement(n) ? n.expression : ts.isConditionalExpression(n) ? n.condition : null;
      if (cond) {
        const condText = cond.getText(otherSf);
        if (envRefRe.test(condText) || (varGuardRe && varGuardRe.test(condText))) {
          found = { path: p, line: getLine(otherSf, cond) };
          return;
        }
      }
      ts.forEachChild(n, walkGuard);
    };
    walkGuard(otherSf);
    if (found) break;
  }
  guardCache.set(cacheKey, found);
  return found;
}

function collectModuleInfo(sf) {
  const cpAliases = new Set();
  const fnSummaries = new Map(); // name -> { returnsFalse, performsWrite, hasCleanupListener }
  let hasJsonParseOrManifest = false;
  let hasDynamicLoaderCall = false;
  let hasListenerCleanup = false;
  let hasContainmentGuard = false;
  const fixedTempVars = new Map(); // name -> { line, exprText }

  const scanNode = (node) => {
    // Imports: child_process / fs
    if (ts.isImportDeclaration(node) && isStringLiteralLike(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text;
      if (mod === "child_process" || mod === "node:child_process") {
        const clause = node.importClause;
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            const orig = el.propertyName ? el.propertyName.text : el.name.text;
            if (orig === "exec" || orig === "execSync" || orig === "spawn" || orig === "execFile" || orig === "execFileSync") {
              cpAliases.add(el.name.text + ":" + orig);
            }
          }
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const cname = getCalleeName(node.expression);
      const fullText = node.expression.getText(sf);
      if (fullText === "JSON.parse" || /(?:manifest|info|plugin|extension)\.json/i.test(node.getText(sf))) {
        hasJsonParseOrManifest = true;
      }
      if (cname === "readdir" || cname === "readdirSync" || fullText === "require") {
        hasDynamicLoaderCall = true;
      }
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        hasDynamicLoaderCall = true;
      }
      if (cname === "off" || cname === "removeListener" || cname === "removeAllListeners") {
        hasListenerCleanup = true;
      }
      if (cname === "relative" && (fullText.includes("path.relative") || fullText === "relative")) {
        hasContainmentGuard = true;
      }
      if (cname === "startsWith" && node.getText(sf).includes("..")) {
        hasContainmentGuard = true;
      }
      if (cname === "isSafeRelativePath" || cname === "isContainedPath") {
        hasContainmentGuard = true;
      }
    }

    // Track property / variable / `this.foo =` assignments for fixed temp paths: fooTemp = path.join(..., 'temp')
    if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.name && node.initializer) {
      const varName = ts.isIdentifier(node.name) ? node.name.text : null;
      if (varName && ts.isCallExpression(node.initializer)) {
        const initName = getCalleeName(node.initializer.expression);
        if (initName === "join" || initName === "resolve") {
          const joinedArgs = node.initializer.arguments.map((a) => (isStringLiteralLike(a) ? a.text : "")).join("/");
          if (/(?:^|\/|[._-])(?:tmp|temp)(?:[\/_-]|$)/i.test(joinedArgs)) {
            fixedTempVars.set(varName, { line: getLine(sf, node), snippet: node.getText(sf).slice(0, 120) });
          }
        }
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isCallExpression(node.right)
    ) {
      const propName = ts.isPropertyAccessExpression(node.left) && node.left.expression.kind === ts.SyntaxKind.ThisKeyword
        ? node.left.name.text
        : ts.isIdentifier(node.left)
          ? node.left.text
          : null;
      const initName = getCalleeName(node.right.expression);
      if (propName && (initName === "join" || initName === "resolve")) {
        const joinedArgs = node.right.arguments.map((a) => (isStringLiteralLike(a) ? a.text : "")).join("/");
        if (/(?:^|\/|[._-])(?:tmp|temp)(?:[\/_-]|$)/i.test(joinedArgs)) {
          fixedTempVars.set(propName, { line: getLine(sf, node), snippet: node.getText(sf).slice(0, 120) });
        }
      }
    }

    ts.forEachChild(node, scanNode);
  };
  scanNode(sf);

  // Summarise locally declared functions & methods
  const summarizeFn = (name, body) => {
    if (!name || !body) return;
    let returnsFalse = false;
    let performsWrite = false;
    const walk = (n) => {
      if (ts.isReturnStatement(n) && n.expression) {
        const u = unwrapParens(n.expression);
        if (u?.kind === ts.SyntaxKind.FalseKeyword) returnsFalse = true;
      }
      if (ts.isCallExpression(n)) {
        const cn = getCalleeName(n.expression);
        if (WRITE_SINK_NAMES.has(cn)) performsWrite = true;
      }
      ts.forEachChild(n, walk);
    };
    walk(body);
    fnSummaries.set(name, { returnsFalse, performsWrite });
  };

  const visitFns = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      summarizeFn(node.name.text, node.body);
    } else if (ts.isMethodDeclaration(node) && node.name && node.body) {
      summarizeFn(node.name.getText(sf), node.body);
    } else if (ts.isVariableDeclaration(node) && node.name && ts.isIdentifier(node.name) && node.initializer) {
      const u = unwrapParens(node.initializer);
      if ((ts.isArrowFunction(u) || ts.isFunctionExpression(u)) && u.body) {
        summarizeFn(node.name.text, u.body);
      }
    }
    ts.forEachChild(node, visitFns);
  };
  visitFns(sf);

  return {
    cpAliases,
    fnSummaries,
    hasJsonParseOrManifest,
    hasDynamicLoaderCall,
    hasListenerCleanup,
    hasContainmentGuard,
    fixedTempVars,
  };
}

function isEnclosingAsync(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur)
    ) {
      return Boolean(ts.getCombinedModifierFlags(cur) & ts.ModifierFlags.Async);
    }
    cur = cur.parent;
  }
  return false;
}

function isEnclosingReloadFn(node, sf) {
  let cur = node.parent;
  while (cur) {
    if (ts.isFunctionDeclaration(cur) && cur.name) {
      return /load|reload|refresh|register/i.test(cur.name.text);
    }
    if (ts.isMethodDeclaration(cur) && cur.name) {
      return /load|reload|refresh|register/i.test(cur.name.getText(sf));
    }
    if (ts.isFunctionExpression(cur) || ts.isArrowFunction(cur)) {
      if (cur.parent && ts.isVariableDeclaration(cur.parent) && ts.isIdentifier(cur.parent.name)) {
        return /load|reload|refresh|register/i.test(cur.parent.name.text);
      }
    }
    cur = cur.parent;
  }
  return false;
}

function stmtContainsLocalWrite(stmt, sf, fnSummaries) {
  let hit = false;
  const walk = (n) => {
    if (hit) return;
    if (ts.isCallExpression(n)) {
      const cn = getCalleeName(n.expression);
      if (WRITE_SINK_NAMES.has(cn)) {
        hit = true;
        return;
      }
      if (cn && fnSummaries.get(cn)?.performsWrite) {
        hit = true;
        return;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(stmt);
  return hit;
}

function stmtContainsAwaitedRemoteMutation(stmt, sf) {
  let hit = null;
  const walk = (n) => {
    if (hit) return;
    if (ts.isAwaitExpression(n) && ts.isCallExpression(n.expression)) {
      const cal = n.expression.expression;
      const cn = getCalleeName(cal);
      const txt = cal.getText(sf);
      if (cn === "fetch" || /\.(?:put|post|patch|request|updateCommands|bulkOverwrite)$/i.test(txt)) {
        hit = n;
        return;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(stmt);
  return hit;
}

function resolveAliasedKind(calleeExpr, cpAliases) {
  const name = getCalleeName(calleeExpr);
  if (!name) return null;
  if (["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync"].includes(name)) return name;
  for (const entry of cpAliases) {
    const [alias, orig] = entry.split(":");
    if (alias === name) return orig;
  }
  return null;
}

/**
 * Scan production JS/TS files using TypeScript Compiler API ASTs.
 */
export function runJsTsSemanticScanner({ tree, profile, commitSha = "default-branch" }) {
  const started = Date.now();
  const files = (tree && tree.files) || {};
  const fileRoles = (profile && profile.fileRoles) || {};
  const items = [];
  const seen = new Set();
  const guardCache = new Map();

  const record = (dedupeKey, role, spec) => {
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    items.push(
      makeEvidenceItem({
        tool: { name: "js-ts-semantic-ast", version: ts.version },
        commitSha,
        fileRole: role,
        ...spec,
      })
    );
  };

  for (const [path, text] of Object.entries(files)) {
    if (!JS_TS_EXT_RE.test(path) || typeof text !== "string" || text.length === 0) continue;
    const role = fileRoles[path] || "production";
    if (!isProductionRole(role)) continue;

    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKindFor(path));
    const mod = collectModuleInfo(sf);
    const joinedPathVars = new Map(); // varName -> { line, snippet }
    const dynamicSqlVars = new Set();
    const reqDerivedVars = new Set();

    const visit = (node) => {
      // 0. Fold concatenated provider secrets (`"sk_live_" + "..."`), dynamic SQL vars, and req-derived vars
      if (ts.isVariableDeclaration(node) && node.name && ts.isIdentifier(node.name) && node.initializer) {
        const folded = foldStringLiteralConcat(node.initializer);
        if (folded && PROVIDER_SECRET_RE.test(folded)) {
          const ln = getLine(sf, node);
          record(`secret-pattern:${path}:${ln}`, role, {
            ruleId: "secret-pattern",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Provider-shaped secret literal detected in source code",
            summary: `${path}:${ln} assigns a provider-shaped secret literal (\`${node.name.text}\`) in production code.`,
            evidence: {
              snippet: node.getText(sf).slice(0, 140),
              consequence: "Hardcoded provider keys in source code expose account credentials to anyone with repository access.",
              recommendedAction: "Move the credential to an environment variable or secret manager and rotate the exposed key.",
            },
          });
        }
        if (isDynamicSqlExpression(node.initializer, sf)) {
          dynamicSqlVars.add(node.name.text);
        }
        if (isRequestDerivedNode(node.initializer, sf, reqDerivedVars)) {
          reqDerivedVars.add(node.name.text);
        }
      }

      // 0b. DOM XSS assignments (`el.innerHTML = ...`, `el.outerHTML = ...`) and JSX `dangerouslySetInnerHTML`
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        (node.left.name.text === "innerHTML" || node.left.name.text === "outerHTML") &&
        !isStringLiteralLike(node.right)
      ) {
        const ln = getLine(sf, node);
        record(`unsafe-html:${path}:${ln}`, role, {
          ruleId: "unsafe-html",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: `Unescaped value assigned to ${node.left.name.text}`,
          summary: `${path}:${ln} assigns a non-literal expression to \`${node.left.name.text}\`, enabling DOM XSS.`,
          evidence: {
            snippet: node.getText(sf).slice(0, 160),
            consequence: "Untrusted markup assigned to `innerHTML`/`outerHTML` executes injected scripts in the browser.",
            recommendedAction: "Use `textContent` for plain text or sanitize HTML with DOMPurify before insertion.",
          },
        });
      }

      if (ts.isJsxAttribute(node) && node.name.getText(sf) === "dangerouslySetInnerHTML") {
        const ln = getLine(sf, node);
        record(`unsafe-html:${path}:${ln}`, role, {
          ruleId: "unsafe-html",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "React dangerouslySetInnerHTML injects raw HTML",
          summary: `${path}:${ln} passes raw HTML into \`dangerouslySetInnerHTML\`.`,
          evidence: {
            snippet: node.getText(sf).slice(0, 160),
            consequence: "Unsanitized strings rendered through `dangerouslySetInnerHTML` execute arbitrary scripts.",
            recommendedAction: "Render text as normal JSX children (`<div>{text}</div>`) or sanitize with DOMPurify.",
          },
        });
      }

      // 0c. Code injection via `new Function(..., dynamicBody)`
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Function") {
        const lastArg = node.arguments && node.arguments[node.arguments.length - 1];
        if (lastArg && !isStringLiteralLike(lastArg)) {
          const ln = getLine(sf, node);
          record(`code-injection:${path}:${ln}`, role, {
            ruleId: "code-injection",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Dynamic code compiled via new Function()",
            summary: `${path}:${ln} constructs a runtime function from a non-literal string.`,
            evidence: {
              snippet: node.getText(sf).slice(0, 160),
              consequence: "Untrusted input reaching `new Function()` executes arbitrary JavaScript.",
              recommendedAction: "Replace dynamic code evaluation with structured JSON parsing or a fixed operator dispatch table.",
            },
          });
        }
      }
      // 1. Hardcoded fallback credentials (`process.env.KEY || 'literal'`)
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      ) {
        const envKey = extractEnvSecretKey(node.left);
        if (envKey && isStringLiteralLike(node.right)) {
          const lit = unwrapParens(node.right).text;
          if (lit.length >= 6 && !PLACEHOLDER_LITERAL_RE.test(lit)) {
            const ln = getLine(sf, node);
            const guard = findEnvStartupGuard(files, fileRoles, envKey, path, guardCache);
            record(`hardcoded-fallback-credential:${path}:${ln}`, role, guard ? {
              ruleId: "hardcoded-fallback-credential",
              dimension: DIMENSIONS.SECRETS_SECURITY,
              path,
              startLine: ln,
              classification: CLASSIFICATIONS.INFERRED_RISK,
              severity: "medium",
              confidence: "medium",
              title: "Hardcoded fallback credential on environment variable read (gated by entrypoint check)",
              summary: `At ${path}:${ln}, \`${envKey}\` falls back to a hardcoded string literal when unset. Entrypoint \`${guard.path}:${guard.line}\` checks \`${envKey}\` before starting normal services, so runtime exposure depends on starting strictly through that guarded path.`,
              evidence: {
                snippet: node.getText(sf).slice(0, 160),
                related: [{ path: guard.path, line: guard.line }],
                consequence: "Direct module execution, tests, or future refactors bypassing the entrypoint guard will silently authenticate with the publicly visible fallback literal.",
                recommendedAction: `Remove the literal fallback in \`${path}\` and fail closed at startup whenever \`${envKey}\` is unset.`,
              },
            } : {
              ruleId: "hardcoded-fallback-credential",
              dimension: DIMENSIONS.SECRETS_SECURITY,
              path,
              startLine: ln,
              classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
              severity: "high",
              confidence: "high",
              title: "Predictable hardcoded fallback credential on environment variable read",
              summary: `At ${path}:${ln}, AST analysis found an environment secret read falling back to a hardcoded string literal.`,
              evidence: {
                snippet: node.getText(sf).slice(0, 160),
                consequence: "If the environment variable is unset at runtime, requests or signatures accept a publicly readable fallback string.",
                recommendedAction: "Fail closed at startup or reject requests cleanly when required environment secrets are missing.",
              },
            });
          }
        }
      }

      // 2. Track `const x = path.join(..., entry.foo)` for manifest path containment
      if (ts.isVariableDeclaration(node) && node.name && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
        const cn = getCalleeName(node.initializer.expression);
        if ((cn === "join" || cn === "resolve") && node.initializer.expression.getText(sf).includes("path.")) {
          const hasDynamicProp = node.initializer.arguments.some(
            (a) => ts.isPropertyAccessExpression(a) || ts.isElementAccessExpression(a) || ts.isIdentifier(a)
          );
          if (hasDynamicProp && node.initializer.arguments.length >= 2) {
            joinedPathVars.set(node.name.text, {
              line: getLine(sf, node),
              snippet: node.getText(sf).slice(0, 150),
            });
          }
        }
      }

      if (ts.isCallExpression(node)) {
        const calKind = resolveAliasedKind(node.expression, mod.cpAliases);
        const cn = getCalleeName(node.expression);

        // 3. Shell command injection (AST expression check)
        if (calKind === "exec" || calKind === "execSync") {
          const cmdArg = node.arguments[0];
          if (cmdArg && hasDynamicConcatOrTemplate(cmdArg)) {
            const ln = getLine(sf, node);
            const scopeNode = getEnclosingFunctionNode(node);
            const scopeText = scopeNode ? scopeNode.getText(sf) : text;
            const verdict = classifyShellCommandText(cmdArg.getText(sf), text, scopeText, {
              useOffset: scopeNode ? node.getStart(sf) - scopeNode.getStart(sf) : node.getStart(sf),
            });
            record(`shell-command-injection:${path}:${ln}`, role, shellCommandSpec({
              path,
              ln,
              calKind,
              snippet: node.getText(sf).slice(0, 180),
              verdict,
            }));
          }
        } else if ((calKind === "spawn" || calKind === "execFile" || calKind === "execFileSync") && hasShellTrueOption(node.arguments)) {
          const cmdArg = node.arguments[0];
          if (cmdArg && hasDynamicConcatOrTemplate(cmdArg)) {
            const ln = getLine(sf, node);
            const scopeNode = getEnclosingFunctionNode(node);
            const scopeText = scopeNode ? scopeNode.getText(sf) : text;
            const verdict = classifyShellCommandText(cmdArg.getText(sf), text, scopeText, {
              useOffset: scopeNode ? node.getStart(sf) - scopeNode.getStart(sf) : node.getStart(sf),
            });
            record(`shell-command-injection:${path}:${ln}`, role, shellCommandSpec({
              path,
              ln,
              calKind,
              snippet: node.getText(sf).slice(0, 180),
              verdict,
              spawnShell: true,
            }));
          }
        }

        // 4. Sync subprocess inside async function
        if ((calKind === "execSync" || calKind === "spawnSync" || calKind === "execFileSync") && isEnclosingAsync(node)) {
          const ln = getLine(sf, node);
          record(`sync-subprocess-in-async:${path}`, role, {
            ruleId: "sync-subprocess-in-async",
            dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "high",
            title: `Synchronous \`${calKind}\` invoked inside async function`,
            summary: `${path}:${ln} blocks the Node.js event loop inside an async operation using \`${calKind}\`.`,
            evidence: {
              consequence: "Concurrent handlers, timers, and heartbeats freeze until the child process exits.",
              recommendedAction: "Switch to asynchronous `execFile` / `spawn` with a bounded timeout.",
            },
          });
        }

        // 5. Manifest / external dynamic path reaching fs sink without intra-module containment guard
        if (FS_SINK_NAMES.has(cn) && !mod.hasContainmentGuard) {
          for (const arg of node.arguments) {
            if (ts.isIdentifier(arg) && joinedPathVars.has(arg.text)) {
              const srcInfo = joinedPathVars.get(arg.text);
              if (mod.hasJsonParseOrManifest && /\.[A-Za-z_]\w*|\[\s*['"\w]+\s*\]/.test(srcInfo.snippet)) {
                record(`unvalidated-manifest-path:${path}`, role, {
                  ruleId: "unvalidated-manifest-path",
                  dimension: DIMENSIONS.SECRETS_SECURITY,
                  path,
                  startLine: srcInfo.line,
                  classification: CLASSIFICATIONS.INFERRED_RISK,
                  severity: "high",
                  confidence: "medium",
                  title: "Dynamic joined path reaches filesystem operation without observable containment check",
                  summary: `${path}:${srcInfo.line} joins \`${srcInfo.snippet.slice(0, 70)}\` and passes it to \`${cn}()\` without a ` +
                    "visible `path.relative` / root-prefix check in this module (intra-file AST cannot rule out an external guard).",
                  evidence: {
                    snippet: node.getText(sf).slice(0, 150),
                    consequence: "If manifest or input fields are not validated upstream, `..` or absolute segments can read or overwrite files outside the intended directory.",
                    recommendedAction: "Resolve root and target paths and verify `!path.relative(root, target).startsWith('..') && !path.isAbsolute(rel)`.",
                  },
                });
                break;
              }
              if (REQUEST_INPUT_RE.test(srcInfo.snippet)) {
                record(`path-traversal:${path}:${srcInfo.line}`, role, {
                  ruleId: "path-traversal",
                  dimension: DIMENSIONS.SECRETS_SECURITY,
                  path,
                  startLine: srcInfo.line,
                  classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
                  severity: "high",
                  confidence: "high",
                  title: "Request-derived path joined without containment guard before filesystem access",
                  summary: `${path}:${srcInfo.line} joins request input into \`${arg.text}\` and passes it to \`${cn}()\` without \`path.relative\` or prefix containment.`,
                  evidence: {
                    snippet: node.getText(sf).slice(0, 150),
                    consequence: "Attackers can supply `../` traversal sequences or absolute paths to read or serve arbitrary host files.",
                    recommendedAction: "Resolve both root and target paths and reject when `path.relative(root, target).startsWith('..') || path.isAbsolute(rel)`.",
                  },
                });
                break;
              }
            }
          }
        }

        // 5b. SQL Injection (CWE-89): `.query` / `.execute` / `.all` / `.raw` with interpolated/concatenated SQL
        if (SQL_METHOD_NAMES.has(cn) && ts.isPropertyAccessExpression(node.expression) && node.arguments.length >= 1) {
          const recv = node.expression.expression.getText(sf);
          if (!/^document$|^window$|^url$/i.test(recv)) {
            const firstArg = node.arguments[0];
            const directDynamicSql = isDynamicSqlExpression(firstArg, sf);
            const varDynamicSql = ts.isIdentifier(firstArg) && dynamicSqlVars.has(firstArg.text) && node.arguments.length === 1;
            if (directDynamicSql || varDynamicSql) {
              const ln = getLine(sf, node);
              record(`sql-injection:${path}:${ln}`, role, {
                ruleId: "sql-injection",
                dimension: DIMENSIONS.SECRETS_SECURITY,
                path,
                startLine: ln,
                classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
                severity: "high",
                confidence: "high",
                title: `Dynamic SQL string passed to .${cn}() without parameterisation`,
                summary: `${path}:${ln} builds a SQL statement with string interpolation or concatenation in \`.${cn}()\`.`,
                evidence: {
                  snippet: node.getText(sf).slice(0, 160),
                  consequence: "Untrusted values interpolated into SQL queries can bypass authentication or read/modify database tables.",
                  recommendedAction: "Use parameterised placeholders (`$1` or `?`) with a bound parameter array.",
                },
              });
            }
          }
        }

        // 5c. Code Injection (CWE-94): direct `eval(nonLiteral)`
        if (ts.isIdentifier(node.expression) && node.expression.text === "eval" && node.arguments.length >= 1) {
          const arg0 = node.arguments[0];
          if (!isStringLiteralLike(arg0)) {
            const ln = getLine(sf, node);
            record(`code-injection:${path}:${ln}`, role, {
              ruleId: "code-injection",
              dimension: DIMENSIONS.SECRETS_SECURITY,
              path,
              startLine: ln,
              classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
              severity: "high",
              confidence: "high",
              title: "Dynamic expression passed to eval()",
              summary: `${path}:${ln} evaluates a non-literal expression with \`eval()\`.`,
              evidence: {
                snippet: node.getText(sf).slice(0, 160),
                consequence: "Arbitrary code execution occurs if external input reaches `eval()`.",
                recommendedAction: "Parse data with `JSON.parse()` or evaluate expressions with a safe allowlisted parser.",
              },
            });
          }
        }

        // 5d. Weak Hash (CWE-328): `createHash('md5'|'sha1')`
        if (cn === "createHash" && node.arguments.length >= 1 && isStringLiteralLike(node.arguments[0])) {
          const algo = unwrapParens(node.arguments[0]).text.toLowerCase();
          if (algo === "md5" || algo === "sha1") {
            const ln = getLine(sf, node);
            record(`weak-hash:${path}:${ln}`, role, {
              ruleId: "weak-hash",
              dimension: DIMENSIONS.SECRETS_SECURITY,
              path,
              startLine: ln,
              classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
              severity: "medium",
              confidence: "high",
              title: `Weak cryptographic hash algorithm (${algo.toUpperCase()}) in createHash()`,
              summary: `${path}:${ln} uses \`createHash('${algo}')\`, which is collision-vulnerable.`,
              evidence: {
                snippet: node.getText(sf).slice(0, 140),
                consequence: "MD5 and SHA-1 digests are broken for collision resistance and unsuitable for tokens or passwords.",
                recommendedAction: "Use `sha256` / `sha512` for integrity digests or `scryptSync` / `argon2` for password hashing.",
              },
            });
          }
        }

        // 5e. Open Redirect (CWE-601): `res.redirect(req.*)` without allowlist
        if (
          cn === "redirect" &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.arguments.length >= 1
        ) {
          const targetArg = unwrapParens(node.arguments[node.arguments.length - 1]);
          const isFixedRelativePath =
            (ts.isTemplateExpression(targetArg) && /^\/[^/]/.test(targetArg.head.text)) ||
            (ts.isBinaryExpression(targetArg) &&
              targetArg.operatorToken.kind === ts.SyntaxKind.PlusToken &&
              isStringLiteralLike(targetArg.left) &&
              /^\/[^/]/.test(unwrapParens(targetArg.left).text));
          if (!isStringLiteralLike(targetArg) && !isFixedRelativePath && isRequestDerivedNode(targetArg, sf, reqDerivedVars)) {
            const fnNode = getEnclosingFunctionNode(node);
            const scopeText = fnNode ? fnNode.getText(sf) : text;
            const hasAllowlistGuard = /\.(?:has|includes)\s*\(|\bnew\s+URL\b|\bALLOWED|\bROUTE_MAP\s*\[|startsWith\s*\(\s*['"]\/['"]\s*\)/.test(scopeText);
            if (!hasAllowlistGuard) {
              const ln = getLine(sf, node);
              record(`open-redirect:${path}:${ln}`, role, {
                ruleId: "open-redirect",
                dimension: DIMENSIONS.SECRETS_SECURITY,
                path,
                startLine: ln,
                classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
                severity: "medium",
                confidence: "high",
                title: "Unvalidated request-controlled redirect target",
                summary: `${path}:${ln} passes request input directly to \`.redirect()\` without an allowlist check.`,
                evidence: {
                  snippet: node.getText(sf).slice(0, 150),
                  consequence: "Attackers can redirect users from trusted routes to external phishing sites.",
                  recommendedAction: "Validate redirect targets against an explicit allowlist of safe relative paths or origins.",
                },
              });
            }
          }
        }

        // 5f. SSRF (CWE-918): `fetch(req.*)` / `axios(req.*)` without origin allowlist
        if (
          (cn === "fetch" || cn === "axios" || (ts.isPropertyAccessExpression(node.expression) && /^(?:axios|got)$/.test(node.expression.expression.getText(sf)))) &&
          node.arguments.length >= 1
        ) {
          const urlArg = node.arguments[0];
          const isFixedOriginTemplate =
            ts.isTemplateExpression(unwrapParens(urlArg)) &&
            /^https?:\/\/[^/]+\//i.test(unwrapParens(urlArg).head.text);
          if (!isStringLiteralLike(urlArg) && !isFixedOriginTemplate && isRequestDerivedNode(urlArg, sf, reqDerivedVars)) {
            const fnNode = getEnclosingFunctionNode(node);
            const scopeText = fnNode ? fnNode.getText(sf) : text;
            const hasOriginGuard = /\bnew\s+URL\b[\s\S]{0,220}?\b(?:hostname|host|origin|ALLOWED_HOSTS)\b/.test(scopeText);
            if (!hasOriginGuard) {
              const ln = getLine(sf, node);
              record(`ssrf:${path}:${ln}`, role, {
                ruleId: "ssrf",
                dimension: DIMENSIONS.SECRETS_SECURITY,
                path,
                startLine: ln,
                classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
                severity: "high",
                confidence: "high",
                title: "Server-side HTTP request uses unvalidated request-controlled URL",
                summary: `${path}:${ln} passes a request-derived URL to \`${cn}()\` without host or scheme allowlisting.`,
                evidence: {
                  snippet: node.getText(sf).slice(0, 150),
                  consequence: "Attackers can probe internal network services or cloud metadata endpoints (`169.254.169.254`).",
                  recommendedAction: "Parse the URL, require `https:`, and validate `url.hostname` against an explicit allowlist.",
                },
              });
            }
          }
        }

        // 6. CLI `.then(() => process.exit(0))` without inspecting resolved result
        if (cn === "then" && ts.isPropertyAccessExpression(node.expression) && node.arguments.length >= 1) {
          const cb = unwrapParens(node.arguments[0]);
          if ((ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && cb.parameters.length === 0) {
            const cbText = cb.body.getText(sf);
            if (/\bprocess\.exit\s*\(\s*0\s*\)/.test(cbText)) {
              const targetCallee = ts.isCallExpression(node.expression.expression)
                ? getCalleeName(node.expression.expression.expression)
                : null;
              const calleeSummary = targetCallee ? mod.fnSummaries.get(targetCallee) : null;
              const provenFalseReturn = Boolean(calleeSummary?.returnsFalse);
              const ln = getLine(sf, node);
              record(`cli-unconditional-zero-exit:${path}:${ln}`, role, {
                ruleId: "cli-unconditional-zero-exit",
                dimension: DIMENSIONS.TYPE_CORRECTNESS,
                path,
                startLine: ln,
                classification: provenFalseReturn ? CLASSIFICATIONS.CONFIRMED_DEFECT : CLASSIFICATIONS.INFERRED_RISK,
                severity: "medium",
                confidence: provenFalseReturn ? "high" : "medium",
                title: "CLI promise chain exits with status 0 without checking resolved value",
                summary: provenFalseReturn
                  ? `${path}:${ln} calls \`${targetCallee}()\` (which returns \`false\` on failure) and unconditionally runs \`process.exit(0)\`.`
                  : `${path}:${ln} discards the resolved value with \`.then(() => process.exit(0))\`; verify whether failures reject instead of resolving falsy.`,
                evidence: {
                  snippet: node.getText(sf).slice(0, 150),
                  consequence: "Failed operations that resolve `false` instead of rejecting will return exit code 0 to automation scripts.",
                  recommendedAction: "Check the resolved status boolean (`.then((ok) => process.exit(ok === false ? 1 : 0))`) or reject on failure.",
                },
              });
            }
          }
        }

        // 7. Shared fixed temp directory removed in async method
        if (REMOVE_SINK_NAMES.has(cn) && node.arguments[0] && isEnclosingAsync(node)) {
          const targetExpr = node.arguments[0];
          const baseIdent = ts.isPropertyAccessExpression(targetExpr)
            ? targetExpr.name.text
            : ts.isIdentifier(targetExpr)
              ? targetExpr.text
              : null;
          if (baseIdent && mod.fixedTempVars.has(baseIdent)) {
            const defInfo = mod.fixedTempVars.get(baseIdent);
            record(`shared-temp-dir-race:${path}`, role, {
              ruleId: "shared-temp-dir-race",
              dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
              path,
              startLine: defInfo.line,
              classification: CLASSIFICATIONS.INFERRED_RISK,
              severity: "medium",
              confidence: "high",
              title: "Shared fixed temporary directory deleted inside async workflow without isolation",
              summary: `${path}:${defInfo.line} assigns a fixed temporary directory (\`${baseIdent}\`) that is deleted during async execution instead of allocating a per-operation \`mkdtemp\` path.`,
              evidence: {
                snippet: defInfo.snippet,
                consequence: "Overlapping runs can delete or corrupt another task's temporary working files.",
                recommendedAction: "Allocate an isolated per-operation directory with `fs.promises.mkdtemp` and clean up in `finally`.",
              },
            });
          }
        }

        // 8. Event listener `.on(...)` inside reloadable handler without cleanup
        if (cn === "on" && !mod.hasListenerCleanup && isEnclosingReloadFn(node, sf)) {
          const recv = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression.getText(sf) : "";
          if (!/^process$/i.test(recv)) {
            const ln = getLine(sf, node);
            record(`listener-accumulation-on-reload:${path}`, role, {
              ruleId: "listener-accumulation-on-reload",
              dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
              path,
              startLine: ln,
              classification: CLASSIFICATIONS.INFERRED_RISK,
              severity: "low",
              confidence: "medium",
              title: "Event listener attached inside reloadable loader without observed cleanup",
              summary: `${path}:${ln} registers \`.on(...)\` inside a reload/register function without calling \`off\`/\`removeListener\` in this module.`,
              evidence: {
                consequence: "Repeated reloads can attach duplicate listeners unless deduplicated upstream.",
                recommendedAction: "Register long-lived listeners once at startup or detach prior listeners before re-attaching.",
              },
            });
          }
        }
      }

      // 9. Loop-local `.set(key, val)` without `.has()` duplicate check in dynamic loader modules
      if (mod.hasDynamicLoaderCall && (ts.isForOfStatement(node) || ts.isForStatement(node) || ts.isForInStatement(node) || (ts.isCallExpression(node) && getCalleeName(node.expression) === "forEach"))) {
        const setCalls = [];
        const hasCalls = new Set();
        const walkLoop = (n) => {
          if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
            const collName = n.expression.expression.getText(sf);
            const methodName = n.expression.name.text;
            if (methodName === "has") hasCalls.add(collName);
            if (methodName === "set" && n.arguments.length >= 2) {
              setCalls.push({ collName, line: getLine(sf, n), node: n });
            }
          }
          ts.forEachChild(n, walkLoop);
        };
        walkLoop(node);
        for (const sc of setCalls) {
          if (!hasCalls.has(sc.collName)) {
            record(`silent-registry-collision:${path}:${sc.collName}`, role, {
              ruleId: "silent-registry-collision",
              dimension: DIMENSIONS.TYPE_CORRECTNESS,
              path,
              startLine: sc.line,
              classification: CLASSIFICATIONS.INFERRED_RISK,
              severity: "medium",
              confidence: "medium",
              title: `Dynamic loop updates \`${sc.collName}.set(...)\` without checking \`.has(...)\``,
              summary: `${path}:${sc.line} populates \`${sc.collName}\` inside a dynamic loading loop without checking for existing keys.`,
              evidence: {
                consequence: "Duplicate names across loaded files or modules silently overwrite one another in filesystem order.",
                recommendedAction: "Check `if (collection.has(key))` before `.set(...)` and warn or fail explicitly on duplicate keys.",
              },
            });
            break;
          }
        }
      }

      // 10. Statement-ordered checks inside blocks:
      //     (a) non-transactional remove followed by copy/write to same target expression
      //     (b) local persistence write before awaited remote mutation in async functions
      if (ts.isBlock(node) && Array.isArray(node.statements) && node.statements.length >= 2) {
        const removedTargets = new Map(); // normalizedExpr -> line
        let firstLocalWriteStmtIdx = -1;
        let firstLocalWriteLine = 0;

        for (let i = 0; i < node.statements.length; i++) {
          const stmt = node.statements[i];

          // (a) Remove -> replace on same target expression
          const checkRemoveReplace = (n) => {
            if (ts.isCallExpression(n)) {
              const cn = getCalleeName(n.expression);
              if (REMOVE_SINK_NAMES.has(cn) && n.arguments[0]) {
                const key = n.arguments[0].getText(sf).trim();
                if (key) removedTargets.set(key, getLine(sf, n));
              }
              if (REPLACE_SINK_NAMES.has(cn)) {
                const targetArg = n.arguments[1] || n.arguments[0];
                const key = targetArg ? targetArg.getText(sf).trim() : "";
                if (key && removedTargets.has(key)) {
                  const rmLine = removedTargets.get(key);
                  record(`non-transactional-module-replace:${path}:${rmLine}`, role, {
                    ruleId: "non-transactional-module-replace",
                    dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
                    path,
                    startLine: rmLine,
                    classification: CLASSIFICATIONS.INFERRED_RISK,
                    severity: "medium",
                    confidence: "medium",
                    title: "Non-transactional replacement removes live target before replacement completes",
                    summary: `${path}:${rmLine} deletes \`${key}\` before writing replacement files into the same destination.`,
                    evidence: {
                      consequence: "If copying or validation fails mid-step, the previous working directory is left empty or partial.",
                      recommendedAction: "Stage updates in a sibling temporary directory and swap atomically after verification.",
                    },
                  });
                }
              }
            }
            ts.forEachChild(n, checkRemoveReplace);
          };
          checkRemoveReplace(stmt);

          // (b) Local persistence before awaited remote sync in async enclosing fn
          if (isEnclosingAsync(stmt)) {
            if (firstLocalWriteStmtIdx === -1 && stmtContainsLocalWrite(stmt, sf, mod.fnSummaries)) {
              firstLocalWriteStmtIdx = i;
              firstLocalWriteLine = getLine(sf, stmt);
            } else if (firstLocalWriteStmtIdx !== -1 && i > firstLocalWriteStmtIdx) {
              const remoteNode = stmtContainsAwaitedRemoteMutation(stmt, sf);
              if (remoteNode) {
                record(`cache-persisted-before-remote-sync:${path}`, role, {
                  ruleId: "cache-persisted-before-remote-sync",
                  dimension: DIMENSIONS.TYPE_CORRECTNESS,
                  path,
                  startLine: firstLocalWriteLine,
                  classification: CLASSIFICATIONS.INFERRED_RISK,
                  severity: "medium",
                  confidence: "medium",
                  title: "Local state persisted before awaited remote mutation succeeds",
                  summary: `${path}:${firstLocalWriteLine} writes local state before awaiting a remote API call later in the same async block.`,
                  evidence: {
                    snippet: remoteNode.getText(sf).slice(0, 120),
                    consequence: "If the remote request fails, subsequent runs reading local cached state may skip retrying the remote update.",
                    recommendedAction: "Persist sync/cache state only after the awaited remote write succeeds.",
                  },
                });
              }
            }
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  return {
    scannerRun: {
      tool: "js-ts-semantic-ast",
      version: ts.version,
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: items.length,
    },
    evidence: items,
  };
}
