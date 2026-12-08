import { test } from "node:test";
import assert from "node:assert/strict";

import { parseZipArchive, ZipSecurityError } from "../src/ingestion/zip.js";
import { detectArchiveRepositories, ingestProjectSources } from "../src/ingestion/source.js";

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
