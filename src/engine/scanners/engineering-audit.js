/* Deterministic engineering quality audit (unused dependencies, unused internal exports, shallow wrappers).
 *
 * Uses static AST/text reference checking with conservative false-positive guards
 * so intentional public interfaces, framework entrypoints, and build plugins are
 * never flagged as dead code.
 */

import ts from "typescript";
import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";

const IGNORED_DEPS = new Set([
  "react-dom",
  "next",
  "astro",
  "vite",
  "svelte",
  "vue",
  "nuxt",
  "tailwindcss",
  "postcss",
  "autoprefixer",
  "typescript",
  "wrangler",
  "tsx",
  "ts-node",
  "prisma",
  "drizzle-kit",
  "esbuild",
  "rollup",
  "webpack",
  "parcel",
  "sharp",
  "dotenv",
]);

const IGNORED_DEP_PREFIXES = ["@types/", "@astrojs/", "@sveltejs/", "@tailwindcss/", "@vitejs/", "@vitejs-plugin/", "@cloudflare/", "@vercel/", "@netlify/", "eslint-", "prettier-"];

const FRAMEWORK_HOOK_EXPORTS = new Set([
  "default",
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "ALL",
  "loader",
  "action",
  "metadata",
  "generateMetadata",
  "generateStaticParams",
  "onRequest",
  "fetch",
  "scheduled",
  "queue",
  "prerender",
  "getStaticPaths",
  "middleware",
]);

const JS_TS_RE = /\.(?:[cm]?[jt]sx?)$/i;

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function escapeRe(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findUnusedDependencies({ files, profile, commitSha }) {
  const pkgText = files["package.json"];
  if (typeof pkgText !== "string") return [];
  const pkg = safeJson(pkgText);
  if (!pkg || !pkg.dependencies || typeof pkg.dependencies !== "object") return [];

  const deps = Object.keys(pkg.dependencies);
  if (deps.length === 0) return [];

  const scriptsText = JSON.stringify(pkg.scripts || {});
  const searchCorpus = Object.entries(files)
    .filter(([p]) => {
      const role = profile.fileRoles[p];
      return p !== "package.json" && p !== "package-lock.json" && p !== "pnpm-lock.yaml" && p !== "yarn.lock" && role !== "generated-build" && role !== "fixture";
    })
    .map(([, content]) => (typeof content === "string" ? content : ""))
    .join("\n");

  const unused = [];
  for (const dep of deps) {
    if (IGNORED_DEPS.has(dep) || IGNORED_DEP_PREFIXES.some((pre) => dep.startsWith(pre))) continue;
    const escaped = escapeRe(dep);
    const importRe = new RegExp(`(?:['"\`]${escaped}(?:/[^'"\`]*)?['"\`]|\\b${escaped}\\b)`, "i");
    if (importRe.test(scriptsText) || importRe.test(searchCorpus)) continue;
    unused.push(dep);
  }

  if (unused.length === 0) return [];
  return [
    makeEvidenceItem({
      tool: { name: "engineering-audit", version: "4.0.0" },
      ruleId: "unused-dependency",
      dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
      commitSha,
      path: "package.json",
      startLine: 1,
      fileRole: "production",
      classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
      severity: "low",
      confidence: "medium",
      title: `${unused.length} declared production dependenc${unused.length === 1 ? "y has" : "ies have"} no static imports`,
      summary: `Declared in package.json dependencies with no matching static import or script reference: ${unused.slice(0, 8).join(", ")}.`,
      evidence: {
        deletion: `Verify whether ${unused.slice(0, 6).join(", ")} are loaded dynamically or via framework config. Remove unused packages and regenerate the lockfile.`,
        consequence: "Unused runtime dependencies increase install size, build time, and future security patch surface.",
        recommendedAction: `Confirm ${unused.slice(0, 6).join(", ")} are not resolved dynamically or by plugins, then uninstall unused packages.`,
        verificationCriteria: [
          "Search dynamic imports and framework config files for each package name.",
          "Application builds and passes all tests after removing unused dependencies.",
        ],
        related: unused.slice(0, 6).map((name) => ({ path: "package.json", name })),
      },
    }),
  ];
}

function findUnusedInternalExports({ tree, profile, commitSha }) {
  if (tree?.truncated) return [];
  if (profile.applicationType === "developer-library-cli") return [];

  const files = (tree && tree.files) || {};
  const pkg = typeof files["package.json"] === "string" ? safeJson(files["package.json"]) : null;
  if (pkg && (pkg.exports || pkg.bin || (pkg.main && !pkg.private))) return [];

  const allEntries = Object.entries(files).filter(([p, txt]) => {
    if (typeof txt !== "string") return false;
    const role = profile.fileRoles[p];
    return role !== "generated-build" && role !== "fixture";
  });

  const candidateFiles = allEntries.filter(([p]) => {
    if (!JS_TS_RE.test(p) || /\.d\.ts$/i.test(p)) return false;
    if (profile.fileRoles[p] !== "production") return false;
    if (!/^src\//i.test(p)) return false;
    const base = p.split("/").pop() || "";
    if (/^(?:index|main|app|server|worker|types|constants|schema|config)\./i.test(base)) return false;
    if (/(?:^|\/)(?:pages|routes|app)\//i.test(p)) return false;
    return true;
  });

  const findings = [];
  for (const [path, text] of candidateFiles) {
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    if (sf.parseDiagnostics.length > 0) continue;

    const exportedNames = [];
    for (const stmt of sf.statements) {
      const hasExport = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const isDefault = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (!hasExport || isDefault) continue;

      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        exportedNames.push({ name: stmt.name.text, line: sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1 });
      } else if (ts.isClassDeclaration(stmt) && stmt.name) {
        exportedNames.push({ name: stmt.name.text, line: sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1 });
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            exportedNames.push({ name: decl.name.text, line: sf.getLineAndCharacterOfPosition(decl.getStart(sf)).line + 1 });
          }
        }
      }
    }

    const deadInModule = [];
    for (const exp of exportedNames) {
      if (FRAMEWORK_HOOK_EXPORTS.has(exp.name) || exp.name.length < 3) continue;
      const re = new RegExp(`\\b${escapeRe(exp.name)}\\b`);
      const usedElsewhere = allEntries.some(([otherPath, otherText]) => otherPath !== path && re.test(otherText));
      if (!usedElsewhere) {
        deadInModule.push(exp);
      }
    }

    if (deadInModule.length > 0) {
      const names = deadInModule.map((d) => d.name);
      findings.push(
        makeEvidenceItem({
          tool: { name: "engineering-audit", version: "4.0.0" },
          ruleId: "unused-internal-export",
          dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
          commitSha,
          path,
          startLine: deadInModule[0].line,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "medium",
          title: `${deadInModule.length} internal export${deadInModule.length === 1 ? " is" : "s are"} unreferenced across the repository (${names.slice(0, 3).join(", ")})`,
          summary: `Exported symbol${names.length === 1 ? "" : "s"} ${names.slice(0, 5).join(", ")} in ${path} ${names.length === 1 ? "has" : "have"} no static references in other source or test files.`,
          evidence: {
            deletion: `Confirm nothing calls ${names.slice(0, 4).join(", ")} dynamically or externally, then unexport or remove unused helpers.`,
            proof: "source",
            consequence: "Unreferenced exports bloat module surfaces and make it harder for developers and agents to identify active code.",
            recommendedAction: `Verify no dynamic imports or external consumers use ${names.slice(0, 4).join(", ")}, then unexport or remove dead helpers.`,
            verificationCriteria: [
              "TypeScript compilation and full test suite pass after unexporting or deleting unused symbols.",
            ],
            related: deadInModule.slice(1, 5).map((d) => ({ path, startLine: d.line })),
          },
        })
      );
    }
  }
  return findings.slice(0, 8);
}

