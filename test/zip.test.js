import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { extractZip, isUnsafeArchivePath } from "../src/repo/zip.js";

/* Minimal ZIP writer for fixtures. Stored and deflated entries, optional unix
 * mode in the external attributes, so the tests can fake a symlink. */
export function makeZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const body = Buffer.from(entry.data ?? "", "utf8");
    const method = entry.method ?? 8;
    const payload = method === 8 ? deflateRawSync(body) : body;
    const mode = entry.mode ?? 0o100644;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(0, 10);
    lh.writeUInt32LE(0, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(body.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    local.push(lh, nameBuf, payload);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x031e, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(0, 12);
    ch.writeUInt32LE(0, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(body.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE((mode << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);

    offset += 30 + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBuf, eocd]);
}

test("extractZip reads stored and deflated entries", async () => {
  const zip = makeZip([
    { name: "app/package.json", data: '{"name":"app"}', method: 0 },
    { name: "app/src/index.ts", data: "export const x = 1;\n" },
  ]);
  const tree = await extractZip(zip);
  assert.deepEqual(tree.paths.sort(), ["app/package.json", "app/src/index.ts"]);
  assert.equal(tree.files["app/package.json"], '{"name":"app"}');
  assert.equal(tree.files["app/src/index.ts"], "export const x = 1;\n");
  assert.equal(tree.treeFiles, 2);
  assert.match(tree.archiveSha256, /^[a-f0-9]{64}$/);
});

test("extractZip rejects path traversal, absolute paths and backslash escapes", async () => {
  const zip = makeZip([
    { name: "ok.txt", data: "fine" },
    { name: "../escape.txt", data: "bad" },
    { name: "/etc/passwd", data: "bad" },
    { name: "..\\windows.txt", data: "bad" },
  ]);
  const tree = await extractZip(zip);
  assert.deepEqual(Object.keys(tree.files), ["ok.txt"]);
  assert.deepEqual(
    tree.rejectedEntries.map((r) => r.reason),
    ["path_traversal", "path_traversal", "path_traversal"]
  );
});

test("extractZip refuses symlink entries instead of following them", async () => {
  const zip = makeZip([
    { name: "link", data: "/etc/passwd", mode: 0o120777 },
    { name: "real.ts", data: "export {};\n" },
  ]);
  const tree = await extractZip(zip);
  assert.deepEqual(Object.keys(tree.files), ["real.ts"]);
  assert.equal(tree.rejectedEntries[0].reason, "symlink_entry");
});

test("extractZip rejects a non-ZIP file and an empty archive with a clear error", async () => {
  await assert.rejects(() => extractZip(Buffer.from("not a zip at all")), /not a ZIP archive/);
  await assert.rejects(() => extractZip(Buffer.alloc(0)), /empty/);
});

test("extractZip stops a zip bomb before inflating it", async () => {
  const big = "a".repeat(300 * 1024);
  const zip = makeZip([{ name: "big.txt", data: big }]);
  await assert.rejects(
    () => extractZip(zip, { maxFileBytes: 1024 * 1024, maxTotalBytes: 64 * 1024 }),
    /expands beyond the allowed size/
  );
});

test("isUnsafeArchivePath blocks the traversal shapes we care about", () => {
  for (const bad of ["../x", "/x", "C:/x", "a/../b", ".\\x", ""]) {
    assert.equal(isUnsafeArchivePath(bad), true, bad);
  }
  for (const ok of ["src/index.js", "a/b/c.md", "package.json"]) {
    assert.equal(isUnsafeArchivePath(ok), false, ok);
  }
});
