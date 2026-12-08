/* Hardened tar.gz archive extraction with traversal, symlink, and zip-bomb controls.
 *
 * Rejects symlinks, hardlinks, device nodes, absolute paths, and `..` segments
 * before allocating file content or writing extracted workspaces to tmpfs.
 */

import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { DEFAULT_LIMITS, RepoError } from "../src/repo/tar.js";

const TAR_BLOCK = 512;

const TEXT_EXT =
  /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts|vue|svelte|astro|py|rb|go|php|java|kt|swift|cs|rs|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|md|markdown|txt|rst|env|sh|bash|zsh|sql|html|htm|css|scss|sass|less|xml|svg|graphql|gql|proto|lock|gradle|properties|tf|hcl|dockerfile|gitignore|gitattributes|editorconfig|npmrc|nvmrc)$/i;

const BINARY_EXT =
  /\.(?:png|jpe?g|gif|webp|bmp|ico|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|mp[34]|wav|ogg|webm|mov|avi|woff2?|ttf|otf|eot|so|dylib|dll|exe|bin|wasm|class|jar|lockb|db|sqlite3?|parquet)$/i;

function cString(bytes, start, length) {
  let end = start;
  const limit = start + length;
  while (end < limit && bytes[end] !== 0) end++;
  return new TextDecoder("utf-8").decode(bytes.subarray(start, end));
}

function octal(bytes, start, length) {
  const raw = cString(bytes, start, length).trim();
  if (!raw) return 0;
  const value = Number.parseInt(raw, 8);
  return Number.isFinite(value) ? value : 0;
}

function stripRoot(path) {
  const slash = path.indexOf("/");
  return slash === -1 ? path : path.slice(slash + 1);
}

function isProbablyText(name, bytes) {
  if (BINARY_EXT.test(name)) return false;
  if (TEXT_EXT.test(name)) return true;
  if (bytes.length === 0) return true;
  const probe = bytes.subarray(0, Math.min(4096, bytes.length));
  for (const byte of probe) if (byte === 0) return false;
  return true;
}

export function isUnsafeArchivePath(rawRel) {
  const norm = String(rawRel || "").replace(/\\/g, "/");
  if (!norm || norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return true;
  const parts = norm.split("/").filter(Boolean);
  return parts.some((seg) => seg === ".." || seg === ".");
}

/**
 * Safely decompress and extract gzipped tarbytes, enforcing size caps and
 * blocking path-traversal and link entries. Optionally writes safe files to `destDir`.
 */
export async function safeExtractTarGz(compressed, limits = {}, destDir = null) {
  const config = { ...DEFAULT_LIMITS, ...limits };

  if (compressed.length > config.maxCompressedBytes) {
    throw new RepoError("too_large", "Compressed archive exceeds maximum allowed size.");
  }

  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const chunks = [];
  let total = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > config.maxTotalBytes * 8) {
        throw new RepoError("too_large", "Uncompressed archive exceeds the read limit.");
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const decompressed = Buffer.concat(chunks, total);

  const allPaths = [];
  const candidates = [];
  const rejectedEntries = [];
  const omissions = { binary: 0, oversized: 0, budget: 0, rejected: 0 };
  let archiveCommit = null;
  let entriesSeen = 0;
  let pendingLongName = null;
  let pendingPaxPath = null;

  let offset = 0;
  while (offset + TAR_BLOCK <= decompressed.length) {
    const block = decompressed.subarray(offset, offset + TAR_BLOCK);
    if (block.every((byte) => byte === 0)) break;

    const headerName = cString(block, 0, 100);
    const prefix = cString(block, 345, 155);
    const size = octal(block, 124, 12);
    const type = String.fromCharCode(block[156]) || "0";
    const dataStart = offset + TAR_BLOCK;
    const dataEnd = dataStart + size;
    const padded = dataStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;

    if (dataEnd > decompressed.length) {
      throw new RepoError("corrupt_archive", "Tar archive truncated mid-entry.");
    }

    if (type === "g") {
      const payload = cString(decompressed, dataStart, size);
      archiveCommit ||= payload.match(/(?:^|\n)\d+ comment=([0-9a-f]{40})\n/)?.[1] || null;
      offset = padded;
      continue;
    }
    if (type === "L" || type === "x") {
      const payload = decompressed.subarray(dataStart, dataEnd);
      const text = new TextDecoder("utf-8").decode(payload);
      if (type === "L") pendingLongName = text.replace(/\0+$/, "");
      else {
        const match = text.match(/\d+ path=([^\n]+)\n/);
        if (match) pendingPaxPath = match[1];
      }
      offset = padded;
      continue;
    }

    let name = headerName;
    if (pendingPaxPath) name = pendingPaxPath;
    else if (pendingLongName) name = pendingLongName;
    else if (prefix) name = `${prefix}/${headerName}`;
    pendingPaxPath = null;
    pendingLongName = null;

    // Block symlinks (2), hardlinks (1), char/block/fifo nodes (3,4,6)
    if (type === "1" || type === "2" || type === "3" || type === "4" || type === "6") {
      omissions.rejected++;
      rejectedEntries.push({ path: stripRoot(name), reason: `disallowed_tar_type_${type}` });
      offset = padded;
      continue;
    }

    if (type === "0" || type === "\0" || type === "7") {
      const relativePath = stripRoot(name);
      const isOsJunk = /(?:^|\/)(?:\._[^/]+|\.DS_Store)$/.test(relativePath);
      if (relativePath && !relativePath.endsWith("/") && !isOsJunk) {
        entriesSeen++;
        if (isUnsafeArchivePath(relativePath) || isAbsolute(name)) {
          omissions.rejected++;
          rejectedEntries.push({ path: relativePath, reason: "path_traversal" });
        } else if (allPaths.length >= config.maxEntries) {
          omissions.budget++;
        } else {
          allPaths.push(relativePath);
          const body = decompressed.subarray(dataStart, dataEnd);
          if (!isProbablyText(relativePath, body)) omissions.binary++;
          else if (size > config.maxFileBytes) omissions.oversized++;
          else candidates.push({ path: relativePath, body, size });
        }
      }
    }

    offset = padded;
  }

  const files = {};
  let bytesRead = 0;
  let filesRead = 0;

  for (const candidate of candidates) {
    if (filesRead >= config.maxFiles || bytesRead + candidate.size > config.maxTotalBytes) {
      omissions.budget++;
      continue;
    }
    const text = new TextDecoder("utf-8").decode(candidate.body);
    files[candidate.path] = text;
    bytesRead += candidate.size;
    filesRead++;

    if (destDir) {
      const dest = resolve(destDir, candidate.path);
      const relCheck = relative(destDir, dest);
      if (!relCheck || relCheck.startsWith("..") || isAbsolute(relCheck)) continue;
      await mkdir(dirname(dest), { recursive: true });
      if (!lstatSync(dirname(dest)).isSymbolicLink()) {
        await writeFile(dest, text, "utf8");
      }
    }
  }


  return {
    paths: allPaths,
    files,
    bytesRead,
    treeFiles: entriesSeen + rejectedEntries.filter(({ reason }) => reason !== "path_traversal").length,
    truncated: Boolean(omissions.budget || omissions.oversized || omissions.rejected),
    skippedFiles: omissions.budget + omissions.oversized,
    omissions,
    archiveCommit,
    archiveSha256: createHash("sha256").update(compressed).digest("hex"),
    rejectedEntries,
  };
}
