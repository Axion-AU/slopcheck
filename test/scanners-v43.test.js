import { test } from "node:test";
import assert from "node:assert/strict";

import { runBrowserAssessment } from "../src/engine/browser-assessment.js";
import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";
import { runManagedPlatformScanner } from "../src/engine/scanners/managed-platform.js";
import { runCommitHistoryScanner } from "../src/engine/scanners/commit-history.js";
import { runAiGovernanceScanner } from "../src/engine/scanners/ai-governance.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";
import { CLASSIFICATIONS, SCANNER_STATUS } from "../src/engine/schema.js";

test("managed-platform scanner flags unsafe RLS, client privileged env, open Firestore rules, and allows public anon keys", () => {
  const safeFiles = {
    "package.json": JSON.stringify({ dependencies: { "@supabase/supabase-js": "^2.45.0" } }),
    "supabase/migrations/001_init.sql": "CREATE TABLE public.items (id uuid primary key);\nALTER TABLE public.items ENABLE ROW LEVEL SECURITY;\n",
    "src/client.ts": "export const url = import.meta.env.VITE_SUPABASE_URL;\nexport const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;\n",
  };
  const safeRes = runManagedPlatformScanner({ tree: { paths: Object.keys(safeFiles), files: safeFiles } });
  assert.equal(safeRes.scannerRun.status, SCANNER_STATUS.OK);
  assert.equal(
    safeRes.evidence.some((e) => e.classification === CLASSIFICATIONS.CONFIRMED_DEFECT),
    false,
    "legitimate VITE_SUPABASE_ANON_KEY and RLS-enabled migration produce zero defects"
  );

  const unsafeFiles = {
    "package.json": JSON.stringify({ dependencies: { "@supabase/supabase-js": "^2.45.0", firebase: "^11.0.0" } }),
    "supabase/migrations/001_init.sql": "CREATE TABLE public.orders (id uuid primary key);\n",
    "src/client.ts": "export const svc = process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY;\n",
    "firestore.rules": "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /{document=**} { allow read, write: if true; }\n  }\n}\n",
    "vercel.json": JSON.stringify({
      headers: [{ source: "/api/(.*)", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }, { key: "Access-Control-Allow-Credentials", value: "true" }] }],
    }),
  };
  const unsafeRes = runManagedPlatformScanner({ tree: { paths: Object.keys(unsafeFiles), files: unsafeFiles } });
  const ruleIds = new Set(unsafeRes.evidence.map((e) => e.ruleId));
  assert.ok(ruleIds.has("platform-supabase-missing-rls"));
  assert.ok(ruleIds.has("platform-client-privileged-env"));
  assert.ok(ruleIds.has("platform-firestore-open-rules"));
  assert.ok(ruleIds.has("platform-permissive-cors"));

  const plainRes = runManagedPlatformScanner({ tree: { paths: ["index.js"], files: { "index.js": "console.log(1);\n" } } });
  assert.equal(plainRes.scannerRun.status, SCANNER_STATUS.NOT_APPLICABLE);
});

test("commit-history scanner skips ZIP/shallow cleanly, excludes lockfiles/migrations/merges, and flags oversized source commits", () => {
  const zipSkip = runCommitHistoryScanner({ sourceKind: "zip" });
  assert.equal(zipSkip.scannerRun.status, SCANNER_STATUS.NOT_APPLICABLE);
  assert.equal(zipSkip.evidence.length, 0);

  const shallowSkip = runCommitHistoryScanner({ commits: null, sourceKind: "github", shallow: true });
  assert.equal(shallowSkip.scannerRun.status, SCANNER_STATUS.SKIPPED);
  assert.equal(shallowSkip.evidence.length, 0);

  const cleanHistory = runCommitHistoryScanner({
    sourceKind: "github",
    repoName: "org/app",
    commits: [
      { sha: "1111111", date: "2026-12-08T00:00:00Z", message: "Merge pull request #1", parentsCount: 2, files: [{ filename: "src/a.ts", additions: 3000, deletions: 0 }] },
      { sha: "2222222", date: "2026-12-07T00:00:00Z", message: "chore: update lockfile", parentsCount: 1, files: [{ filename: "package-lock.json", additions: 4000, deletions: 200 }, { filename: "src/b.ts", additions: 20, deletions: 5 }] },
      { sha: "3333333", date: "2026-12-06T00:00:00Z", message: "db: migration", parentsCount: 1, files: [{ filename: "supabase/migrations/001.sql", additions: 2200, deletions: 0 }] },
      { sha: "4444444", date: "2026-12-01T00:00:00Z", message: "initial commit", isRoot: true, parentsCount: 0, files: [{ filename: "src/init.ts", additions: 2500, deletions: 0 }] },
    ],
  });
  assert.equal(cleanHistory.scannerRun.status, SCANNER_STATUS.OK);
  assert.equal(cleanHistory.evidence[0].ruleId, "commit-history-summary");
  assert.equal(cleanHistory.metrics.oversizedSourceCommits.length, 0);

  const oversizedHistory = runCommitHistoryScanner({
    sourceKind: "github",
    repoName: "org/app",
    commits: [
      { sha: "aaaaaaa1111111", date: "2026-12-08T00:00:00Z", message: "feat: dump entire dashboard", parentsCount: 1, files: [{ filename: "src/App.tsx", additions: 2400, deletions: 100 }] },
      { sha: "bbbbbbb2222222", date: "2026-12-07T00:00:00Z", message: "fix: typo", parentsCount: 1, files: [{ filename: "src/a.ts", additions: 4, deletions: 2 }] },
    ],
  });
  assert.equal(oversizedHistory.evidence[0].ruleId, "oversized-commit-history");
  assert.equal(oversizedHistory.evidence[0].classification, CLASSIFICATIONS.INFERRED_RISK);
  assert.equal(oversizedHistory.metrics.oversizedSourceCommits.length, 1);
});

