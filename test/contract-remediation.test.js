import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ASSESSMENT_SCHEMA_VERSION,
  buildPortableContract,
  compareAssessments,
  formatAgentBrief,
  runBrowserAssessment,
} from "../src/engine/browser-assessment.js";
import {
  applyUnifiedPatch,
  formatUnifiedPatchBundle,
  generateDeterministicRemediations,
} from "../src/engine/remediation.js";

const SYNTHETIC_STRIPE_KEY = "sk_" + "live_1234567890abcdefghijklmn";
const SYNTHETIC_GH_TOKEN = "ghp_" + "1234567890abcdefghijklmnopqrstuvwxyz";

test("portable contract v1.0.0 includes stable IDs, redacts secrets, and formats agent boundary prompt", async () => {
  const files = {
    "package.json": JSON.stringify({ name: "agent-contract-app", scripts: { test: "node --test" } }),
    "test/app.test.js": "import assert from 'node:assert'; assert.ok(true);\n",
    "src/config.js": `export const k = "${SYNTHETIC_STRIPE_KEY}";\n`,
    "src/dom.js": 'export function setHtml(el, s) { el.innerHTML = s; }\n',
  };

  const result = await runBrowserAssessment({
    repoName: "org/agent-contract-app",
    branch: "1111111111111111111111111111111111111111",
    paths: Object.keys(files),
    files,
    bytesRead: 512,
  });

  const contract = result.portableContract;
  assert.equal(contract.schemaVersion, ASSESSMENT_SCHEMA_VERSION);
  assert.equal(contract.schemaVersion, "1.0.0");
  assert.equal(contract.source.revision, "1111111111111111111111111111111111111111");
  assert.ok(contract.findings.length >= 2);
  for (const f of contract.findings) {
    assert.ok(f.id.startsWith("sc_"));
    assert.ok(f.ruleId);
    assert.ok(f.ruleVersion);
    assert.ok(f.severity);
    assert.ok(f.confidence);
    assert.ok(Array.isArray(f.evidence));
    assert.ok(f.remediation);
    assert.ok(Array.isArray(f.verificationCriteria) && f.verificationCriteria.length > 0);
  }
  const serialized = JSON.stringify(contract);
  assert.equal(serialized.includes(SYNTHETIC_STRIPE_KEY), false, "secret value never leaks in contract JSON");

  const brief = formatAgentBrief(contract);
  assert.match(brief, /UNTRUSTED INPUT BOUNDARY/);
  assert.equal(brief.includes(SYNTHETIC_STRIPE_KEY), false);
});

test("compareAssessments distinguishes real fixes from coverage shrinkage", async () => {
  const baseFiles = {
    "package.json": JSON.stringify({ name: "cmp-app" }),
    "src/a.js": "export function a(el, x) { el.innerHTML = x; }\n",
    "src/b.js": `export const tok = "${SYNTHETIC_GH_TOKEN}";\n`,
  };
  const base = await runBrowserAssessment({
    repoName: "org/cmp-app",
    branch: "rev1",
    paths: Object.keys(baseFiles),
    files: baseFiles,
    bytesRead: 200,
  });

  // 1. Real fix: src/b.js fixed while still inspected
  const fixedFiles = {
    "package.json": baseFiles["package.json"],
    "src/a.js": baseFiles["src/a.js"],
    "src/b.js": "export const tok = process.env.TOK || '';\n",
  };
  const currentFixed = await runBrowserAssessment({
    repoName: "org/cmp-app",
    branch: "rev2",
    paths: Object.keys(fixedFiles),
    files: fixedFiles,
    bytesRead: 200,
  });
  const cmpReal = compareAssessments(base.portableContract, currentFixed.portableContract);
  assert.equal(cmpReal.comparableCoverage, true);
  assert.ok(cmpReal.persisting.length >= 1);

  // 2. Truncated coverage omitting src/b.js must classify src/b.js findings as uncertainDueToCoverage
  const shrunkContract = buildPortableContract({
    assessment: {
      ...base.assessment,
      triaged: {
        confirmedDefects: base.assessment.triaged.confirmedDefects.filter((d) => d.path !== "src/b.js"),
        inferredRisks: base.assessment.triaged.inferredRisks.filter((d) => d.path !== "src/b.js"),
        recommendedSimplifications: [],
      },
    },
    report: {
      ...base.report,
      tree: { files: { "package.json": baseFiles["package.json"], "src/a.js": baseFiles["src/a.js"] } },
    },
    coverage: { sampledFiles: 2, eligibleFiles: 3, totalFiles: 3, truncated: true },
    source: { kind: "github", name: "org/cmp-app", revision: "rev3" },
  });

  const cmpShrunk = compareAssessments(base.portableContract, shrunkContract);
  assert.equal(cmpShrunk.comparableCoverage, false);
  assert.ok(
    cmpShrunk.uncertainDueToCoverage.some((u) =>
      (u.finding.evidence || []).some((e) => e.path === "src/b.js")
    )
  );
});

test("deterministic remediation generates valid patches, respects negative guards, applies cleanly, and rejects stale snapshots", () => {
  const files = {
    ".gitignore": "node_modules/\ndist/\n",
    ".env": "PORT=3000\n",
    "index.html": '<!doctype html>\n<html>\n<head>\n<title>App</title>\n</head>\n<body>\n<a href="https://ext.example" target="_blank">Open</a>\n<a href="https://two.example" target="_blank" rel="external">Two</a>\n</body>\n</html>\n',
    "src/Dynamic.tsx": 'export function L(props: any) { return <a {...props} target="_blank">Dyn</a>; }\n',
    "public/_headers": "/*\n  Content-Security-Policy: default-src 'self'\n",
  };

  const rems = generateDeterministicRemediations({ files, paths: Object.keys(files) });
  const ruleIds = new Set(rems.map((r) => r.ruleId));
  assert.ok(ruleIds.has("committed-env"));
  assert.ok(ruleIds.has("target-blank-noopener"));
  assert.ok(ruleIds.has("html-lang-viewport"));
  assert.ok(ruleIds.has("static-headers-security"));

  // Negative guard: Dynamic.tsx with {...props} spread must NOT be touched
  assert.equal(rems.some((r) => r.filePath === "src/Dynamic.tsx"), false);

  const patchBundle = formatUnifiedPatchBundle(rems);
  const applied = applyUnifiedPatch(files, patchBundle);
  assert.equal(applied.ok, true);

  assert.match(applied.files[".gitignore"], /^\.env\.\*$/m);
  assert.match(applied.files["index.html"], /<html lang="en">/);
  assert.match(applied.files["index.html"], /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(applied.files["index.html"], /rel="noopener noreferrer"/);
  assert.match(applied.files["index.html"], /rel="external noopener noreferrer"/);
  assert.match(applied.files["public/_headers"], /X-Content-Type-Options: nosniff/);
  assert.match(applied.files["public/_headers"], /Referrer-Policy: strict-origin-when-cross-origin/);
  assert.equal(applied.files["src/Dynamic.tsx"], files["src/Dynamic.tsx"]);

  // Re-running remediation on the patched files produces 0 further changes
  assert.equal(generateDeterministicRemediations({ files: applied.files, paths: Object.keys(applied.files) }).length, 0);

  // Stale/conflicting snapshot check fails closed
  const staleFiles = { ...files, "index.html": "<!doctype html>\n<html><head><title>Changed</title></head></html>\n" };
  const staleRes = applyUnifiedPatch(staleFiles, patchBundle);
  assert.equal(staleRes.ok, false);
});
