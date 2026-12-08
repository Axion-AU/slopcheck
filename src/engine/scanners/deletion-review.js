import { fileURLToPath } from "node:url";
import ts from "typescript";
import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";
import { runProcess } from "./exec.js";

function finding({
  ruleId,
  commitSha,
  version,
  site,
  title,
  deletion,
  related,
  proof,
  tool = "typescript-ast",
  classification = CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
  severity = "low",
  consequence = null,
}) {
  return makeEvidenceItem({
    ...site,
    tool: { name: tool, version },
    ruleId,
    commitSha,
    dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
    classification,
    severity,
    confidence: "medium",
    title,
    summary: deletion,
    evidence: { deletion, related, proof, consequence },
  });
}

function location(node, file) {
  return {
    path: file.fileName,
    startLine: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
  };
}

function plainParameters(fn) {
  return fn.parameters.every((p) => ts.isIdentifier(p.name) && p.name.text !== "this" &&
    !p.initializer && !p.dotDotDotToken && !p.questionToken && !p.modifiers?.length);
}

function returnedExpression(fn) {
  const statement = fn.body?.statements[0];
  return fn.body?.statements.length === 1 && ts.isReturnStatement(statement) ? statement.expression : undefined;
}

function functionSymbols(file, checker) {
  const references = new Map();
  function visit(node) {
    if (ts.isIdentifier(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      if (symbol) {
        const uses = references.get(symbol) ?? [];
        uses.push(node);
        references.set(symbol, uses);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return references;
}

function forwardingFinding(fn, file, checker, references, symbol, commitSha) {
  if (fn.modifiers?.length || fn.asteriskToken || fn.type || fn.typeParameters?.length ||
      !plainParameters(fn) || ts.getJSDocTags(fn).length) return null;
  const returned = returnedExpression(fn);
  if (!returned || !ts.isCallExpression(returned) || returned.questionDotToken ||
      returned.typeArguments?.length || !ts.isIdentifier(returned.expression) ||
      returned.arguments.length !== fn.parameters.length) return null;

  const targetSymbol = checker.getSymbolAtLocation(returned.expression);
  const target = targetSymbol?.valueDeclaration;
  if (!target || target === fn || !ts.isFunctionDeclaration(target) ||
      !target.name || target.parent !== file || targetSymbol.declarations.length !== 1 ||
      !returned.arguments.every((arg, i) => ts.isIdentifier(arg) &&
        checker.getSymbolAtLocation(arg) === checker.getSymbolAtLocation(fn.parameters[i].name))) return null;

  if (!symbol) return null;
  const uses = (references.get(symbol) || []).filter((node) => node !== fn.name);
  if (!uses.length || uses.some((node) => !ts.isCallExpression(node.parent) ||
      node.parent.expression !== node || node.parent.questionDotToken || node.parent.arguments.length !== fn.parameters.length ||
      node.parent.arguments.some(ts.isSpreadElement) ||
      checker.getSymbolsInScope(node, ts.SymbolFlags.Value).find((candidate) => candidate.name === target.name.text) !== targetSymbol)) return null;

  return finding({
    ruleId: "redundant-forwarder",
    commitSha,
    version: ts.version,
    site: location(fn, file),
    title: `${fn.name.text} forwards directly to ${target.name.text}`,
    deletion: `Route the ${uses.length} direct call site(s) to ${target.name.text}. Verify the caller contract with existing tests before removing ${fn.name.text}.`,
    related: [location(target, file), ...uses.map((node) => location(node, file))].slice(0, 6),
  });
}

function implementationKey(fn, file, checker) {
  const expression = returnedExpression(fn);
  if (
    expression &&
    (ts.isCallExpression(expression) || ts.isObjectLiteralExpression(expression) || ts.isConditionalExpression(expression)) &&
    fn.parameters.length &&
    plainParameters(fn)
  ) {
    const params = fn.parameters.map((p) => checker.getSymbolAtLocation(p.name));
    const tokens = [];
    function visit(node) {
      const children = node.getChildren(file).filter((child) => child.kind !== ts.SyntaxKind.JSDocComment);
      if (children.length) {
        children.forEach(visit);
        return;
      }
      const parameter = ts.isIdentifier(node) ? params.indexOf(checker.getSymbolAtLocation(node)) : -1;
      tokens.push(parameter >= 0 ? [node.kind, parameter] : [node.kind, node.getText(file)]);
    }
    visit(expression);
    return JSON.stringify([fn.name.text, params.length, tokens]);
  }

  // Multi-statement pure helper functions (3-40 statements) across distinct files
  const stmts = fn.body?.statements;
  if (!stmts || stmts.length < 3 || stmts.length > 40 || !plainParameters(fn)) return null;
  const params = fn.parameters.map((p) => checker.getSymbolAtLocation(p.name));
  const tokens = [];
  function visitStmt(node) {
    const children = node.getChildren(file).filter((child) => child.kind !== ts.SyntaxKind.JSDocComment);
    if (children.length) {
      children.forEach(visitStmt);
      return;
    }
    const parameter = ts.isIdentifier(node) ? params.indexOf(checker.getSymbolAtLocation(node)) : -1;
    tokens.push(parameter >= 0 ? [node.kind, parameter] : [node.kind, node.getText(file)]);
  }
  for (const s of stmts) visitStmt(s);
  if (tokens.length < 18) return null;
  return JSON.stringify([fn.name.text, params.length, tokens]);
}

function detectObsoleteAndSilentBlocks(sources, copies, commitSha) {
  const extra = [];
  for (const file of sources.values()) {
    if (copies.has(file.fileName)) continue;
    function visit(node) {
      // Constant false branch: if (false) { ... }
      if (ts.isIfStatement(node) && node.expression.kind === ts.SyntaxKind.FalseKeyword) {
        extra.push(
          finding({
            ruleId: "obsolete-branch",
            commitSha,
            version: ts.version,
            site: location(node, file),
            title: "Unreachable if (false) branch left in source",
            deletion: "Remove the dead if (false) block or restore the intended feature flag.",
            related: [],
            consequence: "Dead branches mislead maintainers and coding agents about active application behavior.",
          })
        );
      }

      // Statements directly after unconditional return/throw in the same block
      if (ts.isBlock(node) && node.statements.length >= 2) {
        for (let i = 0; i < node.statements.length - 1; i++) {
          const st = node.statements[i];
          const next = node.statements[i + 1];
          if ((ts.isReturnStatement(st) || ts.isThrowStatement(st)) && !ts.isFunctionDeclaration(next)) {
            extra.push(
              finding({
                ruleId: "obsolete-branch",
                commitSha,
                version: ts.version,
                site: location(next, file),
                title: "Unreachable statement after return or throw",
                deletion: "Remove unreachable statements after return/throw once verified dead.",
                related: [location(st, file)],
                consequence: "Unreachable code suggests an incomplete edit or broken control flow.",
              })
            );
            break;
          }
        }
      }

      // Empty catch (e) {} block with no comment, logging, or fallback
      if (ts.isCatchClause(node) && node.block.statements.length === 0) {
        const blockText = node.block.getText(file);
        const hasComment = /\/\/|\/\*/.test(blockText);
        if (!hasComment) {
          extra.push(
            finding({
              ruleId: "silent-catch-block",
              commitSha,
              version: ts.version,
              site: location(node, file),
              title: "Empty catch block silently discards errors",
              deletion: "Log or handle the error explicitly, or add an explanatory comment if ignoring it is intentional.",
              related: [],
              classification: CLASSIFICATIONS.INFERRED_RISK,
              severity: "medium",
              consequence: "Silent catch blocks hide real failures during debugging and mask broken user flows.",
            })
          );
        }
      }

      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return extra;
}

function detectMultipleSourcesOfTruth(sources, copies, commitSha) {
  const tables = new Map();
  for (const file of sources.values()) {
    if (copies.has(file.fileName)) continue;
    function visit(node) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        ts.isArrayLiteralExpression(node.initializer) &&
        node.initializer.elements.length >= 4 &&
        node.initializer.elements.every((el) => ts.isStringLiteralLike(el))
      ) {
        const vals = node.initializer.elements.map((el) => el.text).sort();
        const key = JSON.stringify(vals);
        const list = tables.get(key) || [];
        list.push({ site: location(node, file), name: node.name.text });
        tables.set(key, list);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }

  const findings = [];
  for (const [key, entries] of tables) {
    const distinctFiles = new Set(entries.map((e) => e.site.path));
    if (distinctFiles.size < 2) continue;
    const vals = JSON.parse(key);
    findings.push(
      finding({
        ruleId: "multiple-sources-of-truth",
        commitSha,
        version: ts.version,
        site: entries[0].site,
        title: `Constant list (${entries[0].name}) duplicated across ${distinctFiles.size} files`,
        deletion: `Share one canonical constant for [${vals.slice(0, 4).join(", ")}${vals.length > 4 ? ", ..." : ""}] instead of maintaining copies across files.`,
        related: entries.slice(1, 6).map((e) => e.site),
        consequence: "Updating one copy without updating the others causes subtle mismatches across screens or rules.",
      })
    );
  }
  return findings;
}

function repeatedSearchFields(sources, checker, copies, commitSha) {
  const lists = new Map();
  for (const file of sources.values()) {
    if (copies.has(file.fileName)) continue;
    function visit(node) {
      if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
          node.name.text === "$or" && ts.isArrayLiteralExpression(node.initializer) &&
          node.initializer.elements.length >= 4) {
        const properties = node.initializer.elements.map((entry) =>
          ts.isObjectLiteralExpression(entry) && entry.properties.length === 1 ? entry.properties[0] : null);
        const fields = properties.map((property) => property && ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
          ts.isIdentifier(property.initializer) ? property.name.text : null);
        if (fields.every(Boolean) && new Set(fields).size === fields.length) {
          const values = properties.map((property) => checker.getSymbolAtLocation(property.initializer));
          if (values[0] && values.every((value) => value === values[0])) {
            const key = JSON.stringify([...fields].sort());
            const sites = lists.get(key) || [];
            sites.push(location(node, file));
            lists.set(key, sites);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return [...lists].filter(([, sites]) => new Set(sites.map((site) => site.path)).size > 1)
    .map(([key, sites]) => finding({
      ruleId: "repeated-search-fields",
      commitSha,
      version: ts.version,
      site: sites[0],
      title: "Searches repeat the same field list",
      deletion: `Both paths search ${JSON.parse(key).join(", ")}. Share the list if both searches should cover the same fields. Keep each path's visibility and permissions checks where they are.`,
      related: sites.slice(1, 7),
    }));
}

function generatedCopies(sources, checker) {
  const produced = new Map();
  for (const file of sources.values()) {
    const copySymbols = new Set();
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
          !["node:fs/promises", "fs/promises"].includes(statement.moduleSpecifier.text)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const item of bindings.elements) {
        if ((item.propertyName || item.name).text === "copyFile") copySymbols.add(checker.getSymbolAtLocation(item.name));
      }
    }
    if (!copySymbols.size) continue;
    for (const statement of file.statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isAwaitExpression(statement.expression)) continue;
      const call = statement.expression.expression;
      if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) ||
          !copySymbols.has(checker.getSymbolAtLocation(call.expression))) continue;
      const [from, to] = call.arguments;
      if (!from || !to || !ts.isStringLiteralLike(from) || !ts.isStringLiteralLike(to)) continue;
      const input = sources.get(from.text.replace(/^\.\//, ""));
      const output = sources.get(to.text.replace(/^\.\//, ""));
      if (input && output && input !== output && input.text === output.text) {
        produced.set(output.fileName, { input: input.fileName, site: location(statement, file) });
      }
    }
  }
  return produced;
}

/** Identify reviewable simplifications in parsed JS/TS modules without loading project dependencies. */
export function reviewJsDeletions(sourceFiles, commitSha) {
  const sources = new Map(sourceFiles.filter(ts.isExternalModule).map((file) => [file.fileName, file]));
  if (!sources.size) return [];
  const program = ts.createProgram([...sources.keys()], { allowJs: true, noLib: true, noResolve: true }, {
    getSourceFile: (path) => sources.get(path),
    getDefaultLibFileName: () => "",
    writeFile() {},
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: (path) => sources.has(path),
    readFile: (path) => sources.get(path)?.text,
    getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  });
  const checker = program.getTypeChecker();
  const matches = new Map();
  const copies = generatedCopies(sources, checker);
  const evidence = [];

  for (const [path, { input, site }] of copies) {
    evidence.push(makeEvidenceItem({
      tool: { name: "typescript-ast", version: ts.version },
      ruleId: "generated-source-copy",
      dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      commitSha,
      ...site,
      classification: CLASSIFICATIONS.OBSERVATION,
      severity: "low",
      confidence: "high",
      title: "A build script copies one source module for delivery",
      summary: `The copy at ${path} matches ${input}. Keep edits in ${input} and regenerate the copy.`,
      evidence: { related: [{ path: input }, { path }] },
    }));
  }

  for (const file of sources.values()) {
    if (copies.has(file.fileName)) continue;
    const functions = file.statements.filter((node) => ts.isFunctionDeclaration(node) && node.name && node.body);
    if (!functions.length || !checker.getSymbolAtLocation(file)) continue;
    const references = functionSymbols(file, checker);
    const exported = new Set(checker.getExportsOfModule(checker.getSymbolAtLocation(file))
      .map((symbol) => symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol));
    for (const fn of functions) {
      const binding = checker.getSymbolAtLocation(fn.name);
      const local = binding && binding.declarations.length === 1 && !exported.has(binding) ? binding : null;
      if (local && references.get(local)?.length === 1 &&
          !/\beval\b/.test(file.text) && !fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)) {
        evidence.push(finding({
          ruleId: "unused-private-function",
          commitSha,
          version: ts.version,
          site: location(fn, file),
          title: `No use found for private function ${fn.name.text}`,
          deletion: `Remove ${fn.name.text} if no build step refers to its name outside the source. Run the existing checks after removal.`,
          related: [],
          proof: "source",
        }));
        continue;
      }
      const forwarder = forwardingFinding(fn, file, checker, references, local, commitSha);
      if (forwarder) {
        evidence.push(forwarder);
        continue;
      }
      const key = implementationKey(fn, file, checker);
      if (!key) continue;
      const sites = matches.get(key) ?? [];
      sites.push(location(fn, file));
      matches.set(key, sites);
    }
  }

  for (const [key, sites] of matches) {
    if (new Set(sites.map((site) => site.path)).size < 2) continue;
    const [name] = JSON.parse(key);
    evidence.push(finding({
      ruleId: "duplicate-implementation",
      commitSha,
      version: ts.version,
      site: sites[0],
      title: `${name} has matching implementations`,
      deletion: "Compare callers and input contracts. If both implementations own the same rule, keep it in one place and retain tests for both calling paths. Keep independent policies separate.",
      related: sites.slice(1, 7),
    }));
  }
  return [
    ...evidence,
    ...repeatedSearchFields(sources, checker, copies, commitSha),
    ...detectObsoleteAndSilentBlocks(sources, copies, commitSha),
    ...detectMultipleSourcesOfTruth(sources, copies, commitSha),
  ];
}

/** Read Python syntax trees with the standard library, without importing repository modules. */
export async function reviewPythonDeletions({ tree, workDir, profile, commitSha }) {
  const paths = Object.keys(tree.files).filter((path) => path.endsWith(".py") && profile.fileRoles[path] === "production");
  if (!paths.length) return null;
  const scannerRun = { tool: "python-deletion-review", version: null, findingsCount: 0 };
  const script = fileURLToPath(new URL("./python-deletion-review.py", import.meta.url));
  const result = await runProcess("python3", ["-I", "-S", script, workDir], { timeoutMs: 10000 });
  scannerRun.durationMs = result.durationMs;
  if (!result.ok) {
    scannerRun.status = result.enoent ? SCANNER_STATUS.UNAVAILABLE : SCANNER_STATUS.FAILED;
    scannerRun.error = result.enoent ? "Python 3 is unavailable" : "Python syntax review did not complete";
    return { scannerRun, evidence: [] };
  }
  const { version, candidates, skipped } = JSON.parse(result.stdout);
  const eligible = new Set(paths);
  const evidence = candidates.filter(({ path }) => eligible.has(path)).map(({ kind, path, line, nextLine, name, related }) => {
    if (kind === "overwritten-result") {
      return finding({
        ruleId: kind,
        commitSha,
        version,
        tool: "python-deletion-review",
        site: { path, startLine: line },
        title: `The first result assigned to ${name} is discarded`,
        deletion:
          "Check whether the first call provides validation or side effects. If the next call is sufficient, remove the first call and keep any required error handling.",
        related: [{ path, startLine: nextLine }],
      });
    }
    if (kind === "unused-private-function") {
      return finding({
        ruleId: kind,
        commitSha,
        version,
        tool: "python-deletion-review",
        site: { path, startLine: line },
        title: `No use found for private helper ${name}`,
        deletion: `Remove ${name} if no dynamic getattr or test runner invokes it directly. Run existing tests after removal.`,
        related: [],
        proof: "source",
      });
    }
    if (kind === "duplicate-implementation") {
      return finding({
        ruleId: kind,
        commitSha,
        version,
        tool: "python-deletion-review",
        site: { path, startLine: line },
        title: `${name} has matching Python implementations`,
        deletion: "Consolidate duplicate helper functions into one shared module if both callers share the same domain rule.",
        related: Array.isArray(related) ? related : [],
      });
    }
    if (kind === "silent-catch-block") {
      return finding({
        ruleId: kind,
        commitSha,
        version,
        tool: "python-deletion-review",
        site: { path, startLine: line },
        title: `Silent exception handler (${name}: pass)`,
        deletion: "Catch the specific expected exception and log or return a clear failure instead of silently ignoring all errors.",
        related: [],
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        consequence: "Swallowing unexpected exceptions masks real failures and makes debugging difficult.",
      });
    }
    return finding({
      ruleId: kind,
      commitSha,
      version,
      tool: "python-deletion-review",
      site: { path, startLine: line },
      title: `${name} only calls the inherited method`,
      deletion:
        "Check the base method contract and callers. Remove the override if no caller depends on the subclass explicitly defining it. Verify the class behavior through its public interface.",
      related: [],
    });
  });
  scannerRun.version = version;
  scannerRun.findingsCount = evidence.length;
  scannerRun.status = skipped.some((path) => eligible.has(path)) ? SCANNER_STATUS.PARTIAL : SCANNER_STATUS.OK;
  if (scannerRun.status === SCANNER_STATUS.PARTIAL) scannerRun.reason = "Some Python files could not be parsed";
  return { scannerRun, evidence };
}
