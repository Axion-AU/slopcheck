import { test } from "node:test";
import assert from "node:assert/strict";

import { analyseQuality } from "../src/report/quality.js";

test("analyseQuality detects missing CI gates, untested critical modules, and prod vs test escapes", () => {
  const files = {
    "package.json": JSON.stringify({
      scripts: { test: "vitest run" },
      devDependencies: { vitest: "^2.0.0" },
    }),
    "tsconfig.json": `// JSONC config\n{ "compilerOptions": { "strict": true, } }`,
    ".github/workflows/deploy.yml": "on: push\njobs:\n  deploy:\n    steps:\n      - run: npm install\n      - run: npm run build\n",
    "src/auth/session.ts": "export function readSession(x: unknown) { return x as any; }\n",
    "src/billing/checkout.ts": "export function charge() { return 1; }\n",
    "src/utils/math.ts": "export const add = (a: number, b: number) => a + b;\n",
    "test/math.test.ts": "import { describe, it } from 'vitest';\nimport { add } from '../src/utils/math';\n// @ts-ignore\nconst a = {} as User;\n",
  };

  const q = analyseQuality({ paths: Object.keys(files), files });

  assert.equal(q.ciGates.hasWorkflows, true);
  assert.equal(q.ciGates.runsTests, false);
  assert.equal(q.ciGates.runsTypecheck, false);
  assert.equal(q.ciGates.usesLockedInstall, false);

  assert.ok(q.testSurface.frameworks.includes("Vitest"));
  assert.deepEqual(q.testSurface.untestedCritical, ["src/auth/session.ts", "src/billing/checkout.ts"]);
  assert.ok(q.testSurface.testTypeCasts >= 1);

  assert.equal(q.typeIntegrity.strict, true);
  assert.equal(q.typeIntegrity.production.asAny, 1);
  assert.equal(q.typeIntegrity.tests.suppressions, 1);
  assert.equal(q.agentReadiness.hasGlossary, false);
});

test("analyseQuality recognises full CI gates and pre-commit hooks", () => {
  const files = {
    "package.json": JSON.stringify({
      scripts: { test: "node --test", typecheck: "tsc --noEmit" },
      "lint-staged": { "*.ts": "eslint" },
    }),
    ".husky/pre-commit": "npx lint-staged\n",
    ".github/workflows/ci.yml": "on: pull_request\nsteps:\n  - run: npm ci\n  - run: npm run typecheck\n  - run: npm test\n  - run: npx eslint .\n",
    "GLOSSARY.md": "# Glossary\n",
    "src/auth.ts": "export const ok = true;\n",
    "test/auth.test.ts": "import '../src/auth';\n",
  };

  const q = analyseQuality({ paths: Object.keys(files), files });
  assert.equal(q.ciGates.runsTests, true);
  assert.equal(q.ciGates.runsTypecheck, true);
  assert.equal(q.ciGates.runsLint, true);
  assert.equal(q.ciGates.usesLockedInstall, true);
  assert.equal(q.ciGates.hasPreCommit, true);
  assert.equal(q.agentReadiness.hasGlossary, true);
  assert.deepEqual(q.testSurface.untestedCritical, []);
});
