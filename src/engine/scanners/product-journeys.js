/* Deterministic product simplicity & user-journey analyser.
 *
 * Infers a candidate understanding of what the application exists to accomplish
 * from READMEs, manifests, routes, navigation, forms, redirects, and tests
 * without inventing personas or unverified runtime user behaviour.
 *
 * Constructs deterministic route/interaction graphs, preserves essential
 * safeguards (auth, consent, payment disclosures, destructive confirmations),
 * and identifies high-confidence simplification opportunities.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";

const PAGE_FILE_RE =
  /^(?:public\/(?:.*\/)?index\.html?|src\/pages\/(?!api\/).*\.(?:astro|html?|tsx?|jsx?|mdx?)|app\/(?:.*\/)?page\.(?:tsx?|jsx?|js|ts)|pages\/(?!api\/|_app|_document).*\.(?:tsx?|jsx?|astro|vue)|src\/routes\/(?:.*\/)?\+page\.(?:svelte|ts|js))$/i;

const SAFEGUARD_ROUTE_RE =
  /\/(?:login|signin|sign-in|signup|sign-up|register|auth|mfa|passkey|verify|consent|privacy|terms|legal|checkout|payment|billing|subscribe|confirm-delete|delete-account)/i;

const COMPLETION_ROUTE_RE =
  /\/(?:thanks|thank-you|success|complete|confirmed|done|receipt|confirmation|summary)/i;

const DESTRUCTIVE_RE = /\b(?:delete|remove|destroy|revoke|cancel|terminate|erase|purge|deactivate)\b/i;

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function lineAt(text, index) {
  if (!text || index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}

function fileToRoute(path) {
  let route = path
    .replace(/^public\//i, "/")
    .replace(/^src\/pages\//i, "/")
    .replace(/^src\/routes\//i, "/")
    .replace(/^app\//i, "/")
    .replace(/^pages\//i, "/");
  route = route
    .replace(/\/\+page\.[^.]+$/i, "")
    .replace(/\/page\.[^.]+$/i, "")
    .replace(/\/index\.[^.]+$/i, "")
    .replace(/\.[^.]+$/i, "");
  if (!route || route === "/index") return "/";
  return route.startsWith("/") ? route : `/${route}`;
}

function normalizeRouteTarget(href, currentRoute) {
  if (!href || typeof href !== "string") return null;
  const clean = href.split("#")[0].split("?")[0].trim();
  if (!clean || clean.startsWith("http://") || clean.startsWith("https://") || clean.startsWith("mailto:") || clean.startsWith("tel:") || clean.startsWith("javascript:")) {
    return null;
  }
  if (clean.startsWith("/")) {
    const trimmed = clean.replace(/\/+$/, "") || "/";
    return trimmed;
  }
  const base = currentRoute === "/" ? "" : currentRoute.replace(/\/[^/]*$/, "");
  const resolved = `${base}/${clean}`.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  return resolved;
}

function extractVisibleWords(text) {
  const stripped = text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped ? stripped.split(/\s+/).filter(Boolean) : [];
}

function extractPageDetails(path, text) {
  const route = fileToRoute(path);
  const isRedirectStub = /<meta[^>]+http-equiv=["']refresh["']/i.test(text);
  const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() : route;

  const headings = [...text.matchAll(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map((m) => m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);

  // Separate header/footer nav links from primary body/form flow links
  const bodyOnly = text
    .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, " ")
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ");

  const hasSharedLayout =
    /<(?:header|nav|footer)\b/i.test(text) ||
    /\b(?:Layout|BaseLayout|Shell|PageLayout|SiteHeader|Navbar)\b/.test(text);

  const navTargets = new Set();
  for (const m of text.matchAll(/<(?:a|Link)\b[^>]*\b(?:href|to)\s*=\s*["']([^"']+)["']/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    if (t && t !== route) navTargets.add(t);
  }

  const flowTargets = [];
  for (const m of bodyOnly.matchAll(/<(?:a|Link)\b[^>]*\b(?:href|to)\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:a|Link)>/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    const label = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (t && t !== route) flowTargets.push({ target: t, label, kind: "cta" });
  }
  for (const m of text.matchAll(/<form\b[^>]*\baction\s*=\s*["']([^"']+)["']/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    if (t && t !== route) flowTargets.push({ target: t, label: "form submit", kind: "form" });
  }
  for (const m of text.matchAll(/\b(?:navigate|router\.push|redirect|window\.location\.href\s*=)\s*\(?\s*["']([^"']+)["']/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    if (t && t !== route) flowTargets.push({ target: t, label: "redirect", kind: "redirect" });
  }
  if (isRedirectStub) {
    const metaTarget = text.match(/content\s*=\s*["'][^"']*url=([^"'\s>]+)/i);
    const t = metaTarget ? normalizeRouteTarget(metaTarget[1], route) : null;
    if (t && t !== route) flowTargets.push({ target: t, label: "meta redirect", kind: "redirect" });
  }

  const formFields = [];
  for (const m of text.matchAll(/<(?:input|select|textarea)\b([^>]*)>/gi)) {
    const attrs = m[1];
    const typeMatch = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i);
    const type = (typeMatch ? typeMatch[1] : "text").toLowerCase();
    if (type === "hidden" || type === "submit" || type === "button") continue;
    const nameMatch = attrs.match(/\b(?:name|id|autoComplete|placeholder)\s*=\s*["']([^"']+)["']/i);
    if (nameMatch) formFields.push(nameMatch[1].toLowerCase().replace(/[^a-z0-9]/g, ""));
  }

  const ctaLabels = [...bodyOnly.matchAll(/<(?:button|a|Link)\b[^>]*>([\s\S]*?)<\/(?:button|a|Link)>/gi)]
    .map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0 && l.length < 60);

  const isSafeguard =
    SAFEGUARD_ROUTE_RE.test(route) ||
    formFields.some((f) => /password|otp|token|consent|agree|card|cvv/i.test(f)) ||
    /\b(?:consent|privacy policy|terms of service|payment|billing|two-factor|verify your email)\b/i.test(bodyOnly) ||
    (DESTRUCTIVE_RE.test(title) && /confirm/i.test(bodyOnly));

  const isCompletion = COMPLETION_ROUTE_RE.test(route);
  const words = extractVisibleWords(bodyOnly);

  return {
    id: route,
    path,
    route,
    title,
    isRedirectStub,
    isSafeguard,
    isCompletion,
    hasSharedLayout,
    hasForm: /<form\b/i.test(text) || formFields.length > 0,
    formFields: [...new Set(formFields)],
    headings,
    ctaLabels,
    navTargets: [...navTargets],
    flowTargets,
    wordCount: words.length,
    isSettings: /\/(?:settings|preferences|options|config)\b/i.test(route),
  };
}

function buildResponsibilities(tree, profile) {
  const paths = Array.isArray(tree?.paths) ? tree.paths : [];
  const files = tree?.files || {};
  const pkg = typeof files["package.json"] === "string" ? safeJson(files["package.json"]) : null;
  const allDeps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const pyDeps = `${files["requirements.txt"] || ""}\n${files["pyproject.toml"] || ""}`.toLowerCase();

  const buckets = [];
  const repoPathsOnly = (p) => profile.fileRoles[p] !== "test" && profile.fileRoles[p] !== "fixture";

  // Subsystem detection built from composable characteristics & generic structural roles
  const hasChar = (id) => Array.isArray(profile?.characteristics) && profile.characteristics.some((c) => c.id === id);
  const handlerFiles = paths.filter((p) => repoPathsOnly(p) && /(?:^|\/)(?:src\/)?(?:handlers?|events|commands|listeners|bot)[^/]*(?:\/|$)/i.test(p));
  const extLoaderFiles = paths.filter((p) => {
    if (!repoPathsOnly(p)) return false;
    if (/(?:^|\/)(?:info|plugin|manifest|module|extension|addon)\.json$/i.test(p)) return true;
    const text = String(tree?.files?.[p] || "");
    return /\b(?:readdir|readdirSync)\b/.test(text) && /\b(?:import\s*\(|require\s*\()/.test(text);
  });
  const serverApiFiles = paths.filter(
    (p) =>
      repoPathsOnly(p) &&
      (profile.fileRoles[p] === "framework-entrypoint" || /(?:^|\/)(?:api|routes|controllers|server|web)\//i.test(p))
  );

  if (
    hasChar("chat-bot-interface") ||
    hasChar("dynamic-plugin-host") ||
    hasChar("extension-module-pack") ||
    profile.applicationType === "modular-bot-platform" ||
    profile.applicationType === "chat-bot-service" ||
    profile.applicationType === "extension-plugin-repo"
  ) {
    const countLabel = (n, singular, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;
    if (handlerFiles.length > 0 || hasChar("chat-bot-interface")) {
      const cnt = Math.max(1, handlerFiles.length);
      buckets.push({ id: "bot-core", label: "Bot & Command Interface", detail: countLabel(cnt, "handler module"), fileCount: cnt });
    }
    if (extLoaderFiles.length > 0 || hasChar("dynamic-plugin-host") || hasChar("extension-module-pack")) {
      const cnt = Math.max(1, extLoaderFiles.length);
      buckets.push({ id: "extensions", label: "Module & Extension Layer", detail: countLabel(cnt, "module/manifest file"), fileCount: cnt });
    }
    if (serverApiFiles.length > 0 || hasChar("http-api-server")) {
      const cnt = Math.max(1, serverApiFiles.length);
      buckets.push({ id: "web-admin", label: "HTTP Server & Routes", detail: countLabel(cnt, "server/route file"), fileCount: cnt });
    }
    const dbFiles = paths.filter((p) => repoPathsOnly(p) && /(?:db|database|sqlite|prisma|drizzle|mongoose|store|models?)/i.test(p));
    if (dbFiles.length > 0 || hasChar("database-persistence") || /sqlite|prisma|drizzle|mongoose/i.test(Object.keys(allDeps).join(" "))) {
      buckets.push({ id: "data", label: "State & Persistence", detail: countLabel(Math.max(1, dbFiles.length), "storage module"), fileCount: Math.max(1, dbFiles.length) });
    }
    const testFiles = paths.filter((p) => profile.fileRoles[p] === "test");
    if (testFiles.length > 0) {
      buckets.push({ id: "tests", label: "Automated Checks", detail: countLabel(testFiles.length, "test file"), fileCount: testFiles.length });
    }
    const edges = [];
    const has = (id) => buckets.some((b) => b.id === id);
    if (has("bot-core") && has("extensions")) edges.push(["bot-core", "extensions"]);
    if (has("web-admin") && has("extensions")) edges.push(["web-admin", "extensions"]);
    if (has("bot-core") && has("data")) edges.push(["bot-core", "data"]);
    if (has("web-admin") && has("data")) edges.push(["web-admin", "data"]);
    if (has("extensions") && has("data")) edges.push(["extensions", "data"]);
    if (buckets.length >= 2) return { nodes: buckets.slice(0, 6), edges };
  }

  const uiFiles = paths.filter((p) => /\.(?:html?|astro|jsx|tsx|vue|svelte|css)$/i.test(p) && profile.fileRoles[p] !== "test" && profile.fileRoles[p] !== "fixture");
  const apiFiles = paths.filter((p) => profile.fileRoles[p] === "framework-entrypoint" || /(?:^|\/)(?:api|routes|controllers|handlers|server)\//i.test(p));
  const authFiles = paths.filter((p) => /(?:auth|login|session|rbac|permission|token|oauth|passkey|middleware)/i.test(p) && profile.fileRoles[p] !== "test");
  const dataFiles = paths.filter((p) => /(?:db|database|sqlite|prisma|supabase|mongo|schema|models?|store|migrations?)/i.test(p) && profile.fileRoles[p] !== "test");
  const payFiles = paths.filter((p) => /(?:stripe|checkout|billing|payment|invoice|webhook)/i.test(p) && profile.fileRoles[p] !== "test");
  const testFiles = paths.filter((p) => profile.fileRoles[p] === "test");

  const countLabel = (n, singular, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;
  if (uiFiles.length > 0) {
    buckets.push({ id: "ui", label: "Screens & Pages", detail: countLabel(uiFiles.length, "interface file"), fileCount: uiFiles.length });
  } else if (profile.applicationType === "cli-application") {
    buckets.push({ id: "cli", label: "Command Interface", detail: "Terminal commands & prompts", fileCount: paths.filter((p) => /\.py$/i.test(p)).length });
  }
  if (authFiles.length > 0) {
    buckets.push({ id: "auth", label: "Accounts & Access", detail: countLabel(authFiles.length, "access control file"), fileCount: authFiles.length });
  }
  if (apiFiles.length > 0 || profile.applicationType === "api-service") {
    const apiCount = Math.max(apiFiles.length, 1);
    buckets.push({ id: "api", label: "Server & API Logic", detail: countLabel(apiCount, "request handler"), fileCount: apiCount });
  }
  if (dataFiles.length > 0 || /sqlite|prisma|supabase|mongoose|sqlalchemy/i.test(pyDeps + Object.keys(allDeps).join(" "))) {
    const dataCount = Math.max(dataFiles.length, 1);
    buckets.push({ id: "data", label: "Data Storage", detail: countLabel(dataCount, "data/store module"), fileCount: dataCount });
  }
  if (payFiles.length > 0 || allDeps.stripe) {
    const payCount = Math.max(payFiles.length, 1);
    buckets.push({ id: "payments", label: "Payments & Billing", detail: countLabel(payCount, "billing module"), fileCount: payCount });
  }
  if (testFiles.length > 0) {
    buckets.push({ id: "tests", label: "Automated Checks", detail: countLabel(testFiles.length, "test file"), fileCount: testFiles.length });
  }

  const edges = [];
  const has = (id) => buckets.some((b) => b.id === id);
  if (has("ui") && has("auth")) edges.push(["ui", "auth"]);
  if (has("ui") && has("api")) edges.push(["ui", "api"]);
  if (has("ui") && has("payments")) edges.push(["ui", "payments"]);
  if (has("cli") && has("data")) edges.push(["cli", "data"]);
  if (has("api") && has("data")) edges.push(["api", "data"]);
  if (has("auth") && has("data")) edges.push(["auth", "data"]);
  if (has("payments") && has("api")) edges.push(["payments", "api"]);

  return { nodes: buckets.slice(0, 6), edges };
}

function buildCandidatePurpose({ tree, profile, pages }) {
  const files = tree?.files || {};
  const readme = String(files["README.md"] || files["readme.md"] || "");
  const pkg = typeof files["package.json"] === "string" ? safeJson(files["package.json"]) : null;
  const desc = pkg && typeof pkg.description === "string" ? pkg.description.trim() : "";

  const headingDesc = readme
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(
      (l) =>
        l.length > 20 &&
        l.length < 180 &&
        !l.startsWith("#") &&
        !l.startsWith("!") &&
        !l.startsWith("[") &&
        !l.startsWith("```") &&
        !l.startsWith("<") &&
        !l.startsWith("|") &&
        !l.startsWith("---") &&
        !/<[a-z]+[\s>]/i.test(l)
    );

  const sources = [];
  if (readme) sources.push("README.md");
  if (desc) sources.push("package.json");
  if (pages.length > 0) sources.push(`${pages.length} discovered page routes`);

  let summary;
  if (profile.applicationType === "civic-governance-app") {
    summary = "Members can review proposals, read published policies, manage membership details, and take part in branch decisions.";
  } else if (desc && desc.length > 15 && !/free browser-only risk scan/i.test(desc)) {
    summary = desc.endsWith(".") ? desc : `${desc}.`;
  } else if (headingDesc) {
    summary = headingDesc.endsWith(".") ? headingDesc : `${headingDesc}.`;
  } else if (pages.length > 0) {
    const names = pages.slice(0, 4).map((p) => p.title || p.route).join(", ");
    summary = `This web application exposes ${pages.length} discoverable user pages (${names}).`;
  } else if (profile.applicationType === "cli-application") {
    summary = "Users run this tool from a terminal command line to perform tasks and view results.";
  } else if (profile.applicationType === "developer-library-cli") {
    summary = "Developers import this library or CLI toolkit into other Python or JavaScript projects.";
  } else if (profile.applicationType === "api-service") {
    summary = "This backend service handles incoming requests and returns structured data to client apps.";
  } else {
    summary = "This software provides interactive screens and background logic in the supplied repository.";
  }

  return { summary, evidenceSources: sources };
}

export function runProductJourneysAnalysis({ tree, profile, commitSha = "default-branch" }) {
  const started = Date.now();
  const files = (tree && tree.files) || {};
  const paths = Object.keys(files).filter((p) => typeof files[p] === "string");

  const pagePaths = paths.filter((p) => {
    const role = profile?.fileRoles?.[p] || "production";
    if (role !== "production" && role !== "framework-entrypoint") return false;
    return PAGE_FILE_RE.test(p);
  }).sort();

  const pages = pagePaths.map((p) => extractPageDetails(p, files[p]));
  const pageByRoute = new Map(pages.map((p) => [p.route, p]));

  // Also add React Router <Route path="..."> nodes if no file-based pages exist
  if (pages.length === 0) {
    for (const p of paths) {
      if (profile?.fileRoles?.[p] !== "production" || !/\.(?:jsx|tsx|js|ts)$/i.test(p)) continue;
      const text = files[p];
      for (const m of text.matchAll(/<Route\b[^>]*\bpath\s*=\s*["']([^"']+)["']/gi)) {
        const route = normalizeRouteTarget(m[1], "/");
        if (route && !pageByRoute.has(route)) {
          const synthetic = extractPageDetails(p, text);
          synthetic.id = route;
          synthetic.route = route;
          synthetic.title = route === "/" ? "Home" : route.slice(1);
          synthetic.isSafeguard = SAFEGUARD_ROUTE_RE.test(route);
          synthetic.isCompletion = COMPLETION_ROUTE_RE.test(route);
          pages.push(synthetic);
          pageByRoute.set(route, synthetic);
        }
      }
    }
  }

  // Build deterministic graph edges
  const inboundCount = new Map(pages.map((p) => [p.route, 0]));
  const flowEdges = [];
  const allEdges = [];

  for (const page of pages) {
    for (const target of page.navTargets) {
      if (pageByRoute.has(target)) {
        inboundCount.set(target, (inboundCount.get(target) || 0) + 1);
        allEdges.push({ from: page.route, to: target, kind: "nav" });
      }
    }
    for (const edge of page.flowTargets) {
      if (pageByRoute.has(edge.target)) {
        inboundCount.set(edge.target, (inboundCount.get(edge.target) || 0) + 1);
        flowEdges.push({ from: page.route, to: edge.target, kind: edge.kind, label: edge.label });
        allEdges.push({ from: page.route, to: edge.target, kind: edge.kind, label: edge.label });
      }
    }
  }

  const evidence = [];
  const flaggedRoutes = new Set();

  // Heuristic 1: Unnecessary intermediate step (single-exit non-safeguard non-form interstitial)
  for (const page of pages) {
    if (page.isRedirectStub || page.isSafeguard || page.isCompletion || page.hasForm) continue;
    if (page.route === "/" || page.route === "/index") continue;
    const inCount = inboundCount.get(page.route) || 0;
    const uniqueFlowTargets = [...new Set(page.flowTargets.map((e) => e.target).filter((t) => pageByRoute.has(t)))];
    if (inCount >= 1 && uniqueFlowTargets.length === 1 && page.wordCount < 140 && page.ctaLabels.length <= 2) {
      flaggedRoutes.add(page.route);
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-unnecessary-intermediate",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "medium",
          confidence: "medium",
          title: `Intermediate screen "${page.title}" adds an extra click before ${uniqueFlowTargets[0]}`,
          summary: `Page ${page.route} (${page.path}) collects no form inputs, displays no required disclosure, and forwards users to ${uniqueFlowTargets[0]}.`,
          evidence: {
            deletion: `Send users directly to ${uniqueFlowTargets[0]} or merge the brief message into that destination page.`,
            consequence: "Extra transition screens increase drop-off without adding user value.",
            recommendedAction: `Route links directly to ${uniqueFlowTargets[0]} and remove the intermediate step if no legal or consent gate is required.`,
            verificationCriteria: ["Verify existing navigation links and redirects reach the destination directly without dead links."],
            journey: { nodes: [page.route, uniqueFlowTargets[0]], proposedPath: [uniqueFlowTargets[0]] },
          },
        })
      );
    }
  }

  // Heuristic 2: Repeated requests for the same information across connected form pages
  for (const edge of flowEdges) {
    const fromPage = pageByRoute.get(edge.from);
    const toPage = pageByRoute.get(edge.to);
    if (!fromPage || !toPage) continue;
    if (!fromPage.hasForm || !toPage.hasForm) continue;
    if (fromPage.isSafeguard && toPage.isSafeguard) continue;
    const shared = fromPage.formFields.filter((f) => toPage.formFields.includes(f) && !/csrf|token/i.test(f));
    if (shared.length >= 2) {
      flaggedRoutes.add(toPage.route);
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-repeated-info-request",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: toPage.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "medium",
          confidence: "high",
          title: `Users are asked for the same fields twice (${shared.slice(0, 3).join(", ")})`,
          summary: `${fromPage.route} and ${toPage.route} both collect [${shared.join(", ")}] in sequence.`,
          evidence: {
            deletion: `Carry [${shared.join(", ")}] forward from ${fromPage.route} or combine both steps into one form.`,
            consequence: "Re-typing the same details frustrates users and increases form abandonment.",
            recommendedAction: `Pre-fill or remove duplicate fields (${shared.join(", ")}) on ${toPage.route}.`,
            verificationCriteria: ["Complete the full flow end-to-end and verify submitted data reaches the backend once."],
            related: [{ path: fromPage.path }],
            journey: { nodes: [fromPage.route, toPage.route] },
          },
        })
      );
    }
  }

  // Heuristic 3: Multiple pages serving substantially the same purpose
  for (let i = 0; i < pages.length; i++) {
    for (let j = i + 1; j < pages.length; j++) {
      const a = pages[i];
      const b = pages[j];
      if (a.isRedirectStub || b.isRedirectStub || a.isSafeguard || b.isSafeguard) continue;
      const setA = new Set([...a.headings, ...a.formFields]);
      const setB = new Set([...b.headings, ...b.formFields]);
      if (setA.size < 2 || setB.size < 2) continue;
      const inter = [...setA].filter((x) => setB.has(x)).length;
      const union = new Set([...setA, ...setB]).size;
      if (union > 0 && inter / union >= 0.7) {
        flaggedRoutes.add(b.route);
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-overlapping-pages",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: b.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            confidence: "medium",
            title: `Pages ${a.route} and ${b.route} duplicate the same fields and headings`,
            summary: `${a.path} and ${b.path} share ${inter} of ${union} headings and form fields.`,
            evidence: {
              deletion: `Merge ${a.route} and ${b.route} into one screen unless each serves a distinct audience or permission level.`,
              consequence: "Duplicate pages confuse users about where to start and double maintenance effort.",
              recommendedAction: `Compare callers of ${a.route} and ${b.route}; consolidate into one canonical route and redirect the other if needed.`,
              verificationCriteria: ["Both navigation paths reach the single consolidated screen cleanly."],
              related: [{ path: a.path }],
            },
          })
        );
        break;
      }
    }
  }

  // Heuristic 4: Competing actions achieving the same result on one page
  for (const page of pages) {
    const byTarget = new Map();
    for (const edge of page.flowTargets) {
      if (edge.kind !== "cta") continue;
      const labels = byTarget.get(edge.target) || new Set();
      if (edge.label) labels.add(edge.label);
      byTarget.set(edge.target, labels);
    }
    for (const [target, labels] of byTarget) {
      if (target === "/") continue;
      if (labels.size >= 3) {
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-competing-actions",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: page.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            confidence: "medium",
            title: `${labels.size} competing links on ${page.route} lead to the same destination`,
            summary: `${page.path} displays ${labels.size} differently labelled links (${[...labels].slice(0, 3).join(", ")}) all pointing to ${target}.`,
            evidence: {
              deletion: `Keep one clear primary link to ${target} per task block and remove redundant duplicates.`,
              consequence: "Competing buttons make users pause to wonder if different labels lead to different outcomes.",
              recommendedAction: `Standardise the wording and keep a single clear call to action to ${target}.`,
              verificationCriteria: ["Inspect the page to verify the single primary action remains easy to find."],
            },
          })
        );
        break;
      }
    }
  }

  // Heuristic 5: Features without discoverable entry points & Dead ends (only when route graph has >= 3 pages and edges)
  if (pages.length >= 3 && allEdges.length >= 1) {
    for (const page of pages) {
      if (page.isRedirectStub || page.isSafeguard || page.isCompletion) continue;
      if (page.route === "/" || /\/(?:401|403|404|500|502|503|error|not-found|forbidden|unauthorized)\b/i.test(page.route)) continue;
      const inCount = inboundCount.get(page.route) || 0;
      if (inCount === 0 && !/\[.*\]/.test(page.route)) {
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-unreachable-feature",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: page.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "low",
            confidence: "medium",
            title: `Page ${page.route} has no discoverable inbound link`,
            summary: `Static route analysis found no link or redirect pointing to ${page.route} (${page.path}).`,
            evidence: {
              consequence: "Users may never discover this screen unless it is an intentional direct link or dynamic route.",
              recommendedAction: `Check whether ${page.route} is linked dynamically or from navigation. Add a menu link or remove the unused page.`,
              verificationCriteria: ["Confirm how users reach this page in the running app."],
            },
          })
        );
      }

      const outCount = page.navTargets.length + page.flowTargets.length;
      if (outCount === 0 && !page.hasSharedLayout && !page.hasForm) {
        flaggedRoutes.add(page.route);
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-dead-end",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: page.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: `Page ${page.route} ends with no navigation or next step`,
            summary: `${page.path} has no outgoing links, forms, or shared navigation header/footer.`,
            evidence: {
              consequence: "Visitors who land on this screen can get stuck with only the browser Back button.",
              recommendedAction: "Wrap the page in the shared site layout or add a clear link back to the main workflow.",
              verificationCriteria: ["Confirm the rendered page provides navigation back to home or the next step."],
            },
          })
        );
      }
    }
  }

  // Heuristic 6: Circular navigation in forced flow/redirect edges
  for (const e1 of flowEdges) {
    const rev = flowEdges.find((e2) => e2.from === e1.to && e2.to === e1.from);
    if (rev && e1.from < e1.to && (e1.kind !== "cta" || rev.kind !== "cta")) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-circular-navigation",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: pageByRoute.get(e1.from)?.path || e1.from,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          confidence: "medium",
          title: `Circular flow between ${e1.from} and ${e1.to}`,
          summary: `Body flow actions or redirects point back and forth between ${e1.from} and ${e1.to}.`,
          evidence: {
            consequence: "Users can loop between two screens without reaching completion.",
            recommendedAction: `Verify that ${e1.from} and ${e1.to} have a clear forward completion path rather than looping.`,
            verificationCriteria: ["Walk the flow from entry to completion and confirm no unexpected redirect loop occurs."],
          },
        })
      );
      break;
    }
  }

  // Heuristic 7: Redundant settings (> 12 controls) & unnecessary non-destructive confirmation & verbose task wrappers
  for (const page of pages) {
    if (page.isSettings && page.formFields.length > 12) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-redundant-settings",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "medium",
          title: `Settings page ${page.route} exposes ${page.formFields.length} separate inputs`,
          summary: `${page.path} presents ${page.formFields.length} distinct configuration controls on one screen.`,
          evidence: {
            deletion: "Remove options that do not meaningfully change user outcomes, or group essential controls cleanly.",
            consequence: "Too many switches overwhelm users and create edge-case combinations to maintain.",
            recommendedAction: "Review each setting with the deletion test: keep only options users actively need to change.",
            verificationCriteria: ["Confirm removing unused options preserves safe default behaviour."],
          },
        })
      );
    }

    if (!page.isSafeguard && !DESTRUCTIVE_RE.test(files[page.path]) && /confirm\s*\(\s*["'](?:are you sure|proceed|continue|view|save|export)/i.test(files[page.path])) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-unnecessary-confirmation",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "medium",
          title: `Confirmation prompt on reversible action in ${page.route}`,
          summary: `${page.path} prompts for confirmation on a non-destructive action.`,
          evidence: {
            deletion: "Perform reversible actions immediately with clear feedback instead of interrupting with a confirmation modal.",
            consequence: "Unnecessary confirmation prompts slow routine tasks and train users to click through warnings.",
            recommendedAction: "Remove confirmation prompts on safe reversible steps; keep confirmations strictly for destructive or billing actions.",
            verificationCriteria: ["Verify reversible actions complete in one click while destructive actions retain safeguards."],
          },
        })
      );
    }

    if (!page.isSafeguard && page.hasForm && page.formFields.length <= 2 && page.wordCount > 250) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-verbose-task-wrapper",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "medium",
          title: `Simple ${page.formFields.length}-field task on ${page.route} is surrounded by ${page.wordCount} words`,
          summary: `${page.path} wraps a simple 1-2 field form in more than 250 words of surrounding copy.`,
          evidence: {
            deletion: "Trim surrounding prose to 1-2 short sentences that tell users what they need to enter and what happens next.",
            consequence: "Long explanations push the form down the screen and obscure the main action.",
            recommendedAction: `Shorten explanatory copy around the form on ${page.route} while keeping required disclosures.`,
            verificationCriteria: ["Verify required terms, consent, or privacy notices remain visible."],
          },
        })
      );
    }
  }

  // Build existingVsProposed when a mapped flow has >= 2 connected steps and >= 1 flagged redundant step
  let existingVsProposed = null;
  if (pages.length >= 2 && flowEdges.length >= 1) {
    const startNode = pages.find((p) => p.route === "/" || (inboundCount.get(p.route) || 0) === 0) || pages[0];
    const currentPath = [startNode.route];
    const seen = new Set([startNode.route]);
    let cursor = startNode.route;
    while (currentPath.length < 6) {
      const next = flowEdges.find((e) => e.from === cursor && !seen.has(e.to));
      if (!next) break;
      currentPath.push(next.to);
      seen.add(next.to);
      cursor = next.to;
    }
    const simplified = currentPath.filter((r) => !flaggedRoutes.has(r) || r === currentPath[0] || r === currentPath.at(-1));
    if (currentPath.length >= 3 && simplified.length < currentPath.length) {
      existingVsProposed = {
        current: currentPath,
        proposed: simplified,
        note: "Proposed journey removes redundant intermediate or duplicate steps while keeping safeguards intact.",
      };
    }
  }

  const responsibilities = buildResponsibilities(tree, profile);
  const candidatePurpose = buildCandidatePurpose({ tree, profile, pages });
  const tasks = pages
    .filter((p) => !p.isRedirectStub)
    .slice(0, 8)
    .map((p) => ({ name: p.title || p.route, entryRoute: p.route, evidencePath: p.path, isSafeguard: p.isSafeguard }));

  const journeyConfidence = pages.length >= 2 && allEdges.length >= 1 ? "medium" : "low";
  const productModel = {
    candidatePurpose,
    responsibilities,
    tasks,
    journeyGraph: {
      nodes: pages.slice(0, 16).map((p) => ({
        id: p.route,
        label: p.title && p.title.length <= 28 ? p.title : p.route,
        route: p.route,
        path: p.path,
        isSafeguard: p.isSafeguard,
        isCompletion: p.isCompletion,
        isFlagged: flaggedRoutes.has(p.route),
        hasForm: p.hasForm,
      })),
      edges: allEdges.slice(0, 24),
      existingVsProposed,
      confidence: journeyConfidence,
      limitations:
        journeyConfidence === "low"
          ? "Routes or client-side navigation could not be fully mapped from static files alone; verify journeys in the running application."
          : "Journey graph reflects static routes, links, forms, and redirects in source files rather than live user session telemetry.",
    },
  };

  return {
    scannerRun: {
      tool: "product-journeys",
      version: "4.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length,
    },
    evidence,
    productModel,
  };
}
