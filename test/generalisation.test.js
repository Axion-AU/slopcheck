import { test } from "node:test";
import assert from "node:assert/strict";

import { classifyRepository } from "../src/engine/classify.js";
import { runJsTsSemanticScanner } from "../src/engine/semantic/js-ts-ast.js";
import { runDeepPatternsScanner } from "../src/engine/scanners/deep-patterns.js";
import { analyseProjectRelationships, evaluateCommercialEligibility, RELATIONSHIP_STATUS } from "../src/project/relationships.js";
import { runCombinedSystemAnalysis, consolidateMultiRepoAssessment, computeSystemSnapshotDigest } from "../src/project/system-analysis.js";
import { buildReport } from "../src/report/report.js";
import { buildExecutiveOverview } from "../src/report/executive.js";
import { createApp } from "../src/worker.js";
import { makeEnv } from "./helpers.js";

function makeZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, content } of entries) {
    const nb = Buffer.from(name, "utf8");
    const db = Buffer.from(content, "utf8");
    let crc = 0xffffffff;
    for (let i = 0; i < db.length; i++) {
      crc ^= db[i];
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const lfh = Buffer.alloc(30 + nb.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(db.length, 18);
    lfh.writeUInt32LE(db.length, 22);
    lfh.writeUInt16LE(nb.length, 26);
    nb.copy(lfh, 30);
    localParts.push(lfh, db);

    const cdfh = Buffer.alloc(46 + nb.length);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(0x0800, 8);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(db.length, 20);
    cdfh.writeUInt32LE(db.length, 24);
    cdfh.writeUInt16LE(nb.length, 28);
    cdfh.writeUInt32LE(offset, 42);
    nb.copy(cdfh, 46);
    centralParts.push(cdfh);
    offset += lfh.length + db.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

test("metamorphic invariance: renamed identifiers, files, manifests, and helpers still trigger semantic AST rules", () => {
  const renamedTree = {
    paths: ["package.json", "lib/worker_alpha.ts", "lib/sync_alpha.ts", "lib/entry_alpha.ts"],
    files: {
      "package.json": JSON.stringify({ name: "opaque-runner" }),
      "lib/worker_alpha.ts": `
        import { execSync as runCmd } from 'node:child_process';
        import fs from 'node:fs';
        import path from 'node:path';
        export class SyncRunner {
          private scratchArea: string;
          constructor() {
            this.scratchArea = path.join('/var/run', 'tmp_work_slot');
          }
          async executeBatch(branchRef: string, rawCatalog: string) {
            await fs.promises.rm(this.scratchArea, { recursive: true, force: true });
            runCmd("git fetch origin " + branchRef);
            const catalog = JSON.parse(rawCatalog);
            for (const pluginRecord of catalog.addons) {
              const originDir = path.join(this.scratchArea, pluginRecord.folder);
              const deployTarget = path.join('/opt/plugins', pluginRecord.slug);
              fs.rmSync(deployTarget, { recursive: true, force: true });
              fs.cpSync(originDir, deployTarget, { recursive: true });
            }
          }
        }
      `,
      "lib/sync_alpha.ts": `
        import fs from 'node:fs';
        function persistDigestMap(filePath: string) {
          fs.writeFileSync(filePath, '{}');
        }
        export async function reconcileEndpoint(clientApi: any, pluginTable: Map<string, any>, items: any[]) {
          for (const it of items) {
            const mod = await import('./' + it.name);
            pluginTable.set(it.name, mod);
          }
          persistDigestMap('.state-digest.json');
          await clientApi.patch('/remote/endpoints', { body: items });
        }
      `,
      "lib/entry_alpha.ts": `
        export const GATEWAY_SECRET = import.meta.env.GATEWAY_SECRET ?? 'non_secret_hardcoded_value_xyz';
        async function applyUpgrade(ok: boolean) {
          if (!ok) return false;
          return true;
        }
        applyUpgrade(false).then(() => process.exit(0));
      `,
    },
  };

  const profile = classifyRepository(renamedTree);
  const ast = runJsTsSemanticScanner({ tree: renamedTree, profile });
  const ids = new Set(ast.evidence.map((e) => e.ruleId));

  for (const expected of [
    "shell-command-injection",
    "hardcoded-fallback-credential",
    "unvalidated-manifest-path",
    "sync-subprocess-in-async",
    "shared-temp-dir-race",
    "non-transactional-module-replace",
    "cli-unconditional-zero-exit",
    "cache-persisted-before-remote-sync",
    "silent-registry-collision",
  ]) {
    assert.ok(ids.has(expected), `Metamorphic test missed ${expected}; got [${[...ids].join(", ")}]`);
  }
});

test("counterfactual safety: safe implementations of every AST pattern produce zero false positives", () => {
  const safeTree = {
    paths: ["package.json", "src/safe.ts"],
    files: {
      "package.json": JSON.stringify({ name: "safe-service" }),
      "src/safe.ts": `
        import { execFile, execFileSync } from 'node:child_process';
        import fs from 'node:fs';
        import path from 'node:path';
        import { promisify } from 'node:util';

        const execFileAsync = promisify(execFile);
        const SIGNING_KEY = process.env.SIGNING_KEY;
        if (!SIGNING_KEY) throw new Error('SIGNING_KEY is required');

        export function runStaticSyncHelper() {
          return execFileSync('git', ['status', '--short'], { encoding: 'utf8' });
        }

        export async function safeSyncAndLoad(remoteUrl: string, rawJson: string, entries: any[]) {
          const sandboxDir = await fs.promises.mkdtemp('/tmp/work-');
          try {
            await execFileAsync('git', ['clone', '--', remoteUrl, sandboxDir]);
            const parsed = JSON.parse(rawJson);
            const registry = new Map<string, unknown>();
            for (const item of parsed.modules) {
              const target = path.resolve(sandboxDir, item.relPath);
              const rel = path.relative(sandboxDir, target);
              if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Traversal blocked');
              const content = fs.readFileSync(target, 'utf8');
              if (registry.has(item.name)) throw new Error('Duplicate');
              registry.set(item.name, content);
            }
            const res = await fetch('https://example.invalid/sync', { method: 'POST', body: '[]' });
            if (res.ok) fs.writeFileSync('.synced.json', 'ok');
            return true;
          } finally {
            await fs.promises.rm(sandboxDir, { recursive: true, force: true });
          }
        }

        safeSyncAndLoad('https://github.com/a/b', '{}', []).then((ok) => process.exit(ok ? 0 : 1));
      `,
    },
  };

  const profile = classifyRepository(safeTree);
  const ast = runJsTsSemanticScanner({ tree: safeTree, profile });
  assert.equal(ast.evidence.length, 0, `Expected 0 findings on counterfactual safe code, got ${ast.evidence.map((e) => e.ruleId).join(", ")}`);
});

test("composable classification refuses single-dependency assumptions and reports C partial coverage honestly", () => {
  // Simple discord.js bot without dynamic loader -> chat-bot-service, NOT modular-bot-platform
  const simpleBot = classifyRepository({
    paths: ["package.json", "src/bot.ts"],
    files: {
      "package.json": JSON.stringify({ name: "simple-bot", dependencies: { "discord.js": "^14.0.0", stripe: "^15.0.0" } }),
      "src/bot.ts": `import { Client, GatewayIntentBits } from 'discord.js'; export const c = new Client({ intents: [GatewayIntentBits.Guilds] });`,
    },
  });
  assert.equal(simpleBot.applicationType, "chat-bot-service");
  assert.ok(!simpleBot.characteristics.some((c) => c.id === "payment-integration"), "Lone stripe dependency must not imply payment integration");

  // C codebase reports partial language coverage honestly
  const cRepo = classifyRepository({
    paths: ["Makefile", "src/btree.c", "src/btree.h"],
    files: {
      "Makefile": "all:\n\tcc -O2 src/btree.c",
      "src/btree.c": "#include \"btree.h\"\nint main(void) { return 0; }\n",
      "src/btree.h": "#ifndef BTREE_H\n#define BTREE_H\n#endif\n",
    },
  });
  assert.ok(cRepo.languages.includes("C"));
  assert.ok(cRepo.languageCoverage.partial.includes("C"));
  assert.match(cRepo.languageCoverage.unsupportedNotice, /Partial static coverage for C/);
});

test("realistic unrelated multi-file controls sharing frameworks, /api/health, User model, and aliases remain unrelated", () => {
  const botA = {
    id: "org-one/ticket-bot",
    name: "org-one/ticket-bot",
    paths: ["package.json", "tsconfig.json", "info.json", "src/bot.ts", "src/web/routes.ts", "src/models/user.ts"],
    files: {
      "package.json": JSON.stringify({ name: "ticket-bot", dependencies: { "discord.js": "^14.15.0", express: "^4.19.0", "better-sqlite3": "^11.0.0" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["src/*"] } } }),
      "info.json": JSON.stringify({ name: "ticket-bot", version: "1.0.0" }),
      "src/bot.ts": `import '@/utils';\nexport const deskTicketCount = 1;`,
      "src/web/routes.ts": `app.get('/api/health', () => {});`,
      "src/models/user.ts": `export interface User { id: string; email: string; }`,
    },
  };
  const botB = {
    id: "org-two/moderation-bot",
    name: "org-two/moderation-bot",
    paths: ["package.json", "tsconfig.json", "info.json", "src/bot.ts", "src/web/routes.ts", "src/models/user.ts"],
    files: {
      "package.json": JSON.stringify({ name: "moderation-bot", dependencies: { "discord.js": "^14.15.0", express: "^4.19.0", "better-sqlite3": "^11.0.0" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["src/*"] } } }),
      "info.json": JSON.stringify({ name: "moderation-bot", version: "2.0.0" }),
      "src/bot.ts": `import '@/utils';\nfetch('/api/health');\nexport const muteBanThreshold = 5;`,
      "src/web/routes.ts": `app.get('/api/users', () => {});`,
      "src/models/user.ts": `export interface User { id: string; email: string; }`,
    },
  };

  const rel = analyseProjectRelationships([botA, botB]);
  assert.equal(rel.edges[0].status, RELATIONSHIP_STATUS.UNRELATED);
  assert.equal(rel.systemCoherent, false);
  const elig = evaluateCommercialEligibility(rel);
  assert.equal(elig.eligible, false);
  assert.equal(elig.code, "unrelated_repositories");
});

test("reusable library dependency requires clarification alone and separates independent consumers", () => {
  const lib = {
    id: "pkg/shared-money",
    name: "pkg/shared-money",
    paths: ["package.json", "src/index.ts"],
    files: {
      "package.json": JSON.stringify({ name: "@acme/money", exports: { ".": "./src/index.ts" } }),
      "src/index.ts": "export const toCents = (v: number) => Math.round(v * 100);",
    },
  };
  const appOne = {
    id: "org/app-one",
    name: "org/app-one",
    paths: ["package.json", "src/server.ts"],
    files: {
      "package.json": JSON.stringify({ name: "app-one", scripts: { start: "node src/server.ts" }, dependencies: { "@acme/money": "^1.0.0" } }),
      "src/server.ts": "export interface LeaseRecord { parcelId: string; expiryIso: string; }\napp.get('/api/leases/active', () => {});",
    },
  };

  const relNoClar = analyseProjectRelationships([lib, appOne]);
  assert.equal(relNoClar.edges[0].status, RELATIONSHIP_STATUS.AMBIGUOUS);
  assert.equal(evaluateCommercialEligibility(relNoClar).code, "clarification_required");

  const relWithClar = analyseProjectRelationships([appOne, lib], {
    clarifications: { "org/app-one<->pkg/shared-money": "Private internal library built strictly for app-one" },
  });
  assert.equal(relWithClar.edges[0].status, RELATIONSHIP_STATUS.PROBABLE);
  assert.equal(evaluateCommercialEligibility(relWithClar, { clarificationNote: "Private internal lib" }).eligible, true);
});

test("permutation invariance: system profile & triage remain identical regardless of repo order", async () => {
  const stubTiny = {
    id: "a-tiny-config",
    name: "a-tiny-config",
    sourceKind: "zip",
    paths: ["package.json", "config.js"],
    files: {
      "package.json": JSON.stringify({ name: "tiny-cfg", version: "1.0.0" }),
      "config.js": "export const BOT_CHANNEL_MAP = {};\nexport const API_SECRET = process.env.API_SECRET || 'hardcoded-secret-999';\nfetch('/api/orders/list');\n",
    },
  };
  const largeBot = {
    id: "z-large-bot",
    name: "z-large-bot",
    sourceKind: "github",
    paths: ["package.json", "src/bot.ts", "src/loader.ts", "src/api.ts"],
    files: {
      "package.json": JSON.stringify({ name: "z-bot", dependencies: { "discord.js": "^14.0.0" } }),
      "src/bot.ts": `import { Client, GatewayIntentBits } from 'discord.js';\nexport const b = new Client({ intents: [GatewayIntentBits.Guilds] });`,
      "src/loader.ts": `import fs from 'fs';\nexport async function load() { for (const f of fs.readdirSync('./mods')) await import(f); }`,
      "src/api.ts": `app.get('/api/orders/list', () => {});`,
    },
  };

  const pTiny = classifyRepository(stubTiny);
  const pLarge = classifyRepository(largeBot);
  const aTiny = { profile: pTiny, commitSha: "zip-1", scannerRuns: [], triaged: { items: runJsTsSemanticScanner({ tree: stubTiny, profile: pTiny, commitSha: "zip-1" }).evidence, workingWell: [] }, sourceFiles: 1, testFiles: 0 };
  const aLarge = { profile: pLarge, commitSha: "abc1234", scannerRuns: [], triaged: { items: [], workingWell: [] }, sourceFiles: 3, testFiles: 0 };

  const rel1 = analyseProjectRelationships([stubTiny, largeBot]);
  const sys1 = runCombinedSystemAnalysis({ repositories: [stubTiny, largeBot], featureProfiles: rel1.profiles, relationships: rel1 });
  const c1 = await consolidateMultiRepoAssessment({ submission: { repositories: [stubTiny, largeBot] }, relationships: rel1, perRepoAssessments: [aTiny, aLarge], systemAnalysis: sys1 });

  const rel2 = analyseProjectRelationships([largeBot, stubTiny]);
  const sys2 = runCombinedSystemAnalysis({ repositories: [largeBot, stubTiny], featureProfiles: rel2.profiles, relationships: rel2 });
  const c2 = await consolidateMultiRepoAssessment({ submission: { repositories: [largeBot, stubTiny] }, relationships: rel2, perRepoAssessments: [aLarge, aTiny], systemAnalysis: sys2 });

  assert.equal(c1.profile.applicationType, "modular-bot-platform");
  assert.equal(c1.profile.applicationType, c2.profile.applicationType);
  assert.deepEqual(c1.profile.roleCounts, c2.profile.roleCounts);
  assert.equal(c1.triaged.confirmedDefects.length, c2.triaged.confirmedDefects.length);
  assert.equal(c1.commitSha, c2.commitSha);
});

test("server-side commercial enforcement rejects unrelated multi-repo ZIPs at POST /api/intake", async () => {
  const app = createApp();
  const env = makeEnv({ ANALYSIS_MODE: "async" });

  const badZip = makeZipBuffer([
    { name: "proj-a/package.json", content: JSON.stringify({ name: "bakery-site", scripts: { start: "node index.js" } }) },
    { name: "proj-a/index.js", content: "export const bread = 'sourdough'; app.get('/api/bakery/menu', () => {});" },
    { name: "proj-b/package.json", content: JSON.stringify({ name: "yacht-telemetry", scripts: { start: "node app.js" } }) },
    { name: "proj-b/app.js", content: "export const windKnot = 12; app.get('/api/nautical/buoys', () => {});" },
  ]);

  const fd = new FormData();
  fd.set("metadata", JSON.stringify({ tierId: "slopcheck", urls: [] }));
  fd.set("archive", new Blob([badZip], { type: "application/zip" }), "unrelated-bundle.zip");

  const res = await app(new Request("https://slopcheck.example/api/intake", { method: "POST", body: fd }), env);
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.ok, false);
  assert.equal(body.code, "unrelated_repositories");
});

