/* Engineering verification and type-integrity analysis for the paid report.
 *
 * Evaluates CI gates, pre-commit hooks, test-surface coverage against critical
 * paths, test-mock coupling, TypeScript strictness flags, production vs test
 * type escapes, and repository documentation readiness.
 */

import { safeJSONC } from "../analysis.js";

const TEST_PATH =
  /(^|\/)(?:__tests__|tests?|spec|fixtures)\/|\.(?:test|spec)\.[^./]+$|(^|\/)(?:test_[^/]+\.py|[^/]*_test\.(?:py|go|rb|rs))$/i;
const BUILD_SEGMENTS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  "coverage",
  "vendor",
  ".cloudflare",
  ".wrangler",
  ".vercel",
  ".netlify",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".turbo",
]);
const TS_EXT = /\.(?:ts|tsx|mts|cts)$/i;
const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|go|php|java|kt|swift|cs|rs)$/i;

const CRITICAL_DOMAIN_PATH = /(?:^|\/)(?:auth|login|session|billing|checkout|payment|stripe|webhook|order|fulfil|db|database|store|api|server|middleware|security)(?:[./_-]|$)/i;

function isTestPath(path) {
  return TEST_PATH.test(path);
}

function isProductionSource(path) {
  if (!SOURCE_EXT.test(path) || isTestPath(path)) return false;
  return !path.toLowerCase().split("/").some((seg) => BUILD_SEGMENTS.has(seg));
}

