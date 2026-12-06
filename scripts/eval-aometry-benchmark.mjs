#!/usr/bin/env node
/* Canonical real-world multi-repository & accuracy benchmark (exact pinned revisions):
 *   - Aometry/Aometry @ 4fe2422c1b3c1b516dc37ada241421f5947cea4a
 *   - Fusion-Party-Aus/aometry-repo @ f4fe2920e27d8f57ced191b9869b34ef10c1994b
 *   - Realistic multi-file negative control: unrelated discord.js + express + sqlite bot
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { fetchRepository, extractTarGz } from "../src/repo/tar.js";
import { analyseProjectRelationships, RELATIONSHIP_STATUS } from "../src/project/relationships.js";
import { runCombinedSystemAnalysis, consolidateMultiRepoAssessment } from "../src/project/system-analysis.js";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";

const AOMETRY_SHA = "4fe2422c1b3c1b516dc37ada241421f5947cea4a";
const AOMETRY_EXT_SHA = "f4fe2920e27d8f57ced191b9869b34ef10c1994b";

const writeIdx = process.argv.indexOf("--write-dir");
const writeDir = writeIdx !== -1 ? process.argv[writeIdx + 1] : null;
const fullMode = process.argv.includes("--full");

const [aomTar, extTar] = await Promise.all([
  fetchRepository({ owner: "Aometry", repo: "Aometry", ref: AOMETRY_SHA }),
  fetchRepository({ owner: "Fusion-Party-Aus", repo: "aometry-repo", ref: AOMETRY_EXT_SHA }),
]);
const aomTree = await extractTarGz(aomTar);
aomTree.archiveSha256 = createHash("sha256").update(aomTar).digest("hex");
aomTree.snapshot = { kind: "GitHub commit", sha256: aomTree.archiveSha256 };
const extTree = await extractTarGz(extTar);
extTree.archiveSha256 = createHash("sha256").update(extTar).digest("hex");
extTree.snapshot = { kind: "GitHub commit", sha256: extTree.archiveSha256 };

// Realistic multi-file unrelated negative control sharing stack, aliases, health route, and generic manifest
const unrelatedBot = {
  id: "unrelated/music-trivia-bot",
  name: "unrelated/music-trivia-bot",
  paths: [
    "package.json",
    "tsconfig.json",
    "info.json",
    "src/bot.ts",
    "src/web/api.ts",
    "src/utils/logger.ts",
    "src/models/user.ts",
    "src/commands/trivia.ts",
  ],
  files: {
    "package.json": JSON.stringify({
      name: "music-trivia-bot",
      dependencies: { "discord.js": "^14.16.0", express: "^4.19.0", "better-sqlite3": "^11.3.0" },
    }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, paths: { "@/*": ["src/*"] } } }),
    "info.json": JSON.stringify({ name: "music-trivia-bot", version: "2.1.0", description: "Music trivia quiz bot" }),
    "src/bot.ts": `import { Client, GatewayIntentBits } from 'discord.js';\nimport { logEvent } from '@/utils/logger';\nexport const bot = new Client({ intents: [GatewayIntentBits.Guilds] });\nlogEvent('boot');`,
    "src/web/api.ts": `import express from 'express';\nconst app = express();\napp.get('/api/health', (_q, res) => res.json({ ok: true }));`,
    "src/utils/logger.ts": `export function logEvent(msg: string) { console.log(msg); }`,
    "src/models/user.ts": `export interface User { id: string; username: string; scoreTotal: number; }`,
    "src/commands/trivia.ts": `export interface TriviaTrack { trackTitle: string; artistName: string; bpmGuess: number; }\nexport function scoreAnswer(guess: string) { return guess.trim().length > 0; }`,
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
assert.ok(aomToExt.structuralKinds.includes("host_stub_contract") && aomToExt.structuralKinds.includes("manifest_contract"),
  `expected host_stub_contract + manifest_contract evidence, got ${aomToExt.structuralKinds}`);
assert.equal(aomToUnrel.status, RELATIONSHIP_STATUS.UNRELATED, `negative control discord.js bot should be unrelated, got ${aomToUnrel.status}`);

const aomSingle = await runEngineAssessment({ tree: aomTree, commitSha: AOMETRY_SHA, assessmentProfile: "standard-79", offlineOnly: !fullMode });
const extSingle = await runEngineAssessment({ tree: extTree, commitSha: AOMETRY_EXT_SHA, assessmentProfile: "standard-79", offlineOnly: !fullMode });

assert.equal(aomSingle.profile.applicationType, "modular-bot-platform");
assert.ok(aomSingle.profile.characteristics.some((c) => c.id === "chat-bot-interface"));
assert.ok(aomSingle.profile.characteristics.some((c) => c.id === "dynamic-plugin-host"));
assert.equal(extSingle.profile.applicationType, "extension-plugin-repo");

const expectedRules = new Set([
  "shell-command-injection",
  "hardcoded-fallback-credential",
  "unvalidated-manifest-path",
  "sync-subprocess-in-async",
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

// Forward vs reversed order permutation invariance check
const pairAB = [
  { id: "Aometry/Aometry", name: "Aometry/Aometry", sourceKind: "github", commitSha: AOMETRY_SHA, ...aomTree },
  { id: "Fusion-Party-Aus/aometry-repo", name: "Fusion-Party-Aus/aometry-repo", sourceKind: "github", commitSha: AOMETRY_EXT_SHA, ...extTree },
];
const pairBA = [pairAB[1], pairAB[0]];

const relAB = analyseProjectRelationships(pairAB);
const relBA = analyseProjectRelationships(pairBA);
const sysAB = runCombinedSystemAnalysis({ repositories: pairAB, featureProfiles: relAB.profiles, relationships: relAB, commitSha: AOMETRY_SHA });
const sysBA = runCombinedSystemAnalysis({ repositories: pairBA, featureProfiles: relBA.profiles, relationships: relBA, commitSha: AOMETRY_SHA });

assert.deepEqual(
  sysAB.evidence.map((e) => e.ruleId).sort(),
  sysBA.evidence.map((e) => e.ruleId).sort(),
  "System analysis rule IDs must be invariant under repository order permutation"
);

const consolidatedAB = await consolidateMultiRepoAssessment({
  submission: { repositories: pairAB },
  relationships: relAB,
  perRepoAssessments: [aomSingle, extSingle],
  systemAnalysis: sysAB,
});
const consolidatedBA = await consolidateMultiRepoAssessment({
  submission: { repositories: pairBA },
  relationships: relBA,
  perRepoAssessments: [extSingle, aomSingle],
  systemAnalysis: sysBA,
});

assert.equal(consolidatedAB.profile.applicationType, consolidatedBA.profile.applicationType);
assert.equal(consolidatedAB.triaged.confirmedDefects.length, consolidatedBA.triaged.confirmedDefects.length);
assert.equal(consolidatedAB.triaged.inferredRisks.length, consolidatedBA.triaged.inferredRisks.length);

const consolidatedReport = buildReport({
  repo: { owner: "Aometry", repo: "system" },
  tree: {
    paths: [...aomTree.paths, ...extTree.paths],
    files: aomTree.files,
    treeFiles: aomTree.paths.length + extTree.paths.length,
    snapshot: { kind: "Multi-repository system", sha256: consolidatedAB.project?.snapshotSha256 },
  },
  orderId: "bench_aometry_system",
  assessment: consolidatedAB,
});
const singleReport = buildReport({
  repo: { owner: "Aometry", repo: "Aometry" },
  tree: aomTree,
  orderId: "bench_aometry_single",
  ref: AOMETRY_SHA,
  assessment: aomSingle,
});
const pdf = renderReportPdf(consolidatedReport);
assert.equal(new TextDecoder("latin1").decode(pdf.subarray(0, 8)), "%PDF-1.4");
assert.ok(consolidatedReport.backlog.tickets.length > 0);
assert.ok(consolidatedReport.backlogMarkdown.includes("System Repositories & Relationships"));

if (writeDir) {
  await mkdir(resolve(writeDir), { recursive: true });
  const prefix = fullMode ? "" : "-local";
  const singlePdf = renderReportPdf(singleReport);
  await writeFile(resolve(writeDir, `aometry-single${prefix}.pdf`), singlePdf);
  await writeFile(resolve(writeDir, `aometry-single${prefix}.md`), singleReport.backlogMarkdown, "utf8");
  await writeFile(resolve(writeDir, `aometry-single${prefix}.json`), JSON.stringify({ assessment: aomSingle, backlog: singleReport.backlog, executive: singleReport.executive }, null, 2), "utf8");
  await writeFile(resolve(writeDir, `aometry-combined${prefix}.pdf`), pdf);
  await writeFile(resolve(writeDir, `aometry-combined${prefix}.md`), consolidatedReport.backlogMarkdown, "utf8");
  await writeFile(resolve(writeDir, `aometry-combined${prefix}.json`), JSON.stringify({ assessment: consolidatedAB, backlog: consolidatedReport.backlog, executive: consolidatedReport.executive }, null, 2), "utf8");
}

console.log("PASS: Canonical Aometry + aometry-repo multi-repository benchmark (pinned SHAs & permutation invariance)");
console.log(`  Revisions: Aometry@${AOMETRY_SHA.slice(0, 8)} + aometry-repo@${AOMETRY_EXT_SHA.slice(0, 8)}`);
console.log(`  Relationship Aometry <-> aometry-repo: ${aomToExt.status} (${aomToExt.structuralKinds.join(", ")})`);
console.log(`  Negative control multi-file bot: ${aomToUnrel.status} (combined=${aomToUnrel.score})`);
console.log(`  Aometry classification=${aomSingle.profile.applicationType} [${aomSingle.profile.characteristics.map((c) => c.id).join(", ")}]`);
console.log(`  System cross-repo findings=${sysAB.evidence.length}, consolidated tickets=${consolidatedReport.backlog.tickets.length}, PDF=${pdf.length} bytes`);
