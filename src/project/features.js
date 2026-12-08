/* Inference-free deterministic feature extraction and indexing per repository.
 *
 * Extracts normalised cross-language domain vocabulary (discounting generic
 * programming & framework boilerplate), MinHash signatures, HTTP/API routes,
 * client API calls, data models & fields, custom environment/service tokens,
 * auth/CORS posture, and package/internal dependency identities.
 *
 * Designed for shared reuse across browser assessment, paid multi-repo system
 * assessment, and future SlopCheck Lite / Care capabilities.
 */

import { safeJSONC } from "../analysis.js";

const STOPLIST = new Set([
  // Generic JS/TS/Rust/Python/Go keywords & identifiers
  "const", "let", "var", "function", "return", "async", "await", "export", "import", "from",
  "default", "type", "interface", "class", "struct", "enum", "impl", "pub", "fn", "def", "self",
  "true", "false", "null", "undefined", "none", "void", "string", "number", "boolean", "object",
  "array", "map", "set", "list", "dict", "vec", "option", "result", "error", "err", "ok",
  "data", "item", "items", "value", "values", "key", "keys", "id", "ids", "name", "title", "label",
  "index", "count", "total", "status", "state", "props", "children", "context", "config", "options",
  "params", "query", "body", "headers", "header", "request", "req", "response", "res", "next",
  "handler", "route", "router", "app", "server", "client", "service", "utils", "helper", "helpers",
  "common", "shared", "main", "src", "lib", "api", "v1", "v2", "http", "https", "json", "text",
  "html", "css", "url", "uri", "path", "file", "files", "read", "write", "get", "post", "put",
  "patch", "delete", "create", "update", "remove", "fetch", "send", "load", "save", "init",
  "start", "stop", "run", "build", "test", "tests", "spec", "mock", "fixture", "handle",
  "click", "change", "submit", "input", "form", "button", "modal", "card", "page", "view",
  "layout", "footer", "nav", "sidebar", "loading", "spinner", "placeholder", "class", "style",
  "styles", "className", "onclick", "onchange", "onsubmit", "useeffect", "usestate", "usememo",
  "useref", "usecallback", "react", "reactdom", "next", "astro", "vite", "tailwind", "clsx",
  "zod", "express", "hono", "fastapi", "axum", "actix", "flask", "django", "serde", "derive",
  "tokio", "sqlx", "prisma", "drizzle", "postgres", "sqlite", "mysql", "redis", "docker",
  "node", "env", "port", "host", "debug", "log", "info", "warn", "console", "print",
  "health", "ready", "ping", "version", "metrics", "login", "logout", "signup", "signin",
  "user", "users", "email", "password", "token", "auth", "session", "admin", "home", "about",
  "flex", "grid", "gap", "px", "py", "mx", "my", "bg", "rounded", "shadow", "border", "font",
  // Bot / messaging framework boilerplate (must not create false links between unrelated bots)
  "discord", "discordjs", "guild", "guilds", "channel", "channels", "interaction", "interactions",
  "slash", "embed", "embeds", "message", "messages", "member", "members", "role", "roles",
  "bot", "command", "commands", "subcommand", "subcommands", "event", "events", "intents",
  "partials", "reply", "ephemeral", "deferreply", "editreply", "gateway", "webhook", "prefix",
]);

const GENERIC_ROUTES = new Set([
  "/", "/health", "/healthz", "/ready", "/ping", "/metrics", "/login", "/logout", "/favicon.ico",
  "/api/health", "/api/status", "/api/users", "/api/items", "/api/config", "/auth/login", "/auth/logout",
]);

const GENERIC_MODEL_NAMES = new Set([
  "user", "config", "options", "option", "response", "request", "error", "result",
  "item", "entry", "state", "context", "metadata", "settings", "session", "token", "props",
]);

const GENERIC_MANIFEST_KEYS = new Set([
  "name", "version", "description", "author", "license", "licence", "main", "module",
  "scripts", "type", "private", "homepage", "repository", "keywords", "files", "path",
]);

const GENERIC_ALIAS_EXPORTS = new Set(["@/index", "@/utils", "@/types", "@/config", "@/constants", "@/helpers", "~/index", "~/utils", "~/types"]);

const GENERIC_ENV_VARS = new Set([
  "PORT", "HOST", "NODE_ENV", "PATH", "HOME", "PWD", "DEBUG", "LOG_LEVEL", "TZ", "CI",
  "DATABASE_URL", "REDIS_URL", "API_URL", "BASE_URL", "PUBLIC_URL", "APP_ENV", "ENV",
]);

