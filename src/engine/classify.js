/* Repository classification engine.
 *
 * Establishes languages, frameworks, package ecosystems, workspaces,
 * application intent, inherited TypeScript configuration, file roles, and
 * applicable analysis scopes before individual scanners run.
 */

import { safeJSONC } from "../analysis.js";
import { normalizeRepoPath } from "./schema.js";

const STRICT_PRESETS = new Set([
  "astro/tsconfigs/strict",
  "astro/tsconfigs/strictest",
  "@tsconfig/strictest/tsconfig.json",
  "@tsconfig/strictest",
  "@tsconfig/strict/tsconfig.json",
  "@tsconfig/strict",
]);

const NON_STRICT_PRESETS = new Set([
  "astro/tsconfigs/base",
]);

const BUILD_SEGMENTS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".astro",
  "coverage",
  "vendor",
  ".cloudflare",
  ".wrangler",
  ".vercel",
  ".netlify",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
]);

const TEST_PATH =
  /(^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[^./]+$|(^|\/)(?:test_[^/]+\.py|[^/]*_test\.(?:py|go|rb|rs))$/i;

const FIXTURE_PATH = /(?:^|\/)(?:fixtures?|__fixtures__|testdata|corpus)\//i;

const FRAMEWORK_ENTRYPOINT_PATH =
  /(?:^|\/)(?:src\/pages\/api\/|app\/(?:.*\/)?route\.[^/]+$|pages\/api\/|server\/api\/|server\/routes\/|src\/middleware\.[^/]+$|middleware\.[^/]+$|src\/routes\/.*?\+server\.[^/]+$|src\/worker\.[^/]+$)/i;

const DOCS_TEMPLATE_EXT = /\.(?:html?|hbs|ejs|mjml|rst|md|txt|adoc)$/i;

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readTsJson(_path, text) {
  const cfg = safeJSONC(text);
  return cfg && typeof cfg === "object" ? cfg : null;
}

function dirname(path) {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

function resolveRelativeJsonPath(baseFile, target) {
  const baseDir = dirname(baseFile);
  const joined = (baseDir ? `${baseDir}/${target}` : target).split("/");
  const stack = [];
  for (const seg of joined) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  const rel = stack.join("/");
  return rel.endsWith(".json") ? rel : `${rel}.json`;
}

/**
 * Resolve effective tsconfig compiler options across local `extends` chains and
 * known framework presets without executing any repository code.
 */
export function resolveTsConfig(files) {
  const rootPath = files["tsconfig.json"] ? "tsconfig.json" : null;
  if (!rootPath) {
    return {
      present: false,
      effectiveStrict: null,
      extendsChain: [],
      pathsAliases: {},
      baseUrl: null,
    };
  }

  const visited = new Set();
  const extendsChain = [];
  let effectiveStrict = null;
  let pathsAliases = {};
  let baseUrl = null;
  let hasExternalUnknownPreset = false;

  function walk(configPath) {
    if (visited.has(configPath)) return;
    visited.add(configPath);
    const cfg = readTsJson(configPath, files[configPath]);
    if (!cfg) return;

    const exts = Array.isArray(cfg.extends) ? cfg.extends : cfg.extends ? [cfg.extends] : [];
    for (const ext of exts) {
      if (typeof ext !== "string") continue;
      extendsChain.push(ext);
      if (ext.startsWith(".")) {
        const target = resolveRelativeJsonPath(configPath, ext);
        if (typeof files[target] === "string") walk(target);
        else hasExternalUnknownPreset = true;
      } else if (STRICT_PRESETS.has(ext)) {
        effectiveStrict = true;
      } else if (NON_STRICT_PRESETS.has(ext)) {
        if (effectiveStrict === null) effectiveStrict = false;
      } else {
        hasExternalUnknownPreset = true;
      }
    }

    const opts = cfg.compilerOptions;
    if (opts && typeof opts === "object") {
      if (typeof opts.strict === "boolean") effectiveStrict = opts.strict;
      if (typeof opts.baseUrl === "string") baseUrl = opts.baseUrl;
      if (opts.paths && typeof opts.paths === "object") {
        pathsAliases = { ...pathsAliases, ...opts.paths };
      }
    }
  }

  walk(rootPath);

  if (effectiveStrict === null) {
    effectiveStrict = hasExternalUnknownPreset ? "inherited_unknown" : false;
  }

  return {
    present: true,
    effectiveStrict,
    extendsChain,
    pathsAliases,
    baseUrl,
  };
}

export function classifyFileRole(rawPath, text = "") {
  const path = normalizeRepoPath(rawPath);
  const segs = path.toLowerCase().split("/");

  if (segs.some((s) => BUILD_SEGMENTS.has(s))) return "generated-build";
  if (FIXTURE_PATH.test(path)) return "fixture";
  if (TEST_PATH.test(path)) return "test";

  const isUnderScripts = /(?:^|\/)scripts\//i.test(path);
  const looksLikeScriptHarness =
    /(?:browser|smoke|perimeter|verify|eval|seed|preview|benchmark|e2e|http)\.[^.]+$/i.test(path) ||
    /\/\/\s*synthetic preview only|import\s+assert\b|from\s+["']node:assert/i.test(text);
  if (isUnderScripts && (looksLikeScriptHarness || /(?:^|\/)scripts\/.*?\.(?:m?js|ts)$/.test(path))) {
    // Distinguish operational scripts from browser/HTTP test harnesses.
    if (looksLikeScriptHarness || /playwright|chromium|page\.goto|fetch\s*=|mock-/i.test(text)) {
      return "verification-script";
    }
  }

  if (
    (/(?:^|\/)docs\//i.test(path) && DOCS_TEMPLATE_EXT.test(path)) ||
    (DOCS_TEMPLATE_EXT.test(path) && /<table[^>]+role=["']presentation["']|unsubscribe/i.test(text) && !/^public\//i.test(path))
  ) {
    return "docs-template";
  }

  if (FRAMEWORK_ENTRYPOINT_PATH.test(path)) return "framework-entrypoint";

  if (/(?:^|\/)(?:src\/data|data|locales|i18n)\//i.test(path)) {
    return "data-static";
  }

  return "production";
}

const STRONG_COVERAGE_LANGUAGES = new Set(["TypeScript", "JavaScript", "Astro", "Python", "CSS"]);

function detectLanguages(paths, fileRoles) {
  const langs = new Set();
  for (const p of paths) {
    const role = fileRoles[p];
    if (role === "generated-build" || role === "fixture") continue;
    if (/\.(?:ts|tsx|mts|cts)$/i.test(p)) langs.add("TypeScript");
    else if (/\.(?:js|jsx|mjs|cjs)$/i.test(p)) langs.add("JavaScript");
    else if (/\.astro$/i.test(p)) langs.add("Astro");
    else if (/\.py$/i.test(p)) langs.add("Python");
    else if (/\.go$/i.test(p)) langs.add("Go");
    else if (/\.rs$/i.test(p)) langs.add("Rust");
    else if (/\.c$|\.h$/i.test(p)) langs.add("C");
    else if (/\.(?:cpp|cc|cxx|hpp|hh|hxx)$/i.test(p)) langs.add("C++");
    else if (/\.cs$/i.test(p)) langs.add("C#");
    else if (/\.java$/i.test(p)) langs.add("Java");
    else if (/\.rb$/i.test(p)) langs.add("Ruby");
    else if (/\.php$/i.test(p)) langs.add("PHP");
    else if (/\.(?:sh|bash|zsh)$/i.test(p)) langs.add("Shell");
    else if (/\.(?:css|scss)$/i.test(p)) langs.add("CSS");
  }
  return [...langs].sort();
}

export function computeLanguageCoverage(languages = []) {
  const strong = languages.filter((l) => STRONG_COVERAGE_LANGUAGES.has(l));
  const partial = languages.filter((l) => !STRONG_COVERAGE_LANGUAGES.has(l));
  const unsupportedNotice =
    partial.length > 0
      ? `Partial static coverage for ${partial.join(", ")}: SlopCheck currently provides deep AST/SAST checks for JavaScript/TypeScript, Python, and container/CI configs; ${partial.join(", ")} files receive regex, complexity, and structural heuristics only rather than full compiler taint/dataflow tracing.`
      : null;
  return { strong, partial, unsupportedNotice };
}

function detectFrameworks(pkg, paths, files) {
  const deps = {
    ...(pkg && pkg.dependencies),
    ...(pkg && pkg.devDependencies),
  };
  const frameworks = new Set();
  if (deps.astro || paths.some((p) => /\.astro$/i.test(p))) frameworks.add("Astro");
  if (deps.next) frameworks.add("Next.js");
  if (deps["@sveltejs/kit"]) frameworks.add("SvelteKit");
  if (deps.svelte) frameworks.add("Svelte");
  if (deps.react && !deps.next && !deps.astro) frameworks.add("React");
  if (deps.vue || deps.nuxt) frameworks.add(deps.nuxt ? "Nuxt" : "Vue");
  if (deps.express) frameworks.add("Express");
  if (deps.fastify) frameworks.add("Fastify");
  if (deps.hono) frameworks.add("Hono");
  if (deps.wrangler || paths.some((p) => /^wrangler\.(?:jsonc?|toml)$/i.test(p))) {
    frameworks.add("Cloudflare Workers");
  }

  const pyText = [files["requirements.txt"], files["pyproject.toml"]].filter(Boolean).join("\n").toLowerCase();
  if (/\bfastapi\b/.test(pyText)) frameworks.add("FastAPI");
  if (/\bdjango\b/.test(pyText)) frameworks.add("Django");
  if (/\bflask\b/.test(pyText)) frameworks.add("Flask");

  return [...frameworks].sort();
}

const EXTENSION_MANIFEST_RE = /(?:^|\/)(?:info|plugin|manifest|module|extension|addon)\.json$/i;
const EXTENSION_MANIFEST_KEYS = new Set(["modules", "commands", "events", "plugins", "hooks", "entrypoint", "capabilities", "permissions"]);

export function detectCharacteristics({ pkg, paths, files, frameworks, languages, fileRoles, tsconfig }) {
  const prodPaths = paths.filter((p) => {
    const role = fileRoles[p] || "production";
    return role === "production" || role === "framework-entrypoint";
  });
  const codePaths = prodPaths.filter((p) => /\.(?:[cm]?[jt]sx?|py|go|rs|c|cpp|h|hpp|cs|java|rb|php|astro|vue|svelte)$/i.test(p));
  const codeEntries = codePaths.map((p) => [p, String(files[p] || "")]);
  const readme = String(files["README.md"] || files["readme.md"] || "");
  const pkgDesc = pkg && typeof pkg.description === "string" ? pkg.description : "";
  const signalText = `${readme}\n${pkgDesc}`.slice(0, 8000).toLowerCase();

  const characteristics = [];
  const addChar = (id, label, evidence) => {
    if (!characteristics.some((c) => c.id === id)) {
      characteristics.push({ id, label, evidence });
    }
  };

  // 1. Chat/bot client runtime usage (observed in source imports/instantiation, not package.json alone)
  const botEvidence = codeEntries.find(([, text]) =>
    /(?:from|require\()\s*['"](?:discord\.js|telegraf|grammy|@slack\/bolt|discord\.py)['"]|\b(?:new\s+(?:Discord\.)?Client\s*\(|GatewayIntentBits)\b/.test(text)
  );
  if (botEvidence) {
    addChar("chat-bot-interface", "Chat / bot platform interface", `Observed bot client integration in ${botEvidence[0]}`);
  }

  // 2. Dynamic plugin / extension module host (filesystem enumeration + dynamic loading / module registry)
  const loaderEvidence = codeEntries.find(([, text]) =>
    /\b(?:readdir|readdirSync|glob)\b/.test(text) &&
    (/\b(?:import\s*\(|require\s*\()/.test(text) || /\b(?:new\s+(?:Collection|Map)|load(?:Modules|Plugins|Extensions)|register(?:Command|Module|Plugin))\b/i.test(text))
  );
  if (loaderEvidence) {
    addChar("dynamic-plugin-host", "Dynamic runtime module / plugin loader", `Observed runtime directory loading in ${loaderEvidence[0]}`);
  }

  // 3. Extension / plugin pack repository (observable extension manifest schema or stubbed host aliases without standalone entrypoint)
  const hasStandaloneBotEntry = codePaths.some((p) => /(?:^|\/)(?:src\/)?(?:index|bot|main|server|app)\.[jt]s$/i.test(p) && /(?:Client|listen|createServer|GatewayIntentBits|app\.(?:get|post)|FastAPI)/.test(String(files[p] || "")));
  const extManifest = prodPaths.find((p) => {
    if (!EXTENSION_MANIFEST_RE.test(p)) return false;
    const obj = safeJson(String(files[p] || ""));
    return obj && typeof obj === "object" && Object.keys(obj).some((k) => EXTENSION_MANIFEST_KEYS.has(k.toLowerCase()));
  });
  const hasStubAliases = Object.values(tsconfig?.pathsAliases || {}).some((arr) =>
    Array.isArray(arr) && arr.some((t) => /stub|host/i.test(String(t)))
  );
  if ((extManifest || hasStubAliases) && !hasStandaloneBotEntry && !loaderEvidence) {
    addChar(
      "extension-module-pack",
      "Loadable extension / plugin pack",
      extManifest ? `Observed extension descriptor manifest (${extManifest})` : "Observed host-stub tsconfig aliases without standalone server/bot entrypoint"
    );
  }

  // 4. HTTP / API server handlers in source files
  const apiEvidence = codeEntries.find(([p, text]) =>
    fileRoles[p] === "framework-entrypoint" ||
    /\b(?:express|Fastify|Hono)\s*\(|\bcreateServer\s*\(|\bapp\.(?:get|post|put|delete|use)\s*\(|@app\.(?:route|get|post)|FastAPI\s*\(|export\s+(?:default\s+)?\{[\s\S]{0,120}\basync\s+fetch\s*\(/.test(text)
  );
  if (apiEvidence) {
    addChar("http-api-server", "HTTP API / server endpoints", `Observed HTTP server or route handler in ${apiEvidence[0]}`);
  }

  // 5. Web UI / frontend views
  const webUiEvidence = prodPaths.find((p) =>
    /\.(?:html?|astro|vue|svelte|tsx|jsx)$/i.test(p) ||
    frameworks.some((f) => ["Astro", "Next.js", "SvelteKit", "Svelte", "React", "Vue", "Nuxt"].includes(f))
  );
  if (webUiEvidence) {
    addChar(
      "web-frontend",
      "Web frontend / browser UI",
      frameworks.length > 0 ? `Observed ${frameworks.join(", ")} frontend assets` : `Observed browser markup in ${webUiEvidence}`
    );
  }

  // 6. Database persistence
  const dbEvidence = codeEntries.find(([, text]) =>
    /\b(?:better-sqlite3|sqlite3|prisma|drizzle|mongoose|sqlalchemy|psycopg2|pg\b|mysql2?)\b|\bCREATE\s+TABLE\b/i.test(text)
  );
  if (dbEvidence) {
    addChar("database-persistence", "Database / persistent state layer", `Observed database driver or SQL schema in ${dbEvidence[0]}`);
  }

  // 7. Payment / checkout integration (observable checkout/payment API usage, not lone package.json dep)
  const payEvidence = codeEntries.find(([p, text]) =>
    /\b(?:checkout\.sessions|paymentIntents|payment_link|stripe\.refunds|stripeWebhook|createCheckoutSession)\b/i.test(text) ||
    /(?:checkout|billing|payment|pricing)\.[^/]+$/i.test(p)
  );
  if (payEvidence || prodPaths.some((p) => /(?:^|\/)pricing\.md$/i.test(p))) {
    addChar(
      "payment-integration",
      "Payment / checkout integration",
      payEvidence ? `Observed payment flow logic in ${payEvidence[0]}` : "Observed billing/pricing configuration"
    );
  }

  // 8. CLI entrypoint
  const cliEvidence = codeEntries.find(([p, text]) =>
    text.startsWith("#!") ||
    /(?:^|\/)(?:cli\.[^/]+|__main__\.py)$/i.test(p) ||
    /\b(?:argparse|click|typer|commander|yargs)\b|\bprocess\.argv\b|\binput\s*\(/.test(text)
  );
  if (Boolean(pkg?.bin) || cliEvidence) {
    addChar(
      "cli-entrypoint",
      "Command-line interface (CLI)",
      pkg?.bin ? "Declared bin entrypoint in package.json" : `Observed CLI argument/prompt handling in ${cliEvidence[0]}`
    );
  }

  // 9. Containerised deployment
  const dockerPath = paths.find((p) => /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|docker-compose(?:\.[^/]+)?\.ya?ml)$/i.test(p));
  if (dockerPath) {
    addChar("containerised-deployment", "Containerised runtime configuration", `Observed container definition (${dockerPath})`);
  }

  // 10. Reusable library candidate
  if (
    ((pkg && (pkg.exports || (pkg.main && !pkg.private))) || (files["pyproject.toml"] && /\b(?:library|toolkit|framework) for\b/.test(signalText))) &&
    !botEvidence &&
    !apiEvidence &&
    !webUiEvidence
  ) {
    addChar("reusable-library", "Reusable package / library interface", "Exports package interface without standalone server/UI entrypoint");
  }

  return characteristics;
}

function detectApplicationType({ pkg, paths, files, frameworks, characteristics }) {
  const readme = String(files["README.md"] || files["readme.md"] || "");
  const pkgDesc = pkg && typeof pkg.description === "string" ? pkg.description : "";
  const signalText = `${readme}\n${pkgDesc}`.slice(0, 8000).toLowerCase();
  const hasChar = (id) => characteristics.some((c) => c.id === id);

  // Only treat as modular-bot-platform when BOTH bot interface AND observable dynamic loading exist.
  if (hasChar("extension-module-pack")) return "extension-plugin-repo";
  if (hasChar("chat-bot-interface")) {
    return hasChar("dynamic-plugin-host") ? "modular-bot-platform" : "chat-bot-service";
  }

  const hasGovernanceRoutesOrCode = paths.some((p) => /(?:^|\/)src\/.*(?:ballot|proposal|quorum|referendum|amendment|rbac|member)/i.test(p));
  const hasGovernanceSignals =
    hasGovernanceRoutesOrCode &&
    /\b(?:political party|ballot|quorum|referendum|membership verification|deliberation|constitution|amendment)\b/.test(signalText);

  if (hasGovernanceSignals && !hasChar("payment-integration")) return "civic-governance-app";
  if (hasChar("payment-integration") && (hasChar("web-frontend") || hasChar("http-api-server"))) {
    return "commercial-saas-web";
  }

  const hasWebMarkup =
    frameworks.some((f) => ["Astro", "Next.js", "SvelteKit", "Svelte", "React", "Vue", "Nuxt"].includes(f)) ||
    paths.some((p) => /(?:^|\/)(?:public|app|pages|src\/pages)\/.*\.html?$/i.test(p));
  if (hasWebMarkup) return "web-app";

  if (
    hasChar("http-api-server") ||
    frameworks.some((f) => ["FastAPI", "Django", "Flask", "Express", "Fastify", "Hono", "Cloudflare Workers"].includes(f))
  ) {
    return "api-service";
  }

  if (hasChar("cli-entrypoint") && /\b(?:terminal|command[- ]line|cli\b)\b/.test(signalText)) {
    return "cli-application";
  }

  if (files["pyproject.toml"] && /\b(?:package|library|toolkit|framework) for (?:creating|building|writing|making|developing)\b/.test(signalText)) {
    return "developer-library-cli";
  }

  const looksCli =
    hasChar("cli-entrypoint") ||
    paths.some((p) => /(?:^|\/)(?:main\.py|cli\.py|run\.(?:sh|bat)|__main__\.py)$/i.test(p));
  if (looksCli) return "cli-application";

  if (hasChar("reusable-library")) {
    return "developer-library-cli";
  }

  return "web-app";
}

function detectInterfacePurpose({ applicationType, paths, files, frameworks, characteristics = [] }) {
  const prodPaths = paths.filter((p) => !/node_modules|dist|build|\.next|fixtures?|__tests__/i.test(p));
  const pathHay = prodPaths.join("\n").toLowerCase();
  const textSample = prodPaths
    .filter((p) => /\.(?:html?|tsx?|jsx?|astro|vue|svelte|md)$/i.test(p))
    .slice(0, 12)
    .map((p) => String(files[p] || "").slice(0, 600))
    .join("\n")
    .toLowerCase();
  const hasHttpOrWeb = characteristics.some((c) => c.id === "http-api-server" || c.id === "web-frontend");

  if (applicationType === "cli-application" || applicationType === "developer-library-cli") {
    return "cli-or-library";
  }
  if (applicationType === "extension-plugin-repo") {
    return "extension-plugin";
  }
  if (applicationType === "modular-bot-platform" || applicationType === "chat-bot-service") {
    return hasHttpOrWeb ? "bot-platform-with-admin" : "cli-or-library";
  }
  if (applicationType === "api-service" && !prodPaths.some((p) => /\.(?:html?|jsx|tsx|astro|vue|svelte)$/i.test(p))) {
    return "api-only";
  }
  if (/checkout|cart|billing|payment|pricing|subscribe/i.test(pathHay)) {
    return "checkout-commerce";
  }
  if (
    applicationType === "civic-governance-app" ||
    /\b(?:dashboard|admin|console|portal|workspace|analytics|settings|proposals)\b/i.test(pathHay) ||
    /\b(?:sidebar|table|filter|role="grid"|aria-label="dashboard")\b/i.test(textSample)
  ) {
    return "dashboard-admin";
  }
  if (
    frameworks.includes("Astro") ||
    /\b(?:blog|articles?|docs|guides|teardowns|editorial|posts)\b/i.test(pathHay)
  ) {
    return "editorial-content";
  }
  if (applicationType === "commercial-saas-web") {
    return "marketing-landing";
  }
  return "web-app-workspace";
}

function detectPackageManagers(paths, files, fileRoles = {}) {
  const pkgPaths = paths.filter((p) => {
    const role = fileRoles[p];
    return role !== "fixture" && role !== "test" && role !== "generated-build";
  });
  const found = [];
  if (pkgPaths.some((p) => p === "package-lock.json" || p === "npm-shrinkwrap.json")) found.push("npm");
  if (pkgPaths.some((p) => p === "pnpm-lock.yaml")) found.push("pnpm");
  if (pkgPaths.some((p) => p === "yarn.lock")) found.push("yarn");
  if (pkgPaths.some((p) => p === "bun.lock" || p === "bun.lockb")) found.push("bun");
  if (
    pkgPaths.some((p) =>
      /(?:^|\/)(?:requirements(?:[-_.][^/]*)?\.txt|pyproject\.toml|poetry\.lock|uv\.lock)$/i.test(p)
    )
  ) {
    found.push("python");
  }
  if (pkgPaths.some((p) => p === "go.mod")) found.push("go");
  if (pkgPaths.some((p) => p === "Cargo.toml")) found.push("cargo");
  const pkg = typeof files["package.json"] === "string" ? safeJson(files["package.json"]) : null;
  if (found.length === 0 && pkg) found.push("npm-declared-no-lockfile");
  return found;
}

/**
 * Produce full repository classification profile prior to running scanners.
 * @param {{paths?: string[], files?: Record<string, string>, meta?: object}} tree
 */
export function classifyRepository(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths.map(normalizeRepoPath) : [];
  const files = (tree && tree.files) || {};
  const pkgText = typeof files["package.json"] === "string" ? files["package.json"] : null;
  const pkg = pkgText ? safeJson(pkgText) : null;

  const fileRoles = {};
  const roleCounts = {
    production: 0,
    test: 0,
    fixture: 0,
    "verification-script": 0,
    "docs-template": 0,
    "framework-entrypoint": 0,
    "data-static": 0,
    "generated-build": 0,
  };

  for (const path of paths) {
    const role = classifyFileRole(path, files[path] || "");
    fileRoles[path] = role;
    roleCounts[role] = (roleCounts[role] || 0) + 1;
  }

  const languages = detectLanguages(paths, fileRoles);
  const languageCoverage = computeLanguageCoverage(languages);
  const frameworks = detectFrameworks(pkg, paths, files);
  const packageManagers = detectPackageManagers(paths, files, fileRoles);
  const tsconfig = resolveTsConfig(files);
  const characteristics = detectCharacteristics({ pkg, paths, files, frameworks, languages, fileRoles, tsconfig });
  const applicationType = detectApplicationType({ pkg, paths, files, frameworks, characteristics });
  const readme = String(files["README.md"] || files["readme.md"] || "");
  const documentedFeatures = (readme.match(/^## What (?:it|this) does[ \t]*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/im)?.[1] || "")
    .split("\n")
    .map((line) => line.match(/^[-*]\s+\*\*([^*]+)\*\*/)?.[1]?.replace(/\s+\(.*$/, "").trim())
    .filter((label) => label && /^[\p{L}\d][\p{L}\d &/ -]{1,48}$/u.test(label))
    .slice(0, 5);


  const hasJsTs = languages.includes("TypeScript") || languages.includes("JavaScript") || languages.includes("Astro");
  const hasTs = languages.includes("TypeScript") || tsconfig.present;
  const hasPython = languages.includes("Python");
  const hasLockfiles = paths.some((p) =>
    /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements(?:[-_.][^/]*)?\.txt|poetry\.lock|uv\.lock|go\.sum|Cargo\.lock)$/i.test(p)
  );
  const hasIaCOrDocker = paths.some((p) =>
    /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|docker-compose(?:\.[^/]+)?\.ya?ml|Chart\.ya?ml)$/i.test(p) ||
    /\.tf$/i.test(p)
  );
  const hasWebUi =
    frameworks.some((f) => ["Astro", "Next.js", "SvelteKit", "Svelte", "React", "Vue", "Nuxt"].includes(f)) ||
    paths.some((p) => fileRoles[p] === "production" && /\.(?:html?|css|scss|sass|less|tsx|jsx|astro|vue|svelte)$/i.test(p));
  const hasCopySurface =
    hasWebUi ||
    paths.some((p) => (fileRoles[p] === "production" || fileRoles[p] === "data-static") && /(?:locales|i18n|messages).*\.json$/i.test(p)) ||
    applicationType === "cli-application";
  const hasJourneySurface =
    hasWebUi ||
    paths.some((p) => fileRoles[p] === "production" && /(?:src\/pages\/|app\/.*page\.|pages\/|src\/routes\/.*?\+page\.|public\/.*\.html?$)/i.test(p)) ||
    applicationType === "cli-application";
  const interfacePurpose = detectInterfacePurpose({ applicationType, paths, files, frameworks, characteristics });

  const workspaces = Boolean(
    (pkg && pkg.workspaces) || paths.includes("pnpm-workspace.yaml") || paths.includes("pnpm-workspace.yml")
  );

  return {
    languages,
    languageCoverage,
    frameworks,
    packageManagers,
    workspaces,
    applicationType,
    characteristics,
    interfacePurpose,
    documentedFeatures,
    tsconfig,
    fileRoles,
    roleCounts,
    applicableChecks: {
      secrets: { applicable: true, reason: "Applies to every repository" },
      osv: {
        applicable: hasLockfiles,
        reason: hasLockfiles ? "Supported dependency manifests or lockfiles present" : "No lockfile present",
      },
      typeSafety: {
        applicable: hasTs,
        reason: hasTs ? "TypeScript sources or tsconfig.json present" : "No TypeScript present",
      },
      oxlint: {
        applicable: hasJsTs,
        reason: hasJsTs ? "JavaScript/TypeScript files present" : "No JS/TS files in repository",
      },
      depcruise: {
        applicable: hasJsTs,
        reason: hasJsTs ? "JS/TS import graph applicable" : "No JS/TS modules present",
      },
      lizard: {
        applicable: languages.length > 0,
        reason: languages.length > 0 ? "Multi-language source files present" : "No supported source files",
      },
      trivyConfig: {
        applicable: hasIaCOrDocker,
        reason: hasIaCOrDocker ? "Docker, IaC, or CI workflow configs present" : "No Docker/IaC/workflow configs present",
      },
      ruff: {
        applicable: hasPython,
        reason: hasPython ? "Python source files present" : "No Python files in repository",
      },
      commercialSeoDiscovery: {
        applicable: applicationType === "commercial-saas-web" || applicationType === "static-content-site",
        reason:
          applicationType === "commercial-saas-web" || applicationType === "static-content-site"
            ? "Commercial or public discovery site"
            : `Not applicable to application type "${applicationType}"`,
      },
      uiDesignAndCopy: {
        applicable: hasWebUi,
        reason: hasWebUi ? "User-facing web UI files present" : "No user-facing web UI detected",
      },
      impeccable: {
        applicable: hasWebUi,
        reason: hasWebUi ? "User-facing web UI files present" : "No user-facing web UI detected",
      },
      copywriting: {
        applicable: hasCopySurface,
        reason: hasCopySurface ? "User-facing copy or interface text present" : "No user-facing copy surface detected",
      },
      productJourneys: {
        applicable: hasJourneySurface,
        reason: hasJourneySurface ? "Discoverable routes, pages, or interactive entrypoints present" : "No user-facing journey surface detected",
      },
    },
  };
}
