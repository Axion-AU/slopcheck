/* Managed-platform configuration and client/server boundary scanner (#18).
 *
 * Profiles source-visible artefacts for Supabase, Firebase, Vercel, Cloudflare
 * Workers, Netlify, Replit, and client-exposed env prefixes without claiming
 * live deployed state or flagging legitimate public anon/publishable keys.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem, normalizeRepoPath } from "../schema.js";

function lineAt(text, index) {
  if (!text || index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}

export function runManagedPlatformScanner({ tree, profile, commitSha = "default-branch" } = {}) {
  const t0 = Date.now();
  const files = (tree && tree.files) || {};
  const paths = Array.isArray(tree && tree.paths) ? tree.paths.map(normalizeRepoPath) : Object.keys(files).map(normalizeRepoPath);

  const detectedPlatforms = new Set();
  const evidence = [];

  const supabaseMigrations = [];
  const ruleFiles = [];
  const deployConfigs = [];
  const clientSourceEntries = [];

  for (const rawPath of paths) {
    const p = normalizeRepoPath(rawPath);
    if (/(?:^|\/)supabase\//i.test(p)) detectedPlatforms.add("Supabase");
    if (/(?:^|\/)(?:firebase\.json|firestore\.rules|storage\.rules)$/i.test(p)) detectedPlatforms.add("Firebase");
    if (/(?:^|\/)vercel\.json$/i.test(p)) detectedPlatforms.add("Vercel");
    if (/(?:^|\/)netlify\.toml$/i.test(p)) detectedPlatforms.add("Netlify");
    if (/(?:^|\/)wrangler\.(?:jsonc?|toml)$/i.test(p)) detectedPlatforms.add("Cloudflare Workers");
    if (/(?:^|\/)\.replit$/i.test(p)) detectedPlatforms.add("Replit");

    if (typeof files[rawPath] !== "string") continue;
    const text = files[rawPath];
    if (/(?:^|\/)supabase\/migrations\/[^/]+\.sql$/i.test(p)) {
      supabaseMigrations.push({ path: p, text });
    }
    if (/(?:^|\/)(?:firestore|storage)\.rules$/i.test(p)) {
      ruleFiles.push({ path: p, text });
    }
    if (/(?:^|\/)(?:vercel\.json|netlify\.toml)$/i.test(p)) {
      deployConfigs.push({ path: p, text });
    }
    if (/\.(?:[cm]?[jt]sx?|astro|vue|svelte|html?)$/i.test(p) && !/(?:^|\/)(?:test|tests|__tests__|fixtures)\//i.test(p)) {
      clientSourceEntries.push({ path: p, text });
    }
  }

  // Also detect platforms from package.json dependencies if config files are absent
  if (typeof files["package.json"] === "string") {
    if (/@supabase\/supabase-js/i.test(files["package.json"])) detectedPlatforms.add("Supabase");
    if (/["']firebase["']|@firebase\//i.test(files["package.json"])) detectedPlatforms.add("Firebase");
  }

  // 1. Supabase migrations: CREATE TABLE without ENABLE ROW LEVEL SECURITY across migrations
  if (supabaseMigrations.length > 0) {
    const combinedSql = supabaseMigrations.map((m) => m.text).join("\n");
    const rlsEnabledTables = new Set();
    for (const m of combinedSql.matchAll(/ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_."]+)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi)) {
      rlsEnabledTables.add(m[1].replace(/"/g, "").toLowerCase());
    }
    const missingRls = [];
    for (const mig of supabaseMigrations) {
      for (const m of mig.text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_."]+)/gi)) {
        const table = m[1].replace(/"/g, "");
        const normTable = table.toLowerCase();
        const shortName = normTable.includes(".") ? normTable.split(".").pop() : normTable;
        if (!rlsEnabledTables.has(normTable) && !rlsEnabledTables.has(shortName) && !rlsEnabledTables.has(`public.${shortName}`)) {
          missingRls.push({ table, path: mig.path, startLine: lineAt(mig.text, m.index) });
        }
      }
    }
    if (missingRls.length > 0) {
      const first = missingRls[0];
      evidence.push(
        makeEvidenceItem({
          tool: { name: "managed-platform", version: "1.0.0" },
          ruleId: "platform-supabase-missing-rls",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path: first.path,
          startLine: first.startLine,
          fileRole: profile?.fileRoles?.[first.path] || "production",
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: `Supabase table${missingRls.length > 1 ? "s" : ""} created in migrations without Row Level Security (${missingRls.map((x) => x.table).slice(0, 3).join(", ")})`,
          summary: "Tables exposed via Supabase PostgREST without ENABLE ROW LEVEL SECURITY can be queried or modified with the public anon key unless restricted in the dashboard.",
          evidence: {
            related: missingRls.slice(1, 5).map((x) => ({ path: x.path, startLine: x.startLine })),
            consequence: "Unauthenticated or cross-tenant users may read or mutate table rows directly via the public Supabase API.",
            recommendedAction: "Add `ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;` and explicit `CREATE POLICY` rules in a Supabase migration, then verify active RLS status in the Supabase Dashboard (Table Editor / Policies). Ask a developer if service-only tables should be moved out of the `public` schema.",
            verificationCriteria: ["Confirm RLS is enabled on all public-schema tables in migrations and in the live Supabase Dashboard."],
          },
          triage: {
            status: "active",
            reason: "Observed in local SQL migration files only; live Supabase Dashboard policy overrides cannot be verified from source alone.",
          },
        })
      );
    }
  }

  // 2. Client-exposed privileged env names (VITE_*, NEXT_PUBLIC_*, PUBLIC_*)
  // Note: VITE_SUPABASE_ANON_KEY / NEXT_PUBLIC_SUPABASE_URL / PUBLISHABLE keys are legitimately public and NOT flagged.
  const privilegedEnvRe = /\b((?:VITE|NEXT_PUBLIC|PUBLIC|EXPO_PUBLIC)_[A-Z0-9_]*(?:SERVICE_ROLE|ADMIN_KEY|SECRET_KEY|PRIVATE_KEY|DATABASE_URL|SIGNING_SECRET|STRIPE_SECRET)[A-Z0-9_]*)\b/g;
  for (const entry of clientSourceEntries) {
    for (const m of entry.text.matchAll(privilegedEnvRe)) {
      const varName = m[1];
      evidence.push(
        makeEvidenceItem({
          tool: { name: "managed-platform", version: "1.0.0" },
          ruleId: "platform-client-privileged-env",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path: entry.path,
          startLine: lineAt(entry.text, m.index),
          fileRole: profile?.fileRoles?.[entry.path] || "production",
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: `Privileged credential variable ${varName} referenced with a client-bundle prefix`,
          summary: "Variables prefixed with VITE_, NEXT_PUBLIC_, PUBLIC_, or EXPO_PUBLIC_ are compiled into public browser JavaScript where anyone can extract them.",
          evidence: {
            snippet: varName,
            consequence: "Exposes admin/service-role credentials to every browser visitor, bypassing Row Level Security and server controls.",
            recommendedAction: `Move operations using ${varName} into a server route or Edge Function, rename the variable without the public client prefix, and rotate the exposed key in your platform dashboard.`,
            verificationCriteria: [`Confirm ${varName} does not appear in client-side source or built browser assets.`],
          },
        })
      );
      break;
    }
  }

  // 3. Firebase Firestore / Storage wide-open rules
  for (const rf of ruleFiles) {
    const openMatch = rf.text.match(/allow\s+(?:read\s*,\s*write|write)\s*:\s*if\s+true\b/i);
    if (openMatch) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "managed-platform", version: "1.0.0" },
          ruleId: "platform-firestore-open-rules",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path: rf.path,
          startLine: lineAt(rf.text, openMatch.index),
          fileRole: profile?.fileRoles?.[rf.path] || "production",
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: `Unrestricted Firebase access rule ("if true") in ${rf.path}`,
          summary: "The checked-in rules file permits unauthenticated writes (or reads and writes) for any client.",
          evidence: {
            snippet: openMatch[0],
            consequence: "Any internet user can overwrite or delete stored documents or files without signing in.",
            recommendedAction: "Replace `if true` with `request.auth != null` and per-owner checks (`request.auth.uid == resource.data.ownerId`), then confirm deployed rules in the Firebase Console.",
            verificationCriteria: ["Verify deployed rules in Firebase Console Rules tab and test unauthenticated access rejection."],
          },
          triage: {
            status: "active",
            reason: "Observed in checked-in rules file; confirm what is actively deployed in Firebase Console.",
          },
        })
      );
    }
  }

  // 4. Permissive CORS in Vercel / Netlify config
  for (const cfg of deployConfigs) {
    let flaggedCors = false;
    if (cfg.path.endsWith("vercel.json")) {
      try {
        const parsed = JSON.parse(cfg.text);
        for (const rule of Array.isArray(parsed?.headers) ? parsed.headers : []) {
          const hdrs = Array.isArray(rule?.headers) ? rule.headers : [];
          const hasWildcard = hdrs.some((h) => /^access-control-allow-origin$/i.test(h?.key || "") && String(h?.value || "").trim() === "*");
          const hasCreds = hdrs.some((h) => /^access-control-allow-credentials$/i.test(h?.key || "") && /^true$/i.test(String(h?.value || "").trim()));
          if (hasWildcard && hasCreds) {
            flaggedCors = true;
            break;
          }
        }
      } catch {
        /* ignore invalid JSON */
      }
    } else {
      const hasWildcardOrigin = /Access-Control-Allow-Origin\s*[:=]\s*["']?\*/i.test(cfg.text);
      const hasCredentials = /Access-Control-Allow-Credentials\s*[:=]\s*["']?true/i.test(cfg.text);
      flaggedCors = hasWildcardOrigin && hasCredentials;
    }
    if (flaggedCors) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "managed-platform", version: "1.0.0" },
          ruleId: "platform-permissive-cors",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path: cfg.path,
          startLine: lineAt(cfg.text, cfg.text.search(/Access-Control-Allow-Origin/i)),
          fileRole: profile?.fileRoles?.[cfg.path] || "config",
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          confidence: "medium",
          title: `Wildcard CORS origin combined with credentials in ${cfg.path}`,
          summary: "Combining Access-Control-Allow-Origin: * with Access-Control-Allow-Credentials: true is rejected by browsers or signals an overly permissive cross-origin policy.",
          evidence: {
            consequence: "Misconfigured CORS can block legitimate authenticated requests or expose API endpoints to unintended origins if echoed dynamically.",
            recommendedAction: "Restrict Access-Control-Allow-Origin to your exact production domain(s) in deployment headers.",
          },
        })
      );
    }
  }

  // 5. Informational summary when managed platforms are detected
  if (detectedPlatforms.size > 0) {
    const platformList = [...detectedPlatforms].sort();
    evidence.push(
      makeEvidenceItem({
        tool: { name: "managed-platform", version: "1.0.0" },
        ruleId: "platform-verification-boundaries",
        dimension: DIMENSIONS.SECRETS_SECURITY,
        commitSha,
        path: paths.find((p) => /(?:supabase|firebase|vercel|netlify|wrangler|\.replit)/i.test(p)) || "",
        fileRole: "config",
        classification: CLASSIFICATIONS.OBSERVATION,
        severity: "low",
        confidence: "high",
        title: `Managed platform profile: ${platformList.join(", ")}`,
        summary: "Source files alone cannot verify hosted dashboard environment variables, live database policies, auth provider redirect URLs, or custom domain TLS.",
        evidence: {
          consequence: "Settings configured only in a hosting or database dashboard remain invisible to repository scans.",
          recommendedAction: `In your ${platformList.join(" / ")} dashboard(s), verify production environment variables, auth redirect allowlists, and active database/storage policies.`,
        },
      })
    );
  }

  if (detectedPlatforms.size === 0 && evidence.length === 0) {
    return {
      scannerRun: {
        tool: "managed-platform",
        version: "1.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: Date.now() - t0,
        findingsCount: 0,
        reason: "No managed-platform configuration files detected.",
      },
      evidence: [],
      platforms: [],
    };
  }

  return {
    scannerRun: {
      tool: "managed-platform",
      version: "1.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - t0,
      findingsCount: evidence.length,
    },
    evidence,
    platforms: [...detectedPlatforms].sort(),
  };
}
