import { test } from "node:test";
import assert from "node:assert/strict";

import { classifyFileRole, classifyRepository, resolveTsConfig } from "../src/engine/classify.js";

test("resolveTsConfig resolves inherited astro/tsconfigs/strict and direct overrides", () => {
  const inherited = resolveTsConfig({
    "tsconfig.json": JSON.stringify({ extends: "astro/tsconfigs/strict" }),
  });
  assert.equal(inherited.present, true);
  assert.equal(inherited.effectiveStrict, true);
  assert.deepEqual(inherited.extendsChain, ["astro/tsconfigs/strict"]);

  const localFalse = resolveTsConfig({
    "tsconfig.json": JSON.stringify({
      extends: "./tsconfig.base.json",
      compilerOptions: { strict: false },
    }),
    "tsconfig.base.json": JSON.stringify({
      compilerOptions: { strict: true },
    }),
  });
  assert.equal(localFalse.effectiveStrict, false);

  const localBaseTrue = resolveTsConfig({
    "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base.json" }),
    "tsconfig.base.json": JSON.stringify({ compilerOptions: { strict: true } }),
  });
  assert.equal(localBaseTrue.effectiveStrict, true);
});

test("classifyFileRole separates verification scripts, framework entrypoints, fixtures, data files, and docs", () => {
  assert.equal(classifyFileRole("scripts/admin-engagement-http.mjs", "// Synthetic preview only"), "verification-script");
  assert.equal(classifyFileRole("src/pages/api/email/webhook.ts", "export async function POST() {}"), "framework-entrypoint");
  assert.equal(classifyFileRole("src/middleware.ts", "export function onRequest() {}"), "framework-entrypoint");
  assert.equal(classifyFileRole("docs/member-lifecycle/verification-approved.html", "<html></html>"), "docs-template");
  assert.equal(classifyFileRole("test/corpus/defective-node-app/src/config.js", "export default {}"), "fixture");
  assert.equal(classifyFileRole("src/lib/rbac.test.ts", "test()"), "test");
  assert.equal(classifyFileRole("src/data/legal-documents.ts", "export const DOCS = []"), "data-static");
  assert.equal(classifyFileRole("src/lib/billing.ts", "export function bill() {}"), "production");
});

test("classifyRepository assigns application types and applicable checks without cross-pollination", () => {
  const civic = classifyRepository({
    paths: ["README.md", "package.json", "tsconfig.json", "pnpm-lock.yaml", "src/pages/api/ballot.ts", "src/lib/quorum.ts"],
    files: {
      "README.md": "Member deliberation and ballot quorum portal for a political party.",
      "package.json": JSON.stringify({ name: "civic-portal", dependencies: { astro: "^5.0.0" } }),
      "tsconfig.json": JSON.stringify({ extends: "astro/tsconfigs/strict" }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'",
      "src/pages/api/ballot.ts": "export function POST() {}",
      "src/lib/quorum.ts": "export const q = 1;",
    },
  });
  assert.equal(civic.applicationType, "civic-governance-app");
  assert.ok(civic.frameworks.includes("Astro"));
  assert.equal(civic.tsconfig.effectiveStrict, true);
  assert.equal(civic.applicableChecks.commercialSeoDiscovery.applicable, false);
  assert.equal(civic.applicableChecks.uiDesignAndCopy.applicable, true);

  const pythonApi = classifyRepository({
    paths: ["README.md", "requirements.txt", "app/main.py", "tests/test_api.py"],
    files: {
      "README.md": "FastAPI backend API",
      "requirements.txt": "fastapi==0.115.0\n",
      "app/main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
      "tests/test_api.py": "def test_ok(): assert True\n",
    },
  });
  assert.equal(pythonApi.applicationType, "api-service");
  assert.deepEqual(pythonApi.languages, ["Python"]);
  assert.ok(pythonApi.frameworks.includes("FastAPI"));
  assert.equal(pythonApi.applicableChecks.oxlint.applicable, false);
  assert.equal(pythonApi.applicableChecks.depcruise.applicable, false);
  assert.equal(pythonApi.applicableChecks.typeSafety.applicable, false);
  assert.equal(pythonApi.applicableChecks.commercialSeoDiscovery.applicable, false);
  assert.equal(pythonApi.applicableChecks.osv.applicable, true);
  assert.equal(pythonApi.applicableChecks.ruff.applicable, true);
  assert.equal(pythonApi.applicableChecks.trivyConfig.applicable, false);

  const pythonCli = classifyRepository({
    paths: ["README.md", "requirements.txt", "src/main.py", "src/menus/standings.py"],
    files: {
      "README.md": "F1 results CLI tracker for terminal display",
      "requirements.txt": "requests==2.32.0\n",
      "src/main.py": "import sqlite3\ninput('Choice: ')\n",
      "src/menus/standings.py": "print('standings')\n",
    },
  });
  assert.equal(pythonCli.applicationType, "cli-application");
  assert.deepEqual(pythonCli.packageManagers, ["python"]);
  assert.equal(pythonCli.applicableChecks.ruff.applicable, true);
  assert.equal(pythonCli.applicableChecks.commercialSeoDiscovery.applicable, false);

  const nodeWithFixturePy = classifyRepository({
    paths: ["package.json", "package-lock.json", "src/index.js", "test/corpus/py/requirements.txt"],
    files: {
      "package.json": '{"name":"worker","private":true}',
      "package-lock.json": '{"lockfileVersion":3}',
      "src/index.js": "export const ok = true;\n",
      "test/corpus/py/requirements.txt": "fastapi==0.115.0\n",
    },
  });
  assert.deepEqual(nodeWithFixturePy.packageManagers, ["npm"]);
});
