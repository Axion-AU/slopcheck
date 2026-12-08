/* Full-tree architecture and module-depth analysis for the paid report.
 *
 * Uses static import/export resolution and boundary pattern matching across
 * JS/TS modules to surface high-leverage deepening opportunities using clear
 * architectural terms: module, interface, depth, seam, adapter, leverage,
 * locality.
 */

const JS_TS_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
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
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function isAnalysableSource(path) {
  if (!JS_TS_EXT.test(path)) return false;
  if (TEST_PATH.test(path)) return false;
  const segments = path.toLowerCase().split("/");
  return !segments.some((seg) => BUILD_SEGMENTS.has(seg));
}

function isTestFile(path) {
  return JS_TS_EXT.test(path) && TEST_PATH.test(path);
}

function lineCount(text) {
  if (!text) return 0;
  const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
  return normalized ? normalized.split("\n").length : 0;
}

function nonBlankLineCount(text) {
  if (!text) return 0;
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

function dirname(path) {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

function normalizePath(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function resolveImport(fromPath, specifier, pathSet) {
  if (!specifier || !specifier.startsWith(".")) return null;
  const baseDir = dirname(fromPath);
  const raw = normalizePath(baseDir ? `${baseDir}/${specifier}` : specifier);
  const candidates = [raw];

  // Handle TypeScript ESM convention where source imports "./foo.js" for "./foo.ts".
  const strippedJs = raw.replace(/\.(?:mjs|cjs|jsx|js)$/i, "");
  if (strippedJs !== raw) {
    for (const ext of EXTENSIONS) candidates.push(`${strippedJs}${ext}`);
  }
  for (const ext of EXTENSIONS) candidates.push(`${raw}${ext}`);
  for (const ext of EXTENSIONS) candidates.push(`${raw}/index${ext}`);

  for (const candidate of candidates) {
    if (pathSet.has(candidate)) return candidate;
  }
  return null;
}

function extractSpecifiers(text) {
  const specs = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}

function countExports(text) {
  const esm = (text.match(/\bexport\s+(?:default|async|function|const|let|var|class|type|interface|\{|\*)/g) || []).length;
  const cjs = (text.match(/\b(?:module\.exports|exports\.[A-Za-z0-9_$]+)\s*=/g) || []).length;
  return esm + cjs;
}

function baseSlug(path) {
  const file = path.split("/").pop() || "";
  return file.replace(/\.(?:test|spec)\.[^.]+$/i, "").replace(/\.[^.]+$/, "").toLowerCase();
}

function detectCycles(nodes, importsMap, maxCycles = 5) {
  const sorted = [...nodes].sort();
  const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = done
  const stack = [];
  const seenKeys = new Set();
  const cycles = [];

  function canonicalCycle(rawCycle) {
    const body = rawCycle.slice(0, -1);
    let minIndex = 0;
    for (let i = 1; i < body.length; i++) {
      if (body[i] < body[minIndex]) minIndex = i;
    }
    const rotated = [...body.slice(minIndex), ...body.slice(0, minIndex)];
    return rotated.join(" -> ");
  }

  function dfs(node) {
    if (cycles.length >= maxCycles) return;
    state.set(node, 1);
    stack.push(node);

    const neighbors = [...(importsMap.get(node) || [])].sort();
    for (const next of neighbors) {
      if (cycles.length >= maxCycles) break;
      const st = state.get(next);
      if (st === 1) {
        const start = stack.indexOf(next);
        if (start !== -1) {
          const chain = [...stack.slice(start), next];
          const key = canonicalCycle(chain);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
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

  for (const node of sorted) {
    if (cycles.length >= maxCycles) break;
    if (!state.get(node)) dfs(node);
  }

  return cycles;
}

const SEAM_PATTERNS = [
  { kind: "Direct HTTP calls (fetch)", re: /\bfetch\s*\(/ },
  { kind: "Direct process.env reads", re: /\bprocess\.env\.[A-Z0-9_]+/ },
  { kind: "Direct SDK or DB client calls", re: /\b(?:new\s+Stripe\s*\(|createClient\s*\(|prisma\.[a-zA-Z0-9_]+|supabase\.[a-zA-Z0-9_]+)/ },
];

const ADAPTER_NAME = /(?:^|\/)(?:adapters?|clients?|gateways?|repositories|repos|store|storage|db|config|env|services?|api|lib\/(?:stripe|supabase|prisma|db|http))[^/]*$/i;
const SURFACE_NAME = /(?:^|\/)(?:app|pages|routes|components|views|screens|ui|handlers|controllers)\//i;

/**
 * Analyse full-tree module structure, depth, cycles and adapter seams.
 * @param {{paths?: string[], files?: Record<string, string>}} tree
 */
export function analyseArchitecture(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = (tree && tree.files) || {};
  const pathSet = new Set(paths);

  const sourceFiles = paths.filter((p) => isAnalysableSource(p) && typeof files[p] === "string").sort();
  const testFiles = paths.filter((p) => isTestFile(p) && typeof files[p] === "string").sort();

  const importsMap = new Map();
  const importedByMap = new Map();
  for (const path of sourceFiles) {
    importsMap.set(path, new Set());
    importedByMap.set(path, new Set());
  }

  let internalEdges = 0;
  for (const path of sourceFiles) {
    const specs = extractSpecifiers(files[path]);
    for (const spec of specs) {
      const target = resolveImport(path, spec, pathSet);
      if (target && target !== path && importsMap.has(target)) {
        if (!importsMap.get(path).has(target)) {
          importsMap.get(path).add(target);
          importedByMap.get(target).add(path);
          internalEdges++;
        }
      }
    }
  }

  const testedTargets = new Set();
  const testBasenames = new Set(testFiles.map(baseSlug));
  for (const tPath of testFiles) {
    for (const spec of extractSpecifiers(files[tPath])) {
      const resolved = resolveImport(tPath, spec, pathSet);
      if (resolved) testedTargets.add(resolved);
    }
  }

  const hasTestFor = (path) => testedTargets.has(path) || testBasenames.has(baseSlug(path));

  const hotspots = sourceFiles
    .map((path) => {
      const importers = [...importedByMap.get(path)].sort();
      return {
        path,
        importedByCount: importers.length,
        importers: importers.slice(0, 5),
        lines: lineCount(files[path]),
        hasTest: hasTestFor(path),
      };
    })
    .filter((item) => item.importedByCount >= 3)
    .sort((a, b) => b.importedByCount - a.importedByCount || (a.path < b.path ? -1 : 1))
    .slice(0, 6);

  const cycles = detectCycles(sourceFiles, importsMap, 5);

  const shallowModules = sourceFiles
    .filter((path) => {
      const base = path.split("/").pop() || "";
      if (/^(?:index|main|app|server|worker)\./i.test(base) && path.split("/").length <= 2) return false;
      const text = files[path];
      const nonBlank = nonBlankLineCount(text);
      if (nonBlank === 0 || nonBlank > 35) return false;
      const localImports = [...importsMap.get(path)];
      if (localImports.length === 0 || localImports.length > 2) return false;
      const exports = countExports(text);
      const reexports = /\bexport\s+(?:\*|\{[^}]+\})\s+from\s+['"]\./.test(text);
      return reexports || (exports > 0 && nonBlank <= 18);
    })
    .map((path) => ({
      path,
      lines: nonBlankLineCount(files[path]),
      reexportsFrom: [...importsMap.get(path)].sort(),
      importedByCount: importedByMap.get(path).size,
    }))
    .slice(0, 6);

  const largeModules = sourceFiles
    .map((path) => ({
      path,
      lines: lineCount(files[path]),
      importCount: importsMap.get(path).size,
      exportCount: countExports(files[path]),
      hasTest: hasTestFor(path),
    }))
    .filter((item) => item.lines >= 400)
    .sort((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1))
    .slice(0, 8);

  const seamLeaks = [];
  for (const pattern of SEAM_PATTERNS) {
    const matching = sourceFiles.filter((path) => {
      if (ADAPTER_NAME.test(path)) return false;
      return pattern.re.test(files[path]);
    });
    const surfaceCount = matching.filter((path) => SURFACE_NAME.test(path)).length;
    if (matching.length >= 3 || (surfaceCount >= 2 && matching.length >= 2)) {
      seamLeaks.push({
        kind: pattern.kind,
        files: matching.slice(0, 6),
        totalFiles: matching.length,
      });
    }
  }

  const deepeningCandidates = [];

  if (cycles.length > 0) {
    const first = cycles[0].chain;
    deepeningCandidates.push({
      id: "break-cycles",
      title: "Break circular module dependencies",
      strength: "Strong",
      files: [...new Set(first)],
      problem: `${cycles.length} circular import chain${cycles.length === 1 ? "" : "s"} found (for example ${first.join(" -> ")}). Circular dependencies couple modules across their seams and make isolated testing difficult.`,
      proposal: "Extract the shared types or pure rules into a lower-level leaf module so both callers import downward without a cycle.",
      testSurface: "Test the extracted leaf module directly through its pure interface, then verify both callers.",
      limitation: "Static import scan only; dynamic runtime dispatch or lazy imports may make a cycle harmless in execution.",
    });
  }

  const untestedHotspots = hotspots.filter((h) => !h.hasTest);
  if (untestedHotspots.length > 0) {
    const top = untestedHotspots[0];
    deepeningCandidates.push({
      id: "pin-hotspot-interface",
      title: `Add interface tests around high-fan-in module ${top.path}`,
      strength: "Strong",
      files: untestedHotspots.slice(0, 4).map((h) => h.path),
      problem: `${top.path} is imported by ${top.importedByCount} modules and has no matching test file. A regression at this seam breaks ${top.importedByCount} callers at once.`,
      proposal: "Pin the module interface with behaviour tests before refactoring callers. Keep assertions on inputs and outputs rather than internal helpers.",
      testSurface: `Call the public exports of ${top.path} directly with realistic edge-case inputs.`,
      limitation: "Test association checks import links and filename conventions; indirect integration tests may still cover this module.",
    });
  }

  for (const leak of seamLeaks) {
    deepeningCandidates.push({
      id: `isolate-seam-${seamLeaks.indexOf(leak) + 1}`,
      title: `Isolate ${leak.kind.toLowerCase()} behind one adapter seam`,
      strength: "Strong",
      files: leak.files,
      problem: `${leak.kind} appears directly in ${leak.totalFiles} non-adapter modules. Configuration, retries and error handling are spread across callers instead of having locality in one module.`,
      proposal: "Introduce one adapter module at a clean seam that hides the transport or environment lookup behind a small domain interface.",
      testSurface: "Test business callers with an in-memory adapter at the seam, and test the real adapter once in isolation.",
      limitation: "Pattern match on syntax; small scripts or intentionally standalone route files may not benefit from an adapter.",
    });
  }

  for (const big of largeModules.slice(0, 2)) {
    deepeningCandidates.push({
      id: `split-large-${big.path}`,
      title: `Deepen and split oversized module ${big.path}`,
      strength: big.lines >= 600 || !big.hasTest ? "Strong" : "Worth exploring",
      files: [big.path],
      problem: `${big.path} is ${big.lines} lines long with ${big.importCount} local dependencies and ${big.exportCount} exports. Multiple responsibilities in one file weaken locality and slow reviews.`,
      proposal: "Identify the two or three cohesive responsibilities inside the file, add seam tests for current behaviour, then extract deep modules with small interfaces.",
      testSurface: "Write behaviour tests against the existing exports first so splitting internals does not break callers.",
      limitation: "Line count is a proxy for coupling; generated schemas or static lookup tables can be long without hurting ownership.",
    });
  }

  if (shallowModules.length >= 2) {
    deepeningCandidates.push({
      id: "deletion-test-wrappers",
      title: "Apply the deletion test to thin pass-through wrappers",
      strength: "Worth exploring",
      files: shallowModules.map((m) => m.path),
      problem: `${shallowModules.length} small modules (${shallowModules.map((m) => m.path).slice(0, 3).join(", ")}) appear to wrap or re-export 1 to 2 local imports with little own logic.`,
      proposal: "Run the deletion test: if removing a wrapper only moves an import instead of concentrating real behaviour, inline it or merge it into the module behind it.",
      testSurface: "Verify callers still compile and pass tests after pointing directly at the underlying module interface.",
      limitation: "Public package entrypoints and intentional barrel files may exist for API stability.",
    });
  }

  return {
    graph: {
      nodes: sourceFiles.length,
      internalEdges,
    },
    hotspots,
    cycles,
    shallowModules,
    largeModules,
    seamLeaks,
    deepeningCandidates: deepeningCandidates.slice(0, 6),
    summary: {
      analysedSourceFiles: sourceFiles.length,
      internalEdges,
      hotspotCount: hotspots.length,
      cycleCount: cycles.length,
      largeModuleCount: largeModules.length,
      shallowCount: shallowModules.length,
      seamLeakCount: seamLeaks.length,
    },
  };
}
