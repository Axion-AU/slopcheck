import { test } from "node:test";
import assert from "node:assert/strict";

import { runDeepPatternsScanner } from "../src/engine/scanners/deep-patterns.js";
import { runJsTsSemanticScanner } from "../src/engine/semantic/js-ts-ast.js";
import { classifyRepository } from "../src/engine/classify.js";
import { triageAssessment } from "../src/engine/triage.js";
import { analyseProjectRelationships } from "../src/project/relationships.js";
import { runCombinedSystemAnalysis, consolidateMultiRepoAssessment } from "../src/project/system-analysis.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";

test("semantic AST + deep-patterns detector identifies generalisable command injection, fallback secrets, manifest traversal, cache ordering, and CLI bugs", () => {
  const tree = {
    paths: ["package.json", "README.md", "src/manager.ts", "src/index.ts", "src/handler.ts"],
    files: {
      "package.json": JSON.stringify({
        name: "bot-host",
        license: "MIT",
        scripts: { build: "eslint . --fix && tsc", test: 'echo "Error: no test specified" && exit 1' },
        dependencies: { "discord.js": "^14.25.1", "better-sqlite3": "^12.0.0" },
      }),
      "README.md": "## License\nISC License\nModular Discord bot platform.",
      "src/manager.ts": `
        import { Client, GatewayIntentBits } from 'discord.js';
        import { execSync } from 'child_process';
        import fs from 'fs';
        import path from 'path';
        export const bot = new Client({ intents: [GatewayIntentBits.Guilds] });
        export class ExtensionManager {
          private tempDir = path.join(process.cwd(), 'temp_repo');
          async loadAll(dir: string) {
            for (const f of fs.readdirSync(dir)) await import(path.join(dir, f));
          }
          async install(repoUrl: string, branch: string): Promise<boolean> {
            if (fs.existsSync(this.tempDir)) await fs.promises.rm(this.tempDir, { recursive: true });
            execSync(\`git clone --branch \${branch} \${repoUrl} \${this.tempDir}\`);
            const info = JSON.parse(fs.readFileSync(path.join(this.tempDir, 'manifest.json'), 'utf8'));
            for (const item of info.modules) {
              const src = path.join(this.tempDir, item.path);
              const dst = path.join(process.cwd(), 'installed', item.name);
              await fs.promises.rm(dst, { recursive: true });
              fs.cpSync(src, dst, { recursive: true });
            }
            if (!repoUrl) return false;
            return true;
          }
        }
      `,
      "src/index.ts": `
        import fs from 'fs';
        export const API_KEY = process.env.API_KEY || 'generate-a-secure-key-now';
        async function runInstall(flag: boolean): Promise<boolean> {
          if (!flag) return false;
          return fs.existsSync('ok');
        }
        export async function cli() {
          await runInstall(false).then(() => process.exit(0));
        }
      `,
      "src/handler.ts": `
        import fs from 'fs';
        function writeSyncHash(p: string) { fs.writeFileSync(p, 'hash'); }
        export async function loadModules(rest: any, registry: Map<string, any>, entries: any[]) {
          for (const entry of entries) {
            const mod = await import('./mods/' + entry);
            registry.set(entry, mod);
          }
          writeSyncHash('.sync-cache.json');
          await rest.put('/commands', { body: [] });
        }
      `,
    },
  };

  const profile = classifyRepository(tree);
  assert.equal(profile.applicationType, "modular-bot-platform");
  assert.ok(profile.characteristics.some((c) => c.id === "chat-bot-interface"));
  assert.ok(profile.characteristics.some((c) => c.id === "dynamic-plugin-host"));
  const ast = runJsTsSemanticScanner({ tree, profile });
  const deep = runDeepPatternsScanner({ tree, profile, manifestOnly: true });
  const ruleIds = new Set([...ast.evidence, ...deep.evidence].map((e) => e.ruleId));

  for (const id of [
    "shell-command-injection",
    "hardcoded-fallback-credential",
    "unvalidated-manifest-path",
    "sync-subprocess-in-async",
    "shared-temp-dir-race",
    "non-transactional-module-replace",
    "cli-unconditional-zero-exit",
    "cache-persisted-before-remote-sync",
    "silent-registry-collision",
    "placeholder-test-script",
    "mutating-build-script",
    "licence-declaration-mismatch",
  ]) {
    assert.ok(ruleIds.has(id), `Expected rule ${id} to fire`);
  }
});