function findShallowWrappers({ architecture, profile, commitSha }) {
  if (!architecture || !Array.isArray(architecture.shallowModules)) return [];
  const candidates = architecture.shallowModules.filter((m) => {
    if (profile.fileRoles[m.path] !== "production") return false;
    const base = m.path.split("/").pop() || "";
    if (/^(?:index|types|constants|schema)\./i.test(base)) return false;
    if (/(?:adapter|client|gateway|store|storage|db|config|env|service)/i.test(m.path)) return false;
    return m.reexportsFrom && m.reexportsFrom.length === 1 && m.lines <= 15;
  });

  if (candidates.length === 0) return [];
  return candidates.slice(0, 4).map((m) =>
    makeEvidenceItem({
      tool: { name: "engineering-audit", version: "4.0.0" },
      ruleId: "shallow-wrapper-module",
      dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      commitSha,
      path: m.path,
      startLine: 1,
      fileRole: "production",
      classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
      severity: "low",
      confidence: "medium",
      title: `Thin pass-through wrapper module at ${m.path}`,
      summary: `${m.path} (${m.lines} non-blank lines) only wraps or re-exports ${m.reexportsFrom[0]} without hiding substantial complexity.`,
      evidence: {
        deletion: `If ${m.path} is not a stable public seam, point its ${m.importedByCount} caller(s) directly to ${m.reexportsFrom[0]} and delete the wrapper.`,
        consequence: "Extra forwarding layers add indirection without reducing cognitive load.",
        recommendedAction: `Verify whether ${m.path} serves as an intentional compatibility boundary; if not, inline it into callers.`,
        verificationCriteria: ["Callers compile and existing tests pass after removing the forwarding layer."],
        related: [{ path: m.reexportsFrom[0] }],
      },
    })
  );
}

/**
 * Run pure static engineering audit for unused dependencies, unused internal exports,
 * and shallow pass-through wrapper modules.
 */
export function runEngineeringAudit({ tree, profile, architecture, commitSha = "default-branch" }) {
  const started = Date.now();
  const files = (tree && tree.files) || {};
  const evidence = [
    ...findUnusedDependencies({ files, profile, commitSha }),
    ...findUnusedInternalExports({ tree, profile, commitSha }),
    ...findShallowWrappers({ architecture, profile, commitSha }),
  ];

  return {
    scannerRun: {
      tool: "engineering-audit",
      version: "4.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length,
    },
    evidence,
  };
}