const BOILERPLATE_DEPS = new Set([
  "react", "react-dom", "next", "astro", "vite", "tailwindcss", "typescript", "zod",
  "express", "hono", "cors", "dotenv", "eslint", "prettier", "vitest", "jest",
  "axios", "lucide-react", "clsx", "tailwind-merge", "fastapi", "uvicorn", "pydantic",
  "serde", "serde_json", "tokio", "axum", "reqwest", "clap",
]);

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Split camelCase, PascalCase, snake_case, kebab-case, ::, /, . into lowercase normalised domain tokens. */
export function normalizeIdentifierTokens(raw) {
  if (!raw || typeof raw !== "string") return [];
  const expanded = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ");
  const out = [];
  for (const part of expanded.split(/\s+/)) {
    const clean = part.toLowerCase().trim();
    if (clean.length < 3 || /^\d+$/.test(clean) || STOPLIST.has(clean)) continue;
    out.push(clean);
  }
  return out;
}

function normalizeRoutePath(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let path = rawUrl.trim();
  // Strip origin and template prefix expressions like `${API_BASE}/...`
  path = path.replace(/^https?:\/\/[^/]+/i, "");
  path = path.replace(/^\$\{[^}]+\}/, "");
  path = path.replace(/\?.*$/, "");
  if (!path.startsWith("/")) {
    const slashIdx = path.indexOf("/");
    if (slashIdx === -1) return null;
    path = path.slice(slashIdx);
  }
  // Canonicalise dynamic segments `:id`, `{id}`, `[id]`, `${id}` -> `:param`
  path = path
    .replace(/\$\{[^}]+\}/g, ":param")
    .replace(/\{[^}]+\}/g, ":param")
    .replace(/\[[^\]/]+\]/g, ":param")
    .replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, ":param")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "") || "/";
  return path.toLowerCase();
}

function addWeightedToken(freqMap, token, weight = 1) {
  freqMap.set(token, (freqMap.get(token) || 0) + weight);
}