test("dependency scope classification separates @types/* and dev tooling from shared runtime dependencies", () => {
  const host = {
    id: "org/bot-host",
    name: "org/bot-host",
    paths: ["package.json", "src/index.ts", "src/modules.ts"],
    files: {
      "package.json": JSON.stringify({
        name: "bot-host",
        dependencies: { "discord.js": "^14.16.0", zod: "^3.23.0" },
        devDependencies: { "@types/node": "^18.0.0", eslint: "^8.57.0" },
      }),
      "src/index.ts": "import { Client } from 'discord.js'; export class HostBot {} export const infoJson = 'info.json';",
      "src/modules.ts": "import fs from 'node:fs'; fs.readdirSync('./modules');",
    },
  };
  const ext = {
    id: "org/bot-ext",
    name: "org/bot-ext",
    paths: ["package.json", "info.json", "src/mod.ts"],
    files: {
      "package.json": JSON.stringify({
        name: "bot-ext",
        dependencies: { "bot-host": "file:../bot-host", zod: "^4.0.0" },
        devDependencies: { "@types/node": "^22.0.0", eslint: "^9.0.0" },
      }),
      "info.json": JSON.stringify({ id: "mod-a", entry: "src/mod.ts" }),
      "src/mod.ts": "import { HostBot } from 'bot-host'; export default function init(h: HostBot) {}",
    },
  };
  const rel = analyseProjectRelationships([host, ext]);
  const sys = runCombinedSystemAnalysis({ repositories: [host, ext], featureProfiles: rel.profiles, relationships: rel });

  const typesDrift = sys.evidence.find((e) => e.ruleId === "system-cross-repo-types-drift");
  const devDrift = sys.evidence.find((e) => e.ruleId === "system-cross-repo-dev-dep-drift");
  const runtimeDrift = sys.evidence.find((e) => e.ruleId === "system-cross-repo-dep-drift");

  assert.ok(typesDrift, "expected system-cross-repo-types-drift for @types/node");
  assert.equal(typesDrift.classification, "observation");
  assert.doesNotMatch(typesDrift.title + typesDrift.summary, /Shared runtime dependency|native ABI mismatch/i);

  assert.ok(devDrift, "expected system-cross-repo-dev-dep-drift for eslint");
  assert.equal(devDrift.classification, "observation");

  assert.ok(runtimeDrift, "expected system-cross-repo-dep-drift for zod runtime package");
  assert.match(runtimeDrift.title, /zod/);
  assert.equal(runtimeDrift.classification, "confirmed_defect");
});

