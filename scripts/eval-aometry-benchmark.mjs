#!/usr/bin/env node
/* Canonical real-world multi-repository & accuracy benchmark:
 *   - Aometry/Aometry @ 4fe2422c1b3c1b516dc37ada241421f5947cea4a
 *   - Fusion-Party-Aus/aometry-repo @ HEAD
 *   - Negative control: unrelated discord.js bot
 */

import assert from "node:assert/strict";
import { fetchRepository, extractTarGz } from "../src/repo/tar.js";
import { analyseProjectRelationships, RELATIONSHIP_STATUS } from "../src/project/relationships.js";
import { runCombinedSystemAnalysis, consolidateMultiRepoAssessment } from "../src/project/system-analysis.js";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";

const AOMETRY_SHA = "4fe2422c1b3c1b516dc37ada241421f5947cea4a";

const [aomTar, extTar] = await Promise.all([
  fetchRepository({ owner: "Aometry", repo: "Aometry", ref: AOMETRY_SHA }),
  fetchRepository({ owner: "Fusion-Party-Aus", repo: "aometry-repo", ref: "HEAD" }),
]);
const aomTree = await extractTarGz(aomTar);
const extTree = await extractTarGz(extTar);

const unrelatedBot = {
  id: "unrelated/music-trivia-bot",
  name: "unrelated/music-trivia-bot",
  paths: ["package.json", "src/index.ts", "src/commands/trivia.ts"],
  files: {
    "package.json": JSON.stringify({
      name: "music-trivia-bot",
      dependencies: { "discord.js": "^14.16.0" },
    }),
    "src/index.ts": `import { Client, GatewayIntentBits } from 'discord.js';\nexport const bot = new Client({ intents: [GatewayIntentBits.Guilds] });`,
    "src/commands/trivia.ts": `export interface TriviaQuestion { trackTitle: string; artistName: string; bpmGuess: number; }\nexport function scoreAnswer(guess: string) { return guess.trim().length > 0; }`,
  },
};

const reposForRel = [
  { id: "Aometry/Aometry", name: "Aometry/Aometry", paths: aomTree.paths, files: aomTree.files },
  { id: "Fusion-Party-Aus/aometry-repo", name: "Fusion-Party-Aus/aometry-repo", paths: extTree.paths, files: extTree.files },
  unrelatedBot,
];

const relRes = analyseProjectRelationships(reposForRel);
const aomToExt = relRes.edges.find((e) => e.pairKey === "Aometry/Aometry<->Fusion-Party-Aus/aometry-repo");
const aomToUnrel = relRes.edges.find((e) => e.pairKey === "Aometry/Aometry<->unrelated/music-trivia-bot");

assert.ok(aomToExt, "missing Aometry <-> aometry-repo edge");
assert.equal(aomToExt.status, RELATIONSHIP_STATUS.CONFIRMED, `expected confirmed Aometry<->aometry-repo, got ${aomToExt.status}`);
assert.ok(aomToExt.structuralKinds.includes("host_stub_contract") || aomToExt.structuralKinds.includes("manifest_contract"),
  `expected host_stub_contract or manifest_contract evidence, got ${aomToExt.structuralKinds}`);
assert.equal(aomToUnrel.status, RELATIONSHIP_STATUS.UNRELATED, `negative control discord.js bot should be unrelated, got ${aomToUnrel.status}`);

// Assess Aometry single repo + combined system (using pure-JS/available local checks)
const aomSingle = await runEngineAssessment({ tree: aomTree, commitSha: AOMETRY_SHA, assessmentProfile: "standard-79", offlineOnly: true });
const extSingle = await runEngineAssessment({ tree: extTree, commitSha: "head-branch", assessmentProfile: "standard-79", offlineOnly: true });

assert.equal(aomSingle.profile.applicationType, "modular-bot-platform", "Aometry should classify as modular-bot-platform, not web-app");
assert.equal(extSingle.profile.applicationType, "extension-plugin-repo", "aometry-repo should classify as extension-plugin-repo");

const expectedRules = new Set([
  "shell-command-injection",
  "hardcoded-fallback-credential",
  "unvalidated-manifest-path",
  "sync-subprocess-in-async",
  "shared-temp-dir-race",
  "cli-unconditional-zero-exit",
  "cache-persisted-before-remote-sync",
  "placeholder-test-script",
  "mutating-build-script",
  "licence-declaration-mismatch",
]);
const detectedRules = new Set(aomSingle.triaged.items.map((i) => i.ruleId));
for (const r of expectedRules) {
  assert.ok(detectedRules.has(r), `Aometry benchmark missed expected generalisable rule: ${r}`);
}

const systemRel = analyseProjectRelationships(reposForRel.slice(0, 2));
const sysAnalysis = runCombinedSystemAnalysis({
  repositories: reposForRel.slice(0, 2),
  featureProfiles: systemRel.profiles,
  relationships: systemRel,
  commitSha: AOMETRY_SHA,
});
const sysRules = new Set(sysAnalysis.evidence.map((e) => e.ruleId));
assert.ok(sysRules.has("system-cross-repo-dep-drift"), "should catch major version drift on better-sqlite3 (^11 vs ^12)");
assert.ok(sysRules.has("system-integration-env-gap"), "should catch CI verification parity gap between Aometry and aometry-repo");

const consolidated = await consolidateMultiRepoAssessment({
  submission: {
    repositories: [
      { id: "Aometry/Aometry", name: "Aometry/Aometry", sourceKind: "github", ...aomTree },
      { id: "Fusion-Party-Aus/aometry-repo", name: "Fusion-Party-Aus/aometry-repo", sourceKind: "github", ...extTree },
    ],
  },
  relationships: systemRel,
  perRepoAssessments: [aomSingle, extSingle],
  systemAnalysis: sysAnalysis,
});

const consolidatedReport = buildReport({
  repo: { owner: "Aometry", repo: "system" },
  tree: { paths: [...aomTree.paths, ...extTree.paths], files: aomTree.files, treeFiles: aomTree.paths.length + extTree.paths.length },
  orderId: "bench_aometry_system",
  assessment: consolidated,
});
const pdf = renderReportPdf(consolidatedReport);
const head = new TextDecoder("latin1").decode(pdf.subarray(0, 8));
assert.equal(head, "%PDF-1.4");
assert.ok(consolidatedReport.backlog.tickets.length > 0);
assert.ok(consolidatedReport.backlogMarkdown.includes("System Repositories & Relationships"));

console.log("PASS: Canonical Aometry + aometry-repo multi-repository benchmark");
console.log(`  Relationship Aometry <-> aometry-repo: ${aomToExt.status} (${aomToExt.structuralKinds.join(", ")})`);
console.log(`  Evidence: ${aomToExt.evidence.slice(0, 2).join(" | ")}`);
console.log(`  Negative control discord.js bot: ${aomToUnrel.status} (combined=${aomToUnrel.score})`);
console.log(`  Aometry classification=${aomSingle.profile.applicationType}, deep rules fired=${expectedRules.size}/${expectedRules.size}`);
console.log(`  System cross-repo findings=${sysAnalysis.evidence.length}, consolidated tickets=${consolidatedReport.backlog.tickets.length}, PDF=${pdf.length} bytes`);
