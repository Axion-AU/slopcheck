import { test } from "node:test";
import assert from "node:assert/strict";

import { parseZipArchive, ZipSecurityError } from "../src/ingestion/zip.js";
import { detectArchiveRepositories, ingestProjectSources } from "../src/ingestion/source.js";
import { runBrowserAssessment } from "../src/engine/browser-assessment.js";

/** Build a valid minimal Stored (method 0) ZIP buffer in pure JS for testing. */
function buildTestZip(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const cenParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameBytes = encoder.encode(item.name);
    const dataBytes = typeof item.data === "string" ? encoder.encode(item.data) : (item.data || new Uint8Array(0));
    const flags = item.flags ?? 0;
    const extAttrs = item.externalAttrs ?? 0;

    const loc = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(loc.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    loc.set(nameBytes, 30);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 0x031e, true); // Unix
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(38, extAttrs, true);
    cv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);

    localParts.push(loc, dataBytes);
    cenParts.push(cen);
    offset += loc.length + dataBytes.length;
  }

  const cdOffset = offset;
  const cdSize = cenParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...localParts, ...cenParts, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

test("parseZipArchive rejects path traversal, symlinks, and encrypted entries", async () => {
  await assert.rejects(
    () => parseZipArchive(buildTestZip([{ name: "../../etc/passwd", data: "root" }])),
    (e) => e instanceof ZipSecurityError && e.code === "path_traversal"
  );
  await assert.rejects(
    () => parseZipArchive(buildTestZip([{ name: "link", data: "/etc/shadow", externalAttrs: 0o120777 << 16 }])),
    (e) => e instanceof ZipSecurityError && e.code === "symlink_rejected"
  );
  await assert.rejects(
    () => parseZipArchive(buildTestZip([{ name: "secret.txt", data: "x", flags: 0x01 }])),
    (e) => e instanceof ZipSecurityError && e.code === "encrypted_archive"
  );
});

test("detectArchiveRepositories distinguishes a legitimate monorepo from a multi-repo ZIP", async () => {
  const monorepoZip = buildTestZip([
    { name: "my-monorepo/package.json", data: JSON.stringify({ name: "mono", workspaces: ["apps/*", "packages/*"] }) },
    { name: "my-monorepo/apps/web/package.json", data: '{"name":"web"}' },
    { name: "my-monorepo/apps/web/src/index.ts", data: "export const a = 1;\n" },
    { name: "my-monorepo/packages/ui/package.json", data: '{"name":"ui"}' },
    { name: "my-monorepo/packages/ui/index.ts", data: "export const b = 2;\n" },
  ]);
  const parsedMono = await parseZipArchive(monorepoZip);
  const detMono = detectArchiveRepositories(parsedMono);
  assert.equal(detMono.multiRepoZipDetected, false);
  assert.equal(detMono.groups.length, 1);
  assert.equal(detMono.groups[0].monorepo, true);

  const multiRepoZip = buildTestZip([
    { name: "frontend-app/package.json", data: '{"name":"frontend-app"}' },
    { name: "frontend-app/src/app.tsx", data: "export const App = () => null;\n" },
    { name: "backend-api/pyproject.toml", data: '[project]\nname = "backend-api"\n' },
    { name: "backend-api/main.py", data: "print('hi')\n" },
  ]);
  const parsedMulti = await parseZipArchive(multiRepoZip);
  const detMulti = detectArchiveRepositories(parsedMulti);
  assert.equal(detMulti.multiRepoZipDetected, true);
  assert.deepEqual(detMulti.groups.map((g) => g.name), ["backend-api", "frontend-app"]);
});

