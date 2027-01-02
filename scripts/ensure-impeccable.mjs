#!/usr/bin/env node
/* Provision the pinned Impeccable engine (0.1.46) for design scanners and tests.
 *
 * AX-223: the centrally-owned Git Flow Promotion workflow runs `npm test` without
 * installing Impeccable, so the test suite must be self-sufficient. This script
 * is a no-op when a 0.1.46 engine is already resolvable via IMPECCABLE_BIN, the
 * ~/.impeccable/bin/0.1.46 cache, or PATH. Otherwise it downloads the pinned
 * release asset for this platform, verifies its pinned sha256, and installs it
 * into the same cache location the lazy launcher uses.
 *
 * Network/download failures print a warning and exit 0; the scanners then report
 * `unavailable` and the acceptance gate fails closed as designed.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const VERSION = "0.1.46";
const RELEASE = `https://github.com/pbakaus/impeccable/releases/download/engine-v${VERSION}`;

const ASSETS = {
  "linux-x64": { file: "impeccable-linux-x64", sha256: "a00d3aeb0bee19a4264246756f0bb9d7f2cc0ee60c9f9e9b78b3eb7c47be50e4" },
  "linux-arm64": { file: "impeccable-linux-arm64", sha256: "523790946086663ba5e7b58f1a19040b50981c1228cb3484bc05e140457b4a4e" },
  "darwin-arm64": { file: "impeccable-darwin-arm64", sha256: "9200e60780d2681038ce6471c4cf3b1d9dfb5ffc692eec029a766136c4613608" },
  "darwin-x64": { file: "impeccable-darwin-x64", sha256: "26270e85bf908712f1509031bd320871d18bb10c5341ef842239ccd78cf54a14" },
  "win32-x64": { file: "impeccable-windows-x64.exe", sha256: "f5e6080bfc6fa27c066e2cbbdb3e08301cf380052a5192245d9f636be11d683b" },
};

const EXE = process.platform === "win32" ? "impeccable.exe" : "impeccable";

function versionOf(path) {
  try {
    const r = spawnSync(path, ["--version"], { encoding: "utf8", timeout: 10000 });
    if (r.status !== 0) return null;
    return `${r.stdout || ""}${r.stderr || ""}`.trim();
  } catch {
    return null;
  }
}

function findEngine() {
  const candidates = [];
  if (process.env.IMPECCABLE_BIN) candidates.push(process.env.IMPECCABLE_BIN);
  const homeRoot = join(process.env.HOME || homedir(), ".impeccable", "bin");
  candidates.push(join(homeRoot, VERSION, EXE));
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (dir) candidates.push(join(dir, EXE));
  }
  for (const c of candidates) {
    if (!existsSync(c)) continue;
    const v = versionOf(c);
    if (v && v.includes(VERSION)) return c;
  }
  return null;
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
}

async function main() {
  if (findEngine()) return 0;
  const asset = ASSETS[`${process.platform}-${process.arch}`];
  if (!asset) {
    console.error(`[ensure-impeccable] No pinned Impeccable asset for ${process.platform}-${process.arch}; skipping.`);
    return 0;
  }
  const homeRoot = join(process.env.HOME || homedir(), ".impeccable", "bin");
  const dir = join(homeRoot, VERSION);
  const dest = join(dir, EXE);
  const tmp = join(tmpdir(), `impeccable-${VERSION}-${process.pid}-${Date.now()}`);
  try {
    await download(`${RELEASE}/${asset.file}`, tmp);
    const hash = createHash("sha256").update(await readFile(tmp)).digest("hex");
    if (hash !== asset.sha256) throw new Error(`sha256 mismatch: got ${hash}, expected ${asset.sha256}`);
    mkdirSync(dir, { recursive: true });
    renameSync(tmp, dest);
    chmodSync(dest, 0o755);
    const v = versionOf(dest);
    console.error(`[ensure-impeccable] Installed Impeccable ${v || VERSION} at ${dest}`);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    console.error(`[ensure-impeccable] Could not provision Impeccable ${VERSION}: ${err.message}. Scanners will report unavailable.`);
  }
  return 0;
}

process.exit(await main());
