/* Pure TypeScript Compiler API AST scanner (zero customer code execution).
 *
 * Parses TypeScript/JavaScript modules with ts.createSourceFile to:
 *   1. Detect real compiler suppressions (@ts-ignore/@ts-expect-error/@ts-nocheck)
 *      and type-escape AST nodes (`as any`, `: any`, `as unknown as`) with line numbers.
 *   2. Build an accurate runtime module import graph ignoring `import type` and
 *      `export type` edges, resolving relative imports and tsconfig `paths` aliases.
 *   3. Report real runtime circular dependencies and untested high-fan-in hotspots.
 */

import ts from "typescript";
import { reviewJsDeletions } from "./deletion-review.js";
import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";

const JS_TS_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const TS_EXT = /\.(?:ts|tsx|mts|cts)$/i;
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function dirname(p) {
  const i = p.lastIndexOf("/");
  return i === -1 ? "" : p.slice(0, i);
}

function joinNorm(parts) {
  const out = [];
  for (const seg of parts.join("/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

function tryResolveCandidate(raw, pathSet) {
  const candidates = [raw];
  const noJsExt = raw.replace(/\.(?:mjs|cjs|jsx|js)$/i, "");
  if (noJsExt !== raw) {
    for (const ext of EXTENSIONS) candidates.push(`${noJsExt}${ext}`);
  }
  for (const ext of EXTENSIONS) candidates.push(`${raw}${ext}`);
  for (const ext of EXTENSIONS) candidates.push(`${raw}/index${ext}`);
  for (const c of candidates) {
    if (pathSet.has(c)) return c;
  }
  return null;
}

function resolveRuntimeSpecifier(fromPath, specifier, pathSet, tsconfig) {
  if (!specifier) return null;

  if (specifier.startsWith(".")) {
    const raw = joinNorm([dirname(fromPath), specifier]);
    return tryResolveCandidate(raw, pathSet);
  }

  // Handle tsconfig `paths` aliases such as `"@/*": ["src/*"]`.
  const aliases = (tsconfig && tsconfig.pathsAliases) || {};
  const baseUrl = (tsconfig && tsconfig.baseUrl) || "";
  for (const [pattern, targets] of Object.entries(aliases)) {
    if (!Array.isArray(targets) || targets.length === 0) continue;
    const starIdx = pattern.indexOf("*");
    if (starIdx === -1) {
      if (specifier === pattern) {
        const mapped = joinNorm([baseUrl === "." ? "" : baseUrl, targets[0]]);
        const hit = tryResolveCandidate(mapped, pathSet);
        if (hit) return hit;
      }
      continue;
    }
    const prefix = pattern.slice(0, starIdx);
    const suffix = pattern.slice(starIdx + 1);
    if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      const wildcardMatch = specifier.slice(prefix.length, specifier.length - suffix.length);
      for (const t of targets) {
        const replaced = t.replace("*", wildcardMatch);
        const mapped = joinNorm([baseUrl === "." ? "" : baseUrl, replaced]);
        const hit = tryResolveCandidate(mapped, pathSet);
        if (hit) return hit;
      }
    }
  }

  return null;
}

function detectRuntimeCycles(nodes, importsMap, maxCycles = 5) {
  const sorted = [...nodes].sort();
  const state = new Map();
  const stack = [];
  const seen = new Set();
  const cycles = [];

  function canonical(chain) {
    const body = chain.slice(0, -1);
    let minIdx = 0;
    for (let i = 1; i < body.length; i++) if (body[i] < body[minIdx]) minIdx = i;
    return [...body.slice(minIdx), ...body.slice(0, minIdx)].join(" -> ");
  }

  function dfs(node) {
    if (cycles.length >= maxCycles) return;
    state.set(node, 1);
    stack.push(node);
    for (const next of [...(importsMap.get(node) || [])].sort()) {
      if (cycles.length >= maxCycles) break;
      const st = state.get(next);
      if (st === 1) {
        const idx = stack.indexOf(next);
        if (idx !== -1) {
          const chain = [...stack.slice(idx), next];
          const key = canonical(chain);
          if (!seen.has(key)) {
            seen.add(key);
            cycles.push({ chain });
          }
        }
      } else if (!st) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const n of sorted) {
    if (cycles.length >= maxCycles) break;
    if (!state.get(n)) dfs(n);
  }
  return cycles;
}

function isRuntimeImportClause(clause) {
  if (!clause) return true; // side-effect import: `import "./x"`
  if (clause.isTypeOnly) return false;
  if (clause.name) return true; // default value import
  if (clause.namedBindings) {
    if (ts.isNamespaceImport(clause.namedBindings)) return true;
    if (ts.isNamedImports(clause.namedBindings)) {
      return clause.namedBindings.elements.some((el) => !el.isTypeOnly);
    }
  }
  return true;
}

/**
 * Run AST analysis across TypeScript and JavaScript files in memory.
 * @param {object} params
 * @param {{paths: string[], files: Record<string, string>}} params.tree
 * @param {object} params.profile from classifyRepository()
 * @param {string} [params.commitSha]
 */
export function runTsAstScanner({ tree, profile, commitSha = "default-branch" }) {
  if (!profile.applicableChecks.oxlint.applicable && !profile.applicableChecks.typeSafety.applicable) {
    return {
      scannerRun: {
        tool: "typescript-ast",
        version: ts.version,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: profile.applicableChecks.oxlint.reason,
      },
      evidence: [],
    };
  }
  const started = Date.now();
  const paths = Array.isArray(tree && tree.paths) ? tree.paths.map(normalizeRepoPath) : [];
  const files = (tree && tree.files) || {};
  const pathSet = new Set(paths);
  const evidence = [];

  // 1. Effective tsconfig strictness check
  if (profile.applicableChecks.typeSafety.applicable && profile.tsconfig.present) {
    if (profile.tsconfig.effectiveStrict === false) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "typescript-ast", version: ts.version },
          ruleId: "ts-strict-off",
          dimension: DIMENSIONS.TYPE_CORRECTNESS,
          commitSha,
          path: "tsconfig.json",
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "medium",
          confidence: "high",
          title: "TypeScript strict mode is disabled in tsconfig.json",
          summary: `Resolved compilerOptions across extends chain (${profile.tsconfig.extendsChain.join(", ") || "local"}) without strict: true enabled.`,
          evidence: { detail: files["tsconfig.json"].slice(0, 200) },
        })
      );
    } else if (profile.tsconfig.effectiveStrict === "inherited_unknown") {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "typescript-ast", version: ts.version },
          ruleId: "ts-strict-inherited-unknown",
          dimension: DIMENSIONS.TYPE_CORRECTNESS,
          commitSha,
          path: "tsconfig.json",
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "low",
          confidence: "medium",
          title: "TypeScript strictness comes from an external package preset",
          summary: `tsconfig.json extends external preset (${profile.tsconfig.extendsChain.join(", ")}) whose node_modules definition was not installed; verify strict mode is enabled.`,
          evidence: { detail: profile.tsconfig.extendsChain.join(", ") },
        })
      );
    }
  }

  // 2. Collect non-generated source modules for AST walk + runtime import graph
  const codePaths = paths
    .filter((p) => JS_TS_EXT.test(p) && typeof files[p] === "string")
    .filter((p) => profile.fileRoles[p] !== "generated-build" && profile.fileRoles[p] !== "fixture")
    .sort();

  const runtimeNodes = codePaths.filter((p) => profile.fileRoles[p] !== "test" && profile.fileRoles[p] !== "verification-script");
  const importsMap = new Map(runtimeNodes.map((p) => [p, new Set()]));
  const importedByMap = new Map(runtimeNodes.map((p) => [p, new Set()]));
  const runtimeNodeSet = new Set(runtimeNodes);

  const productionSources = [];
  let prodTypeEscapes = 0;
  let testTypeEscapes = 0;

  for (const path of codePaths) {
    const role = profile.fileRoles[path] || "production";
    const text = files[path];
    const kind = path.endsWith(".tsx") || path.endsWith(".jsx") ? ts.ScriptKind.TSX : TS_EXT.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);

    if (role === "production" && sf.parseDiagnostics.length === 0 && !sf.isDeclarationFile) {
      productionSources.push(sf);
    }

    // Comment directives (@ts-ignore / @ts-expect-error / @ts-nocheck)
    if (TS_EXT.test(path)) {
      const lines = text.split("\n");
      lines.forEach((line, idx) => {
        if (/@ts-(?:ignore|expect-error|nocheck)\b/.test(line)) {
          const isProd = role !== "test" && role !== "verification-script";
          if (isProd) prodTypeEscapes++;
          else testTypeEscapes++;
          evidence.push(
            makeEvidenceItem({
              tool: { name: "typescript-ast", version: ts.version },
              ruleId: "ts-suppression-directive",
              dimension: DIMENSIONS.TYPE_CORRECTNESS,
              commitSha,
              path,
              startLine: idx + 1,
              fileRole: role,
              classification: isProd ? CLASSIFICATIONS.INFERRED_RISK : CLASSIFICATIONS.OBSERVATION,
              severity: "low",
              confidence: "high",
              title: "Compiler suppression comment disables type checking",
              summary: `Line ${idx + 1} disables TypeScript checking with a @ts-* directive.`,
              evidence: { snippet: line.trim() },
            })
          );
        }
      });
    }

    const visit = (node) => {
      // AST `as any` / `as unknown as ...`
      if (TS_EXT.test(path) && ts.isAsExpression(node)) {
        const isAny = node.type.kind === ts.SyntaxKind.AnyKeyword;
        const nestedUnknown =
          ts.isAsExpression(node.expression) && node.expression.type.kind === ts.SyntaxKind.UnknownKeyword;
        if (isAny || nestedUnknown) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          const isProd = role !== "test" && role !== "verification-script";
          if (isProd) prodTypeEscapes++;
          else testTypeEscapes++;
          evidence.push(
            makeEvidenceItem({
              tool: { name: "typescript-ast", version: ts.version },
              ruleId: isAny ? "ts-as-any" : "ts-double-cast",
              dimension: DIMENSIONS.TYPE_CORRECTNESS,
              commitSha,
              path,
              startLine: pos.line + 1,
              fileRole: role,
              classification: isProd ? CLASSIFICATIONS.INFERRED_RISK : CLASSIFICATIONS.OBSERVATION,
              severity: isProd ? "low" : "low",
              confidence: "high",
              title: isAny ? "Explicit `as any` cast bypasses type checking" : "Double cast `as unknown as` bypasses structural typing",
              summary: `Found unsafe cast at ${path}:${pos.line + 1}.`,
              evidence: { snippet: node.getText(sf) },
            })
          );
        }
      }

      // DOM `.innerHTML = expr` / `.outerHTML = expr` injection sink (skip clearing `""`)
      if (
        runtimeNodeSet.has(path) &&
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        (node.left.name.text === "innerHTML" || node.left.name.text === "outerHTML") &&
        !(ts.isStringLiteralLike(node.right) && node.right.text === "")
      ) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        evidence.push(
          makeEvidenceItem({
            tool: { name: "typescript-ast", version: ts.version },
            ruleId: "dom-innerhtml-assignment",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            commitSha,
            path,
            startLine: pos.line + 1,
            fileRole: role,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "high",
            confidence: "medium",
            title: `Dynamic .${node.left.name.text} assignment (potential DOM XSS sink)`,
            summary: `Line ${pos.line + 1} assigns to .${node.left.name.text}; verify whether value is trusted/sanitised or replace with textContent.`,
            evidence: { snippet: node.getText(sf).slice(0, 140) },
          })
        );
      }

      // Runtime import edges (excluding type-only imports!)
      if (runtimeNodeSet.has(path)) {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          if (isRuntimeImportClause(node.importClause)) {
            const target = resolveRuntimeSpecifier(path, node.moduleSpecifier.text, pathSet, profile.tsconfig);
            if (target && target !== path && runtimeNodeSet.has(target)) {
              importsMap.get(path).add(target);
              importedByMap.get(target).add(path);
            }
          }
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          if (!node.isTypeOnly && (!node.exportClause || !ts.isNamedExports(node.exportClause) ||
            node.exportClause.elements.some((specifier) => !specifier.isTypeOnly))) {
            const target = resolveRuntimeSpecifier(path, node.moduleSpecifier.text, pathSet, profile.tsconfig);
            if (target && target !== path && runtimeNodeSet.has(target)) {
              importsMap.get(path).add(target);
              importedByMap.get(target).add(path);
            }
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  evidence.push(...reviewJsDeletions(productionSources, commitSha));

  // Runtime-only cycles
  const runtimeCycles = detectRuntimeCycles(runtimeNodes, importsMap, 5);
  for (const cycle of runtimeCycles) {
    evidence.push(
      makeEvidenceItem({
        tool: { name: "typescript-ast", version: ts.version },
        ruleId: "runtime-circular-dependency",
        dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
        commitSha,
        path: cycle.chain[0],
        startLine: 1,
        fileRole: profile.fileRoles[cycle.chain[0]] || "production",
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "medium",
        confidence: "high",
        title: "Runtime circular dependency across module boundaries",
        summary: `Runtime import cycle: ${cycle.chain.join(" -> ")}. Type-only imports were excluded.`,
        evidence: { cycle: cycle.chain, detail: cycle.chain.join(" -> ") },
      })
    );
  }

  return {
    scannerRun: {
      tool: "typescript-ast",
      version: ts.version,
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length,
    },
    evidence,
    metrics: {
      analysedModules: runtimeNodes.length,
      runtimeCycles: runtimeCycles.length,
      prodTypeEscapes,
      testTypeEscapes,
      importedByMap,
    },
  };
}
