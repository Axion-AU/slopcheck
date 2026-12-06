import { test } from "node:test";
import assert from "node:assert/strict";

import { runDeepPatternsScanner } from "../src/engine/scanners/deep-patterns.js";
import { classifyRepository } from "../src/engine/classify.js";
import { triageAssessment } from "../src/engine/triage.js";
import { analyseProjectRelationships } from "../src/project/relationships.js";
import { runCombinedSystemAnalysis, consolidateMultiRepoAssessment } from "../src/project/system-analysis.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";

test("deep-patterns detector identifies generalisable command injection, fallback secrets, manifest traversal, cache ordering, and CLI bugs", () => {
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
        import { execSync } from 'child_process';
        import fs from 'fs';
        import path from 'path';
        export class RepoMgr {
          private tempDir = path.join(process.cwd(), 'temp_repo');
          async install(repoUrl: string, branch: string) {
            if (fs.existsSync(this.tempDir)) await rimraf(this.tempDir);
            execSync(\`git clone --branch \${branch} \${repoUrl} \${this.tempDir}\`);
            const info = JSON.parse(fs.readFileSync(path.join(this.tempDir, 'info.json'), 'utf8'));
            for (const item of info.modules) {
              const src = path.join(this.tempDir, item.path);
              const dst = path.join(process.cwd(), 'installed', item.name);
              await rimraf(dst);
              fs.cpSync(src, dst, { recursive: true });
            }
          }
        }
      `,
      "src/index.ts": `
        export const API_KEY = process.env.API_KEY || 'generate-a-secure-key-now';
        export async function cli(mgr: any) {
          await mgr.install('https://example.com', 'main').then(() => process.exit(0));
        }
      `,
      "src/handler.ts": `
        export async function loadCommands(rest: any, newCommands: Map<string, any>) {
          newCommands.set('ping', { name: 'ping' });
          saveCache();
          await rest.put('/commands', { body: [] });
        }
      `,
    },
  };

  const profile = classifyRepository(tree);
  assert.equal(profile.applicationType, "modular-bot-platform");
  const deep = runDeepPatternsScanner({ tree, profile });
  const ruleIds = new Set(deep.evidence.map((e) => e.ruleId));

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
    paths: ["package.json", "tsconfig.json", "src/builders/EventBuilder.ts", "src/mgr.ts"],
    files: {
      "package.json": JSON.stringify({ name: "host", dependencies: { "discord.js": "^14.25.0", "better-sqlite3": "^12.0.0" }, scripts: { test: 'echo "Error: no test specified" && exit 1' } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, paths: { "@/*": ["src/*"] } } }),
      "src/builders/EventBuilder.ts": "export function createEvent(n: string) { return n; }",
      "src/mgr.ts": `
        export async function load(raw: string) {
          const info = JSON.parse(raw); // reads 'info.json'
          for (const mod of info.modules) { console.log(mod.name, mod.path); }
        }
        app.post('/api/orders/create', () => {});
        const a = "bearer"; // Access-Control-Allow-Origin: *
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
      "mod/cmd.ts": `import { createEvent } from '@/builders/EventBuilder';\nimport { missingHelper } from '@/utils/missingHelper';\nfetch('/api/orders/create', { method: 'DELETE' });\nconsole.log(createEvent('a'), missingHelper);`,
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
  const report = buildReport({
    repo: { owner: "org", repo: "system" },
    tree: { paths: [...hostRepo.paths, ...pluginRepo.paths], files: hostRepo.files },
    orderId: "ord_sys_1",
    assessment: consolidated,
  });

  const pdf = renderReportPdf(report);
  assert.equal(new TextDecoder("latin1").decode(pdf.subarray(0, 8)), "%PDF-1.4");
  assert.ok(report.backlogMarkdown.includes("org/plugin/tsconfig.json") || report.backlogMarkdown.includes("org/host/package.json"));
});