test("ai-governance scanner treats missing AGENTS.md as informational with zero verdict penalty and detects contradictions", async () => {
  const noDocsFiles = {
    "package.json": JSON.stringify({ name: "clean-no-agents", license: "MIT", scripts: { test: "node --test" } }),
    "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: {} }),
    ".github/workflows/ci.yml": "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n",
    "test/smoke.test.js": "import assert from 'node:assert'; assert.ok(true);\n",
    "src/index.js": "export function ok() { return 1; }\n",
  };
  const govAbsent = runAiGovernanceScanner({ tree: { paths: Object.keys(noDocsFiles), files: noDocsFiles } });
  assert.equal(govAbsent.evidence[0].ruleId, "ai-guidance-absent");
  assert.equal(govAbsent.evidence[0].classification, CLASSIFICATIONS.OBSERVATION);

  const browserWithoutAgents = await runBrowserAssessment({
    repoName: "org/clean-no-agents",
    branch: "main",
    paths: Object.keys(noDocsFiles),
    files: noDocsFiles,
    bytesRead: 300,
  });
  const withAgentsFiles = { ...noDocsFiles, "AGENTS.md": "Run `npm test` before opening a PR.\n" };
  const browserWithAgents = await runBrowserAssessment({
    repoName: "org/clean-no-agents",
    branch: "main",
    paths: Object.keys(withAgentsFiles),
    files: withAgentsFiles,
    bytesRead: 340,
  });
  assert.equal(browserWithoutAgents.report.adjudicated.verdictLabel, browserWithAgents.report.adjudicated.verdictLabel);
  assert.equal(browserWithoutAgents.legacy.score, browserWithAgents.legacy.score);

  const mismatchFiles = {
    "package.json": JSON.stringify({ name: "mismatch" }),
    "package-lock.json": "{}",
    "AGENTS.md": "Always install dependencies with pnpm and run tests.\n",
    ".github/workflows/ci.yml": "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test || true\n",
  };
  const govMismatch = runAiGovernanceScanner({ tree: { paths: Object.keys(mismatchFiles), files: mismatchFiles } });
  const ruleIds = new Set(govMismatch.evidence.map((e) => e.ruleId));
  assert.ok(ruleIds.has("ai-guidance-contradiction"));
  assert.ok(ruleIds.has("ci-swallowed-test-failure"));
});

test("paid PDF and Markdown backlog render explicit Launch blockers -> Short-term fixes -> Structural hardening hierarchy", async () => {
  const files = {
    "package.json": JSON.stringify({ name: "polish-app", scripts: { test: "node --test" } }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: false } }),
    "supabase/migrations/001.sql": "CREATE TABLE public.orders (id uuid primary key);\n",
    "src/a.ts": "export function render(el: any, x: string) { el.innerHTML = x; }\n",
    "src/b.ts": "export function dupA(x: number) { return x * 2 + 1; }\n",
  };
  const tree = { paths: Object.keys(files), files, bytesRead: 256 };
  const assessment = await runEngineAssessment({
    tree,
    commitSha: "abcdef1234567890",
    offlineOnly: true,
    disabledTools: ["gitleaks", "opengrep", "osv-scanner", "oxlint", "dependency-cruiser", "lizard", "trivy-config", "ruff"],
  });
  const report = buildReport({
    repo: { owner: "org", repo: "polish-app" },
    tree,
    assessment,
    orderId: "ord_sandbox_45",
    generatedAt: new Date("2026-12-09T09:00:00Z"),
  });

  assert.match(report.backlogMarkdown, /## Priority Sequence/);
  assert.match(report.backlogMarkdown, /Launch blockers/);
  assert.match(report.backlogMarkdown, /Short-term fixes/);
  assert.match(report.backlogMarkdown, /Structural hardening/);
  assert.match(report.backlogMarkdown, /## Wave 1: Fix confirmed problems/);
  assert.doesNotMatch(report.backlogMarkdown, /[\u2013\u2014]/);

  const pdfBytes = renderReportPdf(report);
  const pdfLatin1 = new TextDecoder("latin1").decode(pdfBytes);
  assert.ok(pdfLatin1.startsWith("%PDF-1.4"));
  assert.ok(pdfLatin1.trimEnd().endsWith("%%EOF"));

  const decodedText = [...pdfLatin1.matchAll(/<([0-9A-F]+)> Tj/g)]
    .map((m) => Buffer.from(m[1], "hex").toString("latin1"))
    .join("\n");
  assert.match(decodedText, /Launch blockers/);
  assert.match(decodedText, /Short-term fixes/);
  assert.match(decodedText, /Structural hardening/);
});