function stripCommentsAndStrings(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``")
    .replace(/"(?:\\[\s\S]|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\[\s\S]|[^'\\\n])*'/g, "''");
}

function countRegex(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}

function baseSlug(path) {
  const file = path.split("/").pop() || "";
  return file.replace(/\.(?:test|spec)\.[^.]+$/i, "").replace(/\.[^.]+$/, "").toLowerCase();
}

function detectFrameworks(pkg, testEntries) {
  const found = new Set();
  const deps = {
    ...(pkg && pkg.dependencies),
    ...(pkg && pkg.devDependencies),
  };
  if (deps.vitest) found.add("Vitest");
  if (deps.jest || deps["ts-jest"]) found.add("Jest");
  if (deps["@playwright/test"] || deps.playwright) found.add("Playwright");
  if (deps.cypress) found.add("Cypress");
  if (deps.mocha) found.add("Mocha");

  const scriptText = pkg && pkg.scripts ? Object.values(pkg.scripts).join(" ") : "";
  if (/\bnode\s+--test\b/.test(scriptText)) found.add("Node test runner");
  if (/\bpytest\b/.test(scriptText)) found.add("pytest");

  for (const [, text] of testEntries) {
    if (/\bfrom\s+['"]vitest['"]/.test(text)) found.add("Vitest");
    if (/\bfrom\s+['"]node:test['"]/.test(text)) found.add("Node test runner");
    if (/\bjest\.mock\b|\bfrom\s+['"]@jest\/globals['"]/.test(text)) found.add("Jest");
  }
  return [...found].sort();
}

/**
 * @param {{paths?: string[], files?: Record<string, string>}} tree
 */
export function analyseQuality(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = (tree && tree.files) || {};

  const pkgText = typeof files["package.json"] === "string" ? files["package.json"] : null;
  const pkg = pkgText ? safeJSONC(pkgText) : null;
  const scripts = (pkg && pkg.scripts && typeof pkg.scripts === "object") ? pkg.scripts : {};

  /* 1. CI and pre-commit gates ------------------------------------- */
  const workflowFiles = paths
    .filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(p))
    .sort();
  const workflowTexts = workflowFiles
    .map((p) => [p, typeof files[p] === "string" ? files[p] : ""])
    .filter(([, text]) => text.length > 0);

  const combinedWorkflow = workflowTexts.map(([, text]) => text).join("\n");
  // Resolve npm/pnpm/yarn/bun scripts invoked from CI workflows so checks like `npm run check`
  // map through to `package.json` scripts (e.g. `"check": "tsc --noEmit"` or `"astro check"`).
  const invokedScripts = [];
  for (const m of combinedWorkflow.matchAll(/\b(?:npm\s+run|pnpm(?:\s+run)?|yarn(?:\s+run)?|bun(?:\s+run)?)\s+([a-zA-Z0-9:_-]+)/gi)) {
    const body = scripts[m[1]];
    if (typeof body === "string") invokedScripts.push(body);
  }
  const effectiveCiCommands = `${combinedWorkflow}\n${invokedScripts.join("\n")}`;

  const testScript = typeof scripts.test === "string" ? scripts.test : "";
  const hasRealTestScript = !!testScript && !/no test specified|^echo\b.*\bno test\b/i.test(testScript);

  const runsTests =
    /\b(?:npm\s+(?:test|run\s+test)|pnpm\s+test|yarn\s+test|bun\s+test|vitest|jest|pytest|go\s+test|cargo\s+test|node\s+--test)\b/i.test(effectiveCiCommands);
  const runsTypecheck =
    /\b(?:tsc\b|typecheck|type-check|check-types|svelte-check|vue-tsc|astro\s+check)\b/i.test(effectiveCiCommands);
  const runsLint =
    /\b(?:eslint|biome|oxlint|ruff|flake8|npm\s+run\s+lint|pnpm\s+lint|yarn\s+lint)\b/i.test(effectiveCiCommands);
  const usesLockedInstall =
    /\b(?:npm\s+ci|pnpm\s+install\s+--frozen-lockfile|yarn\s+--frozen-lockfile|bun\s+install\s+--frozen-lockfile)\b/i.test(combinedWorkflow);

  const hasPreCommit =
    paths.some((p) => /^\.husky\//i.test(p) || p === ".pre-commit-config.yaml") ||
    !!(pkg && (pkg["lint-staged"] || (pkg.devDependencies && pkg.devDependencies.husky)));

  const hasTypeScript =
    paths.some((p) => TS_EXT.test(p) && isProductionSource(p)) || typeof files["tsconfig.json"] === "string";

  const ciGates = {
    hasWorkflows: workflowFiles.length > 0,
    workflowFiles,
    hasRealTestScript,
    hasTypecheckScript: Object.entries(scripts).some(
      ([k, v]) => /typecheck|type-check|check-types/i.test(k) || (typeof v === "string" && /\b(?:tsc|astro\s+check|svelte-check|vue-tsc)\b/.test(v))
    ),
    runsTests,
    runsTypecheck,
    runsLint,
    usesLockedInstall,
    hasPreCommit,
    hasTypeScript,
  };

  /* 2. Test surface and mock coupling ------------------------------ */
  const testEntries = paths
    .filter((p) => isTestPath(p) && typeof files[p] === "string")
    .map((p) => [p, files[p]]);
  const allTestText = testEntries.map(([, t]) => t).join("\n");
  const testSlugSet = new Set(paths.filter(isTestPath).map(baseSlug));

  const prodSources = paths.filter(isProductionSource).sort();
  const untestedCritical = prodSources
    .filter((p) => CRITICAL_DOMAIN_PATH.test(p))
    .filter((p) => {
      const slug = baseSlug(p);
      if (testSlugSet.has(slug)) return false;
      // Also check whether any test file imports or mentions the module slug.
      return !testEntries.some(([, text]) => text.includes(`/${slug}`) || text.includes(`'${slug}'`) || text.includes(`"${slug}"`));
    })
    .slice(0, 8);

  const mockCallCount = countRegex(
    allTestText,
    /\b(?:vi|jest)\.(?:mock|spyOn|fn)\b|\.mockImplementation\b|\.mockReturnValue\b/g
  );
  const testTypeCasts = countRegex(
    testEntries.map(([, t]) => stripCommentsAndStrings(t)).join("\n"),
    /\bas\s+(?!const\b)[A-Za-z_$][A-Za-z0-9_$<>\[\]|& ]*/g
  );

  const testSurface = {
    frameworks: detectFrameworks(pkg, testEntries),
    testFileCount: paths.filter(isTestPath).length,
    untestedCritical,
    mockCallCount,
    mockCouplingHigh: testEntries.length > 0 && mockCallCount >= Math.max(8, testEntries.length * 4),
    testTypeCasts,
  };

  /* 3. Type integrity (production vs tests) ------------------------ */
  const tsconfigRaw = typeof files["tsconfig.json"] === "string" ? safeJSONC(files["tsconfig.json"]) : null;
  const compiler = (tsconfigRaw && tsconfigRaw.compilerOptions && typeof tsconfigRaw.compilerOptions === "object")
    ? tsconfigRaw.compilerOptions
    : null;

  const tsProdEntries = Object.entries(files)
    .filter(([p, t]) => TS_EXT.test(p) && isProductionSource(p) && typeof t === "string");
  const tsTestEntries = Object.entries(files)
    .filter(([p, t]) => TS_EXT.test(p) && isTestPath(p) && typeof t === "string");

  function countTypeEscapes(entries) {
    let suppressions = 0;
    let asAny = 0;
    let colonAny = 0;
    let doubleCast = 0;
    let nonNull = 0;
    const perFile = [];

    for (const [path, raw] of entries) {
      const stripped = stripCommentsAndStrings(raw);
      const s = countRegex(raw, /@ts-(?:ignore|expect-error|nocheck)\b/g);
      const a = countRegex(stripped, /\bas\s+any\b/g);
      const c = countRegex(stripped, /:\s*any\b/g);
      const d = countRegex(stripped, /\bas\s+unknown\s+as\b/g);
      const n = countRegex(stripped, /[A-Za-z0-9_)\]]!\.[A-Za-z_$]/g);
      suppressions += s;
      asAny += a;
      colonAny += c;
      doubleCast += d;
      nonNull += n;
      const total = s + a + c + d;
      if (total > 0) perFile.push({ path, count: total });
    }

    perFile.sort((x, y) => y.count - x.count || (x.path < y.path ? -1 : 1));
    return {
      suppressions,
      asAny,
      colonAny,
      doubleCast,
      nonNull,
      totalEscapes: suppressions + asAny + colonAny + doubleCast,
      topFiles: perFile.slice(0, 5),
    };
  }

  const typeIntegrity = {
    tsconfigPresent: !!tsconfigRaw,
    strict: !!(compiler && compiler.strict === true),
    noUncheckedIndexedAccess: !!(compiler && compiler.noUncheckedIndexedAccess === true),
    noImplicitAny: !!(compiler && (compiler.noImplicitAny === true || (compiler.strict === true && compiler.noImplicitAny !== false))),
    strictNullChecks: !!(compiler && (compiler.strictNullChecks === true || (compiler.strict === true && compiler.strictNullChecks !== false))),
    production: countTypeEscapes(tsProdEntries),
    tests: countTypeEscapes(tsTestEntries),
  };

  /* 4. Maintainability and agent readiness ------------------------- */
  const hasPath = (re) => paths.some((p) => re.test(p));
  const agentReadiness = {
    hasReadme: hasPath(/^readme(?:\.[^/]+)?$/i),
    hasGlossary: hasPath(/(?:^|\/)GLOSSARY(?:-MAP)?\.md$/i),
    hasAdrs: hasPath(/(?:^|\/)(?:docs\/adr|adr)\//i),
    hasAgentDocs: hasPath(/^(?:AGENTS|CLAUDE)\.md$/i),
    hasEnvExample: hasPath(/^\.env\.(?:example|sample|template)$/i),
    hasGitignore: hasPath(/^\.gitignore$/),
  };

  const limitations = [
    "CI checks inspect .github/workflows YAML text only; external CI systems (Buildkite, GitLab CI, CircleCI) are not checked.",
    "Critical-path test matching uses filenames and direct relative imports; end-to-end tests hitting HTTP routes may cover modules indirectly.",
  ];

  return {
    ciGates,
    testSurface,
    typeIntegrity,
    agentReadiness,
    limitations,
  };
}