test("credential reachability calibrates guarded fallback env literals to inferred_risk citing the startup guard", () => {
  const guardedTree = {
    paths: ["package.json", "src/index.ts", "src/config.ts"],
    files: {
      "package.json": JSON.stringify({ name: "guarded-svc" }),
      "src/index.ts": `
        export function boot() {
          if (process.env.BOT_TOKEN && process.env.API_KEY) {
            return startAdminServer();
          }
          return startSetupServer();
        }
        function startAdminServer() {}
        function startSetupServer() {}
      `,
      "src/config.ts": `export const CONFIG = { API_KEY: process.env.API_KEY || "generate-a-secure-key-now" };`,
    },
  };
  const profile = classifyRepository(guardedTree);
  const astOut = runJsTsSemanticScanner({ tree: guardedTree, profile, commitSha: "deadbee" });
  const dpOut = runDeepPatternsScanner({ tree: guardedTree, profile, commitSha: "deadbee", manifestOnly: false });

  for (const out of [astOut, dpOut]) {
    const cred = out.evidence.find((e) => e.ruleId === "hardcoded-fallback-credential");
    assert.ok(cred, "expected hardcoded-fallback-credential");
    assert.equal(cred.classification, "inferred_risk");
    assert.equal(cred.severity, "medium");
    assert.ok(cred.evidence.related?.some((r) => r.path === "src/index.ts"), "expected guard reference");
  }

  const indirectGuardedTree = {
    paths: ["package.json", "src/index.ts", "src/config.ts"],
    files: {
      "package.json": JSON.stringify({ name: "indirect-guarded-svc" }),
      "src/index.ts": `
        export function boot() {
          const hasRequiredEnv = Boolean(process.env.BOT_TOKEN && process.env.API_KEY);
          if (!hasRequiredEnv) return startSetupServer();
          return startAdminServer();
        }
        function startAdminServer() {}
        function startSetupServer() {}
      `,
      "src/config.ts": `export const CONFIG = { API_KEY: process.env.API_KEY || "generate-a-secure-key-now" };`,
    },
  };
  const indProf = classifyRepository(indirectGuardedTree);
  for (const out of [
    runJsTsSemanticScanner({ tree: indirectGuardedTree, profile: indProf, commitSha: "deadbee" }),
    runDeepPatternsScanner({ tree: indirectGuardedTree, profile: indProf, commitSha: "deadbee", manifestOnly: false }),
  ]) {
    const cred = out.evidence.find((e) => e.ruleId === "hardcoded-fallback-credential");
    assert.ok(cred, "expected indirect guarded hardcoded-fallback-credential");
    assert.equal(cred.classification, "inferred_risk");
    assert.equal(cred.severity, "medium");
    assert.ok(cred.evidence.related?.some((r) => r.path === "src/index.ts"), "expected indirect guard ref");
  }
});