test("combined system analysis produces consolidated PDF & backlog preserving repo:path:line attribution", async () => {
  const hostRepo = {
    id: "org/host",
    name: "org/host",
    sourceKind: "github",
    paths: ["package.json", "tsconfig.json", "src/builders/EventBuilder.ts", "src/utils/Logger.ts", "src/mgr.ts"],
    files: {
      "package.json": JSON.stringify({ name: "host", dependencies: { "discord.js": "^14.25.0", "better-sqlite3": "^12.0.0" }, scripts: { test: 'echo "Error: no test specified" && exit 1' } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, paths: { "@/*": ["src/*"] } } }),
      "src/builders/EventBuilder.ts": "export function createEvent(n: string) { return n; }",
      "src/utils/Logger.ts": "export const Logger = { info: console.log };",
      "src/mgr.ts": `
        import { Client, GatewayIntentBits } from 'discord.js';
        import fs from 'fs';
        export const bot = new Client({ intents: [GatewayIntentBits.Guilds] });
        export async function load(raw: string) {
          const info = JSON.parse(raw); // reads 'info.json'
          for (const mod of info.modules) { console.log(mod.name, mod.modules, fs.readdirSync('.')); await import(mod.name); }
        }
        app.post('/api/orders/create', () => {});
        // Access-Control-Allow-Origin: *
      `,
    },
  };
  const pluginRepo = {
    id: "org/plugin",
    name: "org/plugin",
    sourceKind: "zip",
    paths: ["package.json", "tsconfig.json", "info.json", "mod/cmd.ts", ".github/workflows/ci.yml"],
    files: {
      "package.json": JSON.stringify({ name: "plugin", dependencies: { "discord.js": "^14.16.0", "better-sqlite3": "^11.3.0" }, scripts: { test: "vitest run" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, paths: { "@/*": ["host-stubs/*"] } } }),
      "info.json": JSON.stringify({ name: "plugin", modules: [{ name: "mod", path: "mod", description: "Mod plugin" }], commands: [{ name: "ping" }] }),
      "mod/cmd.ts": `import { createEvent } from '@/builders/EventBuilder';\nimport { Logger } from '@/utils/Logger';\nimport { missingHelper } from '@/services/missingHelper';\nfetch('/api/orders/create', { method: 'DELETE' });\nconsole.log(createEvent('a'), Logger, missingHelper);`,
      ".github/workflows/ci.yml": "on: pull_request\njobs:\n  t:\n    steps:\n      - run: npm test\n",
    },
  };

  const rel = analyseProjectRelationships([hostRepo, pluginRepo]);
  assert.equal(rel.systemCoherent, true);

  const profH = classifyRepository(hostRepo);
  const profP = classifyRepository(pluginRepo);
  const deepH = runDeepPatternsScanner({ tree: hostRepo, profile: profH });
  const deepP = runDeepPatternsScanner({ tree: pluginRepo, profile: profP });
  const assH = { profile: profH, scannerRuns: [deepH.scannerRun], triaged: triageAssessment({ profile: profH, scannerRuns: [deepH.scannerRun], rawEvidence: deepH.evidence }), sourceFiles: 3, testFiles: 0 };
  const assP = { profile: profP, scannerRuns: [deepP.scannerRun], triaged: triageAssessment({ profile: profP, scannerRuns: [deepP.scannerRun], rawEvidence: deepP.evidence }), sourceFiles: 1, testFiles: 0 };

  const sys = runCombinedSystemAnalysis({
    repositories: [hostRepo, pluginRepo],
    featureProfiles: rel.profiles,
    relationships: rel,
  });
  const sysRuleIds = new Set(sys.evidence.map((e) => e.ruleId));
  assert.ok(sysRuleIds.has("system-cross-repo-dep-drift"));
  assert.ok(sysRuleIds.has("system-api-contract-mismatch"));
  assert.ok(sysRuleIds.has("system-extension-contract-drift"));
  assert.ok(sysRuleIds.has("system-integration-env-gap"));

  const consolidated = await consolidateMultiRepoAssessment({
    submission: { repositories: [hostRepo, pluginRepo] },
    relationships: rel,
    perRepoAssessments: [assH, assP],
    systemAnalysis: sys,
  });
  const consolidatedReversed = await consolidateMultiRepoAssessment({
    submission: { repositories: [pluginRepo, hostRepo] },
    relationships: analyseProjectRelationships([pluginRepo, hostRepo]),
    perRepoAssessments: [assP, assH],
    systemAnalysis: sys,
  });
  assert.equal(consolidated.profile.applicationType, consolidatedReversed.profile.applicationType);
  assert.equal(consolidated.triaged.confirmedDefects.length, consolidatedReversed.triaged.confirmedDefects.length);
  assert.equal(consolidated.triaged.inferredRisks.length, consolidatedReversed.triaged.inferredRisks.length);

  const report = buildReport({
    repo: { owner: "system", repo: "2-repos" },
    tree: { paths: [...hostRepo.paths, ...pluginRepo.paths], files: hostRepo.files },
    orderId: "ord_sys_1",
    assessment: consolidated,
  });

  const pdf = renderReportPdf(report);
  assert.equal(new TextDecoder("latin1").decode(pdf.subarray(0, 8)), "%PDF-1.4");
  assert.ok(report.backlogMarkdown.includes("org/plugin/tsconfig.json") || report.backlogMarkdown.includes("org/host/package.json"));
  assert.ok(report.backlogMarkdown.includes("https://github.com/org/host/blob/"), "Expected resolved GitHub URL for org/host");
  assert.ok(!report.backlogMarkdown.includes("https://github.com/system/"), "Multi-repo links must not use synthetic system/ URL");
  assert.ok(!report.backlogMarkdown.includes("https://github.com/org/plugin/"), "ZIP repo source must not fabricate GitHub links");
});