function fnv1aHash(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic 64-band MinHash signature over a set of domain shingles. */
export function computeMinHashSignature(tokens, bands = 64) {
  const unique = [...new Set(tokens)];
  if (unique.length === 0) return new Array(bands).fill(0xffffffff);
  const sig = new Array(bands).fill(0xffffffff);
  for (let b = 0; b < bands; b++) {
    const seed = (0x9e3779b1 + b * 0x85ebca6b) >>> 0;
    let minVal = 0xffffffff;
    for (const tok of unique) {
      const hv = fnv1aHash(tok, seed);
      if (hv < minVal) minVal = hv;
    }
    sig[b] = minVal;
  }
  return sig;
}

function extractModelsFromContent(path, text) {
  const models = [];
  // TypeScript interfaces / types
  for (const m of text.matchAll(/\b(?:export\s+)?(?:interface|type)\s+([A-Z][A-Za-z0-9_]*)\s*(?:=\s*)?\{([\s\S]{1,800}?)\}/g)) {
    const fields = [...m[2].matchAll(/^\s*(?:readonly\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\??\s*:/gm)].map((f) => f[1].toLowerCase());
    if (fields.length >= 2) models.push({ name: m[1].toLowerCase(), rawName: m[1], fields, path });
  }
  // Rust structs
  for (const m of text.matchAll(/\b(?:pub\s+)?struct\s+([A-Z][A-Za-z0-9_]*)\s*\{([\s\S]{1,800}?)\}/g)) {
    const fields = [...m[2].matchAll(/^\s*(?:pub\s+)?([a-z_][a-z0-9_]*)\s*:/gm)].map((f) =>
      f[1].toLowerCase().replace(/_([a-z])/g, (_, c) => c)
    );
    if (fields.length >= 2) models.push({ name: m[1].toLowerCase(), rawName: m[1], fields, path });
  }
  // Python dataclasses / Pydantic BaseModel
  for (const m of text.matchAll(/\bclass\s+([A-Z][A-Za-z0-9_]*)\s*\((?:[^)]*BaseModel|[^)]*)\)\s*:([\s\S]{1,800}?)(?=\n(?:class|def|@|$))/g)) {
    const fields = [...m[2].matchAll(/^\s+([a-z_][a-z0-9_]*)\s*:/gm)].map((f) =>
      f[1].toLowerCase().replace(/_([a-z])/g, (_, c) => c)
    );
    if (fields.length >= 2) models.push({ name: m[1].toLowerCase(), rawName: m[1], fields, path });
  }
  // SQL CREATE TABLE / Prisma model
  for (const m of text.matchAll(/\b(?:CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|model)\s+[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?\s*(?:\(|\{)([\s\S]{1,1000}?)(?:\)|\}|\bPRIMARY\b)/gi)) {
    const rawName = m[1].replace(/s$/i, "").toLowerCase();
    const fields = [...m[2].matchAll(/^\s*[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+[A-Za-z]/gm)]
      .map((f) => f[1].toLowerCase().replace(/_([a-z])/g, (_, c) => c))
      .filter((f) => !["primary", "foreign", "constraint", "unique", "index", "key"].includes(f));
    if (fields.length >= 2) models.push({ name: rawName, rawName: m[1], fields, path });
  }
  return models.filter((mod) => !GENERIC_MODEL_NAMES.has(mod.name));
}

function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split("\n").length;
}

/**
 * Extract lightweight semantic & structural feature profile for one repository.
 */
export function extractRepoFeatures(repo) {
  const files = (repo && repo.files) || {};
  const paths = (repo && repo.paths) || Object.keys(files);

  const termFreq = new Map();
  const blockShingles = [];
  const serverRoutes = [];
  const clientCalls = [];
  const dataModels = [];
  const customEnvVars = new Set();
  const customEnvLocations = new Map();
  const serviceRefs = new Set();
  const packageNames = [];
  const externalDeps = new Map();
  const externalDepsMeta = new Map(); // dep -> { ver, scope, field }
  const localInternalDeps = new Set();
  const declaredInternalDeps = new Set();
  const authMechanisms = new Set();
  const corsWildcardLocations = [];
  const corsCredentialedWildcardLocations = [];
  const dbTablesWritten = new Set();
  const aliasMappings = [];
  const aliasImports = new Set();
  const aliasExports = new Set();
  const manifestsProvided = [];
  const manifestsConsumed = [];

  // 0. Parse tsconfig paths aliases safely (JSONC without corrupting `"@/*": ["src/*"]`)
  const tsconfigRaw = files["tsconfig.json"];
  if (tsconfigRaw) {
    const tsc = safeJSONC(tsconfigRaw);
    const pathsMap = tsc?.compilerOptions?.paths;
    if (pathsMap && typeof pathsMap === "object") {
      for (const [pattern, targets] of Object.entries(pathsMap)) {
        if (!Array.isArray(targets)) continue;
        const prefix = pattern.replace(/\*$/, "");
        for (const t of targets) {
          const dir = String(t || "").replace(/^\.\//, "").replace(/\*$/, "");
          if (prefix && dir) {
            aliasMappings.push({ prefix, dir, isStubDir: /stub/i.test(dir) });
          }
        }
      }
    }
  }

  for (const mapping of aliasMappings) {
    if (mapping.isStubDir) continue;
    for (const p of paths) {
      if (p.startsWith(mapping.dir)) {
        const rel = p.slice(mapping.dir.length).replace(/\.(?:[cm]?[jt]sx?|d\.ts)$/i, "").replace(/\/index$/i, "");
        const expPath = `${mapping.prefix}${rel}`;
        if (rel && !GENERIC_ALIAS_EXPORTS.has(expPath.toLowerCase())) aliasExports.add(expPath);
      }
    }
  }

  // Manifest contracts (`info.json`, `plugin.json`, `manifest.json`, `module.json`, `extension.json`, `addon.json`)
  const MANIFEST_FILE_RE = /(?:^|\/)(info|plugin|manifest|module|extension|addon)\.json$/i;
  for (const [path, text] of Object.entries(files)) {
    if (!MANIFEST_FILE_RE.test(path) || typeof text !== "string") continue;
    const parsed = safeJson(text);
    if (!parsed || typeof parsed !== "object") continue;
    const filename = path.split("/").pop().toLowerCase();
    const topKeys = Object.keys(parsed);
    const nestedKeys = new Set();
    for (const k of topKeys) {
      if (Array.isArray(parsed[k])) {
        for (const el of parsed[k].slice(0, 10)) {
          if (el && typeof el === "object") {
            for (const nk of Object.keys(el)) nestedKeys.add(`${k}.${nk}`);
          }
        }
      }
    }
    manifestsProvided.push({ path, filename, topKeys, nestedKeys: [...nestedKeys] });
  }

  // 1. Package & manifest identity
  const classifyDepScope = (dep, field) => {
    if (/^@types\//.test(dep)) return "types";
    if (field === "dependencies" || field === "optionalDependencies") return "runtime";
    if (field === "peerDependencies") return "peer";
    if (
      /^(?:typescript|ts-node|tsx|tsup|esbuild|vite|webpack|rollup|parcel|turbo|eslint|prettier|oxlint|biome|vitest|jest|mocha|ava|c8|nyc|nodemon|concurrently|rimraf|cross-env|husky|lint-staged|@typescript-eslint\/.*)$/i.test(
        dep
      )
    ) {
      return "build-tool";
    }
    return "dev";
  };

  const pkgText = files["package.json"];
  if (pkgText) {
    const pkg = safeJson(pkgText);
    if (pkg) {
      if (pkg.name) packageNames.push(String(pkg.name));
      for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"]) {
        if (!pkg[field] || typeof pkg[field] !== "object") continue;
        for (const [dep, ver] of Object.entries(pkg[field])) {
          const scope = classifyDepScope(dep, field);
          if (!externalDeps.has(dep)) externalDeps.set(dep, String(ver));
          if (!externalDepsMeta.has(dep) || scope === "runtime" || scope === "peer") {
            externalDepsMeta.set(dep, { ver: String(ver), scope, field });
          }
          if (/^(?:workspace:|file:|link:|git\+|github:)/i.test(String(ver))) {
            localInternalDeps.add(dep.toLowerCase());
            declaredInternalDeps.add(dep.toLowerCase());
          } else if (dep.startsWith("@")) {
            declaredInternalDeps.add(dep.toLowerCase());
          }
        }
      }
      if (pkg.description) {
        for (const tok of normalizeIdentifierTokens(pkg.description)) addWeightedToken(termFreq, tok, 2);
      }
    }
  }

  const cargoText = files["Cargo.toml"];
  if (cargoText) {
    const nameMatch = cargoText.match(/^\s*name\s*=\s*"([^"]+)"/m);
    if (nameMatch) packageNames.push(nameMatch[1]);
    for (const m of cargoText.matchAll(/^\s*([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]+)"|\{([^}]+)\})/gm)) {
      const dep = m[1];
      if (!["name", "version", "edition", "authors", "description", "license"].includes(dep)) {
        externalDeps.set(dep, m[2] || m[3] || "*");
        if (m[3] && /(?:path|git)\s*=/.test(m[3])) {
          localInternalDeps.add(dep.toLowerCase());
          declaredInternalDeps.add(dep.toLowerCase());
        }
      }
    }
  }

  const pyText = files["pyproject.toml"];
  if (pyText) {
    const nameMatch = pyText.match(/^\s*name\s*=\s*"([^"]+)"/m);
    if (nameMatch) packageNames.push(nameMatch[1]);
  }

  const goMod = files["go.mod"];
  if (goMod) {
    const modMatch = goMod.match(/^\s*module\s+(\S+)/m);
    if (modMatch) packageNames.push(modMatch[1]);
  }

  // 2. Scan files for routes, calls, models, env vars, auth, CORS, SQL writes, and domain terms
  let isLibraryCandidate = false;
  if (paths.every((p) => !/(?:^|\/)(?:src\/pages|app\/|routes\/|server\.|main\.rs|wrangler\.)/i.test(p))) {
    const pkg = pkgText ? safeJson(pkgText) : null;
    if ((pkg && (pkg.exports || pkg.main) && !(pkg.scripts && pkg.scripts.start)) || (cargoText && files["src/lib.rs"] && !files["src/main.rs"])) {
      isLibraryCandidate = true;
    }
  }

  for (const [path, text] of Object.entries(files)) {
    if (typeof text !== "string" || text.length === 0) continue;

    // Aliased imports & manifest consumption cues
    if (/\.(?:[cm]?[jt]sx?|astro|vue|svelte)$/i.test(path) && !/stub/i.test(path)) {
      for (const m of text.matchAll(/\b(?:import|from|require)\s*(?:\(\s*)?['"`]([^'"`\n]+)['"`]/g)) {
        const spec = m[1].replace(/\.(?:[cm]?[jt]sx?)$/i, "").replace(/\/index$/i, "");
        for (const mapping of aliasMappings) {
          if (spec.startsWith(mapping.prefix) && !GENERIC_ALIAS_EXPORTS.has(spec.toLowerCase())) {
            aliasImports.add(spec);
          }
        }
      }
      for (const m of text.matchAll(/['"`]((?:info|plugin|manifest|module|extension|addon)\.json)['"`]/gi)) {
        const mf = m[1].toLowerCase();
        const keyRefs = new Set();
        for (const km of text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\.([A-Za-z_][A-Za-z0-9_]{2,})\b/g)) {
          const k = km[1];
          if (!GENERIC_MANIFEST_KEYS.has(k.toLowerCase())) keyRefs.add(k);
        }
        if (keyRefs.size > 0) manifestsConsumed.push({ filename: mf, path, keyRefs: [...keyRefs] });
      }
    }

    // README & doc words (domain concepts, slightly higher weight)
    if (/README|openapi|swagger|schema/i.test(path)) {
      for (const tok of normalizeIdentifierTokens(text.slice(0, 6000))) {
        addWeightedToken(termFreq, tok, 1.5);
      }
    }

    // Domain identifiers in source files
    if (/\.(?:[cm]?[jt]sx?|astro|vue|svelte|py|rs|go|sql|prisma)$/i.test(path)) {
      for (const m of text.matchAll(/\b(?:function|const|class|interface|type|struct|enum|def|fn|table|model)\s+([A-Za-z_][A-Za-z0-9_]{2,})\b/g)) {
        for (const tok of normalizeIdentifierTokens(m[1])) {
          addWeightedToken(termFreq, tok, 2.5);
          blockShingles.push(`${tok}`);
        }
      }
      // Normalised function-block shingles for cross-repo duplicated business logic detection
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 8) {
        const chunk = lines.slice(i, i + 12).join(" ");
        const toks = normalizeIdentifierTokens(chunk);
        if (toks.length >= 5) {
          blockShingles.push(toks.slice(0, 6).join(":"));
        }
      }
    }

    // Server API routes: Express / Hono / FastAPI / Flask / Axum / Next / Astro file routes
    for (const m of text.matchAll(/\.(get|post|put|patch|delete|route)\s*\(\s*['"`]([^'"`\n]+)['"`]/gi)) {
      const normRoute = normalizeRoutePath(m[2]);
      if (normRoute && !GENERIC_ROUTES.has(normRoute)) {
        serverRoutes.push({ method: m[1].toUpperCase(), route: normRoute, path, line: lineOf(text, m.index) });
        for (const tok of normalizeIdentifierTokens(normRoute)) addWeightedToken(termFreq, tok, 3);
      }
    }
    for (const m of text.matchAll(/@(?:app|router)\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`\n]+)['"`]/gi)) {
      const normRoute = normalizeRoutePath(m[2]);
      if (normRoute && !GENERIC_ROUTES.has(normRoute)) {
        serverRoutes.push({ method: m[1].toUpperCase(), route: normRoute, path, line: lineOf(text, m.index) });
        for (const tok of normalizeIdentifierTokens(normRoute)) addWeightedToken(termFreq, tok, 3);
      }
    }
    for (const m of text.matchAll(/\.route\s*\(\s*"([^"]+)"\s*,\s*(?:get|post|put|patch|delete)\s*\(/g)) {
      const normRoute = normalizeRoutePath(m[1]);
      if (normRoute && !GENERIC_ROUTES.has(normRoute)) {
        serverRoutes.push({ method: "ANY", route: normRoute, path, line: lineOf(text, m.index) });
        for (const tok of normalizeIdentifierTokens(normRoute)) addWeightedToken(termFreq, tok, 3);
      }
    }
    // Next.js App Router / Astro API routes inferred from path
    const apiFileMatch = path.match(/^(?:src\/pages|pages|app|src\/routes)\/(api\/.+?)(?:\/route)?\.(?:[jt]sx?|mjs|ts)$/i);
    if (apiFileMatch) {
      const normRoute = normalizeRoutePath(`/${apiFileMatch[1]}`);
      if (normRoute && !GENERIC_ROUTES.has(normRoute)) {
        serverRoutes.push({ method: "ANY", route: normRoute, path, line: 1 });
        for (const tok of normalizeIdentifierTokens(normRoute)) addWeightedToken(termFreq, tok, 3);
      }
    }

    // Client API calls: fetch(`/api/...`), axios.get('/api/...'), apiClient('/...')
    for (const m of text.matchAll(/\b(?:fetch|apiClient|request|client\.(?:get|post|put|patch|delete)|axios\.(?:get|post|put|patch|delete))\s*(?:<[^>]+>)?\s*\(\s*['"`]([^'"`\n]+)['"`](?:\s*,\s*\{[^}]{0,240}?method\s*:\s*['"]([A-Za-z]+)['"])?/gi)) {
      const rawTarget = m[1];
      if (!/\/api\/|\$\{[^}]*API[^}]*\}\//i.test(rawTarget) && !/^\/[a-z0-9_-]+\/[a-z0-9_-]+/i.test(rawTarget)) continue;
      const normRoute = normalizeRoutePath(rawTarget);
      if (normRoute && !GENERIC_ROUTES.has(normRoute)) {
        clientCalls.push({
          method: (m[2] || (m[0].match(/\.(get|post|put|patch|delete)/i)?.[1]) || "GET").toUpperCase(),
          route: normRoute,
          path,
          line: lineOf(text, m.index),
        });
        for (const tok of normalizeIdentifierTokens(normRoute)) addWeightedToken(termFreq, tok, 3);
      }
    }

    // Data models
    for (const model of extractModelsFromContent(path, text)) {
      dataModels.push(model);
      for (const tok of normalizeIdentifierTokens(model.rawName)) addWeightedToken(termFreq, tok, 3);
    }

    // Custom environment variables & Cloudflare/Docker/Terraform service bindings
    for (const m of text.matchAll(/\b(?:process\.env\.|import\.meta\.env\.|os\.environ(?:\.get)?\s*[\[(]['"]|env::var\s*\(\s*["']|env\.)([A-Z][A-Z0-9_]{3,})\b/g)) {
      const varName = m[1];
      if (!GENERIC_ENV_VARS.has(varName)) {
        customEnvVars.add(varName);
        if (!customEnvLocations.has(varName)) customEnvLocations.set(varName, `${path}:${lineOf(text, m.index)}`);
        for (const tok of normalizeIdentifierTokens(varName)) addWeightedToken(termFreq, tok, 2.5);
      }
    }
    if (/wrangler\.(?:jsonc?|toml)|docker-compose\.ya?ml|\.env\.example/i.test(path)) {
      for (const m of text.matchAll(/\b(?:bucket_name|database_name|service|name)\s*[:=]\s*["']([a-z0-9_-]{4,})["']/gi)) {
        serviceRefs.add(m[1].toLowerCase());
      }
      for (const m of text.matchAll(/^([A-Z][A-Z0-9_]{3,})\s*=/gm)) {
        if (!GENERIC_ENV_VARS.has(m[1])) {
          customEnvVars.add(m[1]);
          if (!customEnvLocations.has(m[1])) customEnvLocations.set(m[1], `${path}:${lineOf(text, m.index)}`);
        }
      }
    }

    // Auth & CORS cues for system-level audit
    if (/\bauthorization\b.*bearer|\bx-api-key\b/i.test(text)) authMechanisms.add("bearer-header");
    if (/\bcookie\b.*(?:session|jwt|auth)|credentials\s*:\s*["']include["']|httpOnly\s*:\s*true/i.test(text)) authMechanisms.add("cookie-session");
    for (const m of text.matchAll(/Access-Control-Allow-Origin['":\s]+\*/gi)) {
      const loc = `${path}:${lineOf(text, m.index)}`;
      corsWildcardLocations.push(loc);
      const win = text.slice(Math.max(0, m.index - 250), Math.min(text.length, m.index + 300));
      if (/Access-Control-Allow-Credentials['":\s]+true|credentials\s*:\s*true/i.test(win)) {
        corsCredentialedWildcardLocations.push(loc);
      }
    }

    // Shared DB table writes
    for (const m of text.matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?/gi)) {
      dbTablesWritten.add(m[1].toLowerCase().replace(/s$/, ""));
    }
  }

  return {
    id: repo.id || repo.name,
    name: repo.name || repo.id,
    packageNames,
    isLibraryCandidate,
    termFreq,
    topTerms: [...termFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([t]) => t),
    minHash: computeMinHashSignature(blockShingles),
    blockShingles: new Set(blockShingles),
    serverRoutes,
    clientCalls,
    dataModels,
    customEnvVars,
    customEnvLocations,
    serviceRefs,
    externalDeps,
    externalDepsMeta,
    localInternalDeps,
    declaredInternalDeps,
    authMechanisms: [...authMechanisms],
    corsWildcardLocations,
    corsCredentialedWildcardLocations,
    dbTablesWritten: [...dbTablesWritten],
    aliasImports: [...aliasImports],
    aliasExports: [...aliasExports],
    manifestsProvided,
    manifestsConsumed,
  };
}