test("ingestProjectSources enforces Free single-repo boundary while allowing monorepos and paid multi-repo combos", async () => {
  const multiRepoZip = buildTestZip([
    { name: "frontend-app/package.json", data: '{"name":"frontend-app"}' },
    { name: "frontend-app/src/app.tsx", data: "export const App = () => null;\n" },
    { name: "backend-api/package.json", data: '{"name":"backend-api"}' },
    { name: "backend-api/server.js", data: "export const ok = true;\n" },
  ]);

  const freeBlocked = await ingestProjectSources({
    zipInputs: [{ name: "bundle.zip", bytes: multiRepoZip }],
    tierId: "slopcheck-free",
  });
  assert.equal(freeBlocked.ok, false);
  assert.equal(freeBlocked.code, "multi_repo_requires_selection");
  assert.deepEqual(freeBlocked.detectedRepoNames, ["backend-api", "frontend-app"]);

  const freePicked = await ingestProjectSources({
    zipInputs: [{ name: "bundle.zip", bytes: multiRepoZip }],
    tierId: "slopcheck-free",
    selectedRepoId: "frontend-app",
  });
  assert.equal(freePicked.ok, true);
  assert.equal(freePicked.repositories.length, 1);
  assert.equal(freePicked.repositories[0].name, "frontend-app");
  assert.equal(freePicked.privateSource, true);

  const paidCombo = await ingestProjectSources({
    urls: ["https://github.com/org/infra"],
    zipInputs: [{ name: "bundle.zip", bytes: multiRepoZip }],
    tierId: "slopcheck",
    fetchUrlRepoFn: async (parsed) => ({
      paths: ["wrangler.toml"],
      files: { "wrangler.toml": 'name = "infra"\n' },
      bytesRead: 16,
    }),
  });
  assert.equal(paidCombo.ok, true);
  assert.equal(paidCombo.repositories.length, 3);
  assert.equal(paidCombo.privateSource, true);
});

test("parseZipArchive rejects malformed archives, multi-disk ZIPs, and tracks explicit exclusions", async () => {
  await assert.rejects(
    () => parseZipArchive(new Uint8Array([1, 2, 3, 4])),
    (e) => e instanceof ZipSecurityError && e.code === "invalid_zip"
  );

  // Multi-disk EOCD header rejection
  const valid = buildTestZip([{ name: "app/index.js", data: "export const x = 1;\n" }]);
  const multiDisk = new Uint8Array(valid);
  new DataView(multiDisk.buffer).setUint16(multiDisk.length - 22 + 4, 1, true);
  await assert.rejects(
    () => parseZipArchive(multiDisk),
    (e) => e instanceof ZipSecurityError && e.code === "invalid_zip"
  );

  // Explicit exclusion ledger for dependencies, binary assets, and empty files
  const mixedZip = buildTestZip([
    { name: "proj/package.json", data: '{"name":"proj"}' },
    { name: "proj/src/index.ts", data: "export const ok = true;\n" },
    { name: "proj/node_modules/pkg/index.js", data: "module.exports = 1;\n" },
    { name: "proj/assets/logo.png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]) },
    { name: "proj/empty.txt", data: "" },
  ]);
  const parsed = await parseZipArchive(mixedZip);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.exclusions.dependenciesAndBuild, 1);
  assert.equal(parsed.exclusions.binaryFiles, 1);
  assert.equal(parsed.exclusions.emptyFiles, 1);
});

test("runBrowserAssessment inspects >40 eligible files, detects deep defect, and reports full inventory & check states", async () => {
  const files = {
    "package.json": JSON.stringify({ name: "large-app", scripts: { test: "node --test" } }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
    "test/smoke.test.ts": "import assert from 'node:assert'; assert.ok(true);\n",
  };
  for (let i = 1; i <= 54; i++) {
    files[`src/modules/mod${String(i).padStart(2, "0")}.ts`] = `export const val${i} = ${i};\n`;
  }
  // File #55 (beyond the legacy 40-file cap) contains an unsafe HTML sink
  files["src/modules/z55-renderer.ts"] = "export function renderRaw(html: string) { document.body.innerHTML = html; }\n";

  const paths = [...Object.keys(files), "node_modules/dep/index.js", "assets/hero.png"];
  const result = await runBrowserAssessment({
    repoName: "local/large-app",
    branch: "local-zip",
    paths,
    files,
    bytesRead: 4096,
    privateSource: true,
    failedReads: [{ path: "src/broken.ts", reason: "http_500" }],
  });

  const findingIds = result.report.backlog.tickets.map((t) => `${t.title} ${t.evidence.join(",")}`);
  assert.ok(
    findingIds.some((txt) => txt.includes("z55-renderer.ts")),
    "defect in file #55 beyond legacy 40-file sampler is detected"
  );

  const inv = result.coverage.inventorySummary;
  assert.equal(inv.totalDiscovered, paths.length);
  assert.equal(inv.eligibleFiles, Object.keys(files).length);
  assert.equal(inv.inspectedFiles, Object.keys(files).length);
  assert.equal(inv.excludedByReason.dependenciesAndBuild, 1);
  assert.equal(inv.excludedByReason.binaryOrAsset, 1);
  assert.equal(inv.excludedByReason.failedReads, 1);

  const states = result.coverage.checkStates;
  assert.ok(states.some((s) => s.state === "not_run" && s.tool === "gitleaks"));
  assert.ok(states.some((s) => s.state === "confirmed_finding"));
  assert.ok(states.some((s) => s.state === "incomplete"));
});