test("executive simplifications preserve distinct duplicate-implementation titles without duplicates", () => {
  const overview = buildExecutiveOverview({
    classification: { applicationType: "modular-bot-platform", characteristics: [{ id: "chat-bot-interface" }] },
    adjudicated: { immediateActions: [], investigations: [], workingWell: [] },
    backlog: {
      tickets: [],
      simplifications: [
        { ruleId: "duplicate-implementation", area: "engineering", title: "calculateDynamicTimer has matching implementations", why: "Both copies behave the same." },
        { ruleId: "duplicate-implementation", area: "engineering", title: "checkInstantResolution has matching implementations", why: "Both copies behave the same." },
      ],
    },
  });
  assert.equal(overview.simplifications.length, 2);
  assert.equal(overview.simplifications[0].title, "calculateDynamicTimer has matching implementations");
  assert.equal(overview.simplifications[1].title, "checkInstantResolution has matching implementations");
});

test("deduplication removes duplicate mutating-build-script tickets, non-web prompts omit sign-in/consent, and snapshot digests are valid 64-hex", async () => {
  const botTree = {
    paths: ["package.json", "src/bot.ts"],
    files: {
      "package.json": JSON.stringify({
        name: "cli-bot",
        scripts: { build: "eslint --fix . && tsc", test: 'echo "Error: no test specified" && exit 1' },
        dependencies: { "discord.js": "^14.16.0" },
      }),
      "src/bot.ts": "import { Client, GatewayIntentBits } from 'discord.js'; export const b = new Client({ intents: [GatewayIntentBits.Guilds] });",
    },
  };
  const profile = classifyRepository(botTree);
  const dpOut = runDeepPatternsScanner({ tree: botTree, profile, commitSha: "1234567", manifestOnly: true });
  const assessment = {
    version: "4.2.0",
    commitSha: "1234567",
    assessmentProfile: "standard-79",
    profile,
    scannerRuns: [dpOut.scannerRun],
    triaged: {
      items: dpOut.evidence,
      confirmedDefects: dpOut.evidence.filter((e) => e.classification === "confirmed_defect"),
      inferredRisks: dpOut.evidence.filter((e) => e.classification === "inferred_risk"),
      recommendedSimplifications: dpOut.evidence.filter((e) => e.classification === "recommended_simplification"),
      optionalImprovements: [],
      observations: [],
      workingWell: [],
      coverageGaps: [],
    },
    sourceFiles: 1,
    testFiles: 0,
  };
  const report = buildReport({
    repo: { owner: "acme", repo: "cli-bot" },
    tree: { ...botTree, snapshot: { kind: "Multi-repository system", sha256: "2-repositories" } },
    orderId: "ord_test",
    assessment,
  });

  const mutatingTickets = report.backlog.tickets.filter((t) =>
    t.tools.some((tool) => tool.includes("mutating-build-script")) || /mutating auto-fix/i.test(t.title)
  );
  assert.equal(mutatingTickets.length, 1, "mutating-build-script must produce exactly one consolidated ticket");
  assert.doesNotMatch(report.executive.startingPrompt, /sign-in,\s*consent/i);
  assert.ok(!report.backlogMarkdown.includes("2-repositories"), "placeholder SHA-256 must not be rendered");
  assert.ok(report.executive.simplifications.every((s) => !/Check whether two copies can share one set of rules/.test(s.title)));

  const d1 = await computeSystemSnapshotDigest([
    { name: "b/repo", commitSha: "bbb", archiveSha256: "222", treeFiles: 10, bytesRead: 500 },
    { name: "a/repo", commitSha: "aaa", archiveSha256: "111", treeFiles: 20, bytesRead: 900 },
  ]);
  const d2 = await computeSystemSnapshotDigest([
    { name: "a/repo", commitSha: "aaa", archiveSha256: "111", treeFiles: 20, bytesRead: 900 },
    { name: "b/repo", commitSha: "bbb", archiveSha256: "222", treeFiles: 10, bytesRead: 500 },
  ]);
  assert.match(d1, /^[0-9a-f]{64}$/);
  assert.equal(d1, d2, "snapshot digest must be order-independent");

  const execBot = buildExecutiveOverview({ classification: profile, adjudicated: report.adjudicated, backlog: report.backlog });
  assert.doesNotMatch(execBot.startingPrompt, /sign-in,\s*consent/i);
});
