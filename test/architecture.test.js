import { test } from "node:test";
import assert from "node:assert/strict";

import { analyseArchitecture } from "../src/report/architecture.js";

test("analyseArchitecture detects circular dependencies, high fan-in hotspots, seam leaks, and shallow wrappers", () => {
  const files = {
    "src/a.ts": "import { b } from './b.js';\nexport const a = () => b();\n",
    "src/b.ts": "import { a } from './a';\nexport const b = () => a();\n",
    "src/core.ts": "export const core = (x: number) => x + 1;\n",
    "src/c1.ts": "import { core } from './core';\nexport const c1 = () => core(1);\n",
    "src/c2.ts": "import { core } from './core';\nexport const c2 = () => core(2);\n",
    "src/c3.ts": "import { core } from './core';\nexport const c3 = () => core(3);\n",
    "src/wrapper.ts": "export { core } from './core';\n",
    "src/pages/one.tsx": "export function One() { return fetch('/api/1'); }\n",
    "src/pages/two.tsx": "export function Two() { return fetch('/api/2'); }\n",
    "src/pages/three.tsx": "export function Three() { return fetch('/api/3'); }\n",
    "src/big.ts": "export const big = 1;\n" + "const line = 1;\n".repeat(420),
  };

  const result = analyseArchitecture({ paths: Object.keys(files), files });

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].chain, ["src/a.ts", "src/b.ts", "src/a.ts"]);

  assert.equal(result.hotspots.length, 1);
  assert.equal(result.hotspots[0].path, "src/core.ts");
  assert.equal(result.hotspots[0].importedByCount, 4);
  assert.equal(result.hotspots[0].hasTest, false);

  assert.ok(result.shallowModules.some((m) => m.path === "src/wrapper.ts"));
  assert.ok(result.largeModules.some((m) => m.path === "src/big.ts" && m.lines >= 400));
  assert.ok(result.seamLeaks.some((leak) => /fetch/i.test(leak.kind) && leak.totalFiles === 3));

  assert.ok(result.deepeningCandidates.some((c) => c.id === "break-cycles" && c.strength === "Strong"));
  assert.ok(result.deepeningCandidates.some((c) => c.id === "pin-hotspot-interface"));
});

test("analyseArchitecture tolerates empty tree", () => {
  const result = analyseArchitecture({ paths: [], files: {} });
  assert.equal(result.summary.analysedSourceFiles, 0);
  assert.deepEqual(result.cycles, []);
  assert.deepEqual(result.deepeningCandidates, []);
});
