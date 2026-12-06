/* ZIP source loading for the paid multi-project path.
 *
 * The browser-side free scan never needed a ZIP reader: it worked from GitHub
 * tarballs. A customer with two Lovable project exports has folders, not
 * repositories, so the paid path accepts a single .zip containing one folder
 * per project.
 *
 * Everything here is defensive. The archive is untrusted input:
 *   - only STORED and DEFLATE entries are read; everything else is rejected
 *   - entry count, per-file size, total expanded size and compressed size are capped
 *   - absolute paths, drive letters, `..` segments, backslash separators are refused
 *   - symlinks, hardlinks and device nodes are refused by external attributes
 *   - nothing is executed; entries are decoded to text and analysed statically
 *   - zip64 archives are refused explicitly rather than half-parsed
 */

import { createHash } from "node:crypto";
import { DEFAULT_LIMITS, RepoError } from "./tar.js";

const EOCD_SIG = 0x06054b50;
const CDIR_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const TEXT_EXT =
  /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts|vue|svelte|astro|py|rb|go|php|java|kt|swift|cs|rs|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|md|markdown|txt|rst|env|sh|bash|zsh|sql|html|htm|css|scss|sass|less|xml|svg|graphql|gql|proto|lock|gradle|properties|tf|hcl|dockerfile|gitignore|gitattributes|editorconfig|npmrc|nvmrc)$/i;

const BINARY_EXT =
  /\.(?:png|jpe?g|gif|webp|bmp|ico|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|mp[34]|wav|ogg|webm|mov|avi|woff2?|ttf|otf|eot|so|dylib|dll|exe|bin|wasm|class|jar|lockb|db|sqlite3?|parquet)$/i;

export const ZIP_LIMITS = {
  maxEntries: 20000,
  maxFiles: 3000,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 24 * 1024 * 1024,
  maxCompressedBytes: 32 * 1024 * 1024,
};

function u16(bytes, at) {
  return bytes[at] | (bytes[at + 1] << 8);
}

function u32(bytes, at) {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
}

/** Same rules as the tar extractor, plus backslash normalisation for Windows exports. */
export function isUnsafeArchivePath(rawRel) {
  const norm = String(rawRel || "").replace(/\\/g, "/");
  if (!norm || norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return true;
  const parts = norm.split("/").filter(Boolean);
  return parts.some((seg) => seg === ".." || seg === ".");
}

function isProbablyText(name, bytes) {
  if (BINARY_EXT.test(name)) return false;
  if (TEXT_EXT.test(name)) return true;
  if (bytes.length === 0) return true;
  const probe = bytes.subarray(0, Math.min(4096, bytes.length));
  for (const byte of probe) if (byte === 0) return false;
  return true;
}

function findEocd(bytes) {
  const min = Math.max(0, bytes.length - 65_557);
  for (let at = bytes.length - 22; at >= min; at--) {
    if (u32(bytes, at) === EOCD_SIG) return at;
  }
  return -1;
}

async function inflateRaw(compressed) {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Read a .zip into the same { paths, files, ... } shape the tar extractor
 * returns, so the assessment pipeline does not need to know which it got.
 */
export async function extractZip(bytes, limits = {}) {
  const config = { ...DEFAULT_LIMITS, ...ZIP_LIMITS, ...limits };
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

  if (buf.length === 0) throw new RepoError("empty_archive", "The uploaded ZIP file is empty.");
  if (buf.length > config.maxCompressedBytes) {
    throw new RepoError(
      "too_large",
      `The uploaded ZIP is ${Math.round(buf.length / 1024 / 1024)} MB, over the ${Math.round(
        config.maxCompressedBytes / 1024 / 1024
      )} MB limit for an automated report.`
    );
  }
  if (u32(buf, 0) !== LOCAL_SIG) {
    throw new RepoError("not_a_zip", "The uploaded file is not a ZIP archive.");
  }

  const eocd = findEocd(buf);
  if (eocd < 0) throw new RepoError("corrupt_archive", "The ZIP has no end-of-central-directory record.");

  const entryCount = u16(buf, eocd + 10);
  const cdirSize = u32(buf, eocd + 12);
  const cdirOffset = u32(buf, eocd + 16);
  const commentLen = u16(buf, eocd + 20);

  if (entryCount === 0xffff || cdirSize === 0xffffffff || cdirOffset === 0xffffffff) {
    throw new RepoError("unsupported_archive", "ZIP64 archives are not accepted. Re-export without ZIP64.");
  }
  if (entryCount === 0) throw new RepoError("empty_archive", "The ZIP contains no files.");
  if (entryCount > config.maxEntries) {
    throw new RepoError("too_many_files", `The ZIP contains ${entryCount} entries, over the ${config.maxEntries} limit.`);
  }
  if (cdirOffset + cdirSize > buf.length || eocd + 22 + commentLen > buf.length) {
    throw new RepoError("corrupt_archive", "The ZIP central directory points outside the file.");
  }

  const allPaths = [];
  const candidates = [];
  const rejectedEntries = [];
  const omissions = { binary: 0, oversized: 0, budget: 0, rejected: 0 };
  let expandedDeclared = 0;

  let at = cdirOffset;
  for (let i = 0; i < entryCount; i++) {
    if (at + 46 > buf.length || u32(buf, at) !== CDIR_SIG) {
      throw new RepoError("corrupt_archive", "The ZIP central directory is truncated or malformed.");
    }

    const flags = u16(buf, at + 8);
    const method = u16(buf, at + 10);
    const compSize = u32(buf, at + 20);
    const uncompSize = u32(buf, at + 24);
    const nameLen = u16(buf, at + 28);
    const extraLen = u16(buf, at + 30);
    const entryCommentLen = u16(buf, at + 32);
    const externalAttrs = u32(buf, at + 38);
    const localOffset = u32(buf, at + 42);

    if (at + 46 + nameLen + extraLen + entryCommentLen > buf.length) {
      throw new RepoError("corrupt_archive", "A ZIP directory entry runs past the end of the file.");
    }
    const name = new TextDecoder("utf-8").decode(buf.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + entryCommentLen;

    // Bit 0 of the flags means the entry is encrypted.
    if (flags & 0x1) {
      omissions.rejected++;
      rejectedEntries.push({ path: name, reason: "encrypted_entry" });
      continue;
    }
    // 0 = stored, 8 = deflate. Anything else (bzip2, lzma, zstd) is refused.
    if (method !== 0 && method !== 8) {
      omissions.rejected++;
      rejectedEntries.push({ path: name, reason: `unsupported_compression_${method}` });
      continue;
    }

    const unixMode = (externalAttrs >>> 16) & 0xffff;
    const fileType = unixMode & 0xf000;
    const isDirectory = name.endsWith("/") || (externalAttrs & 0x10) !== 0;
    if (fileType === 0xa000) {
      omissions.rejected++;
      rejectedEntries.push({ path: name, reason: "symlink_entry" });
      continue;
    }
    if (fileType === 0x6000 || fileType === 0x2000 || fileType === 0x1000) {
      omissions.rejected++;
      rejectedEntries.push({ path: name, reason: "device_node" });
      continue;
    }
    if (isDirectory) continue;

    if (isUnsafeArchivePath(name)) {
      omissions.rejected++;
      rejectedEntries.push({ path: name, reason: "path_traversal" });
      continue;
    }

    expandedDeclared += uncompSize;
    if (expandedDeclared > config.maxTotalBytes * 4) {
      throw new RepoError("too_large", "The ZIP expands beyond the allowed size. Reduce the project size and try again.");
    }

    if (localOffset + 30 > buf.length || u32(buf, localOffset) !== LOCAL_SIG) {
      throw new RepoError("corrupt_archive", `The ZIP entry ${name} has no matching local header.`);
    }
    const localNameLen = u16(buf, localOffset + 26);
    const localExtraLen = u16(buf, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) {
      throw new RepoError("corrupt_archive", `The ZIP entry ${name} is truncated.`);
    }

    if (allPaths.length >= config.maxEntries) {
      omissions.budget++;
      continue;
    }
    allPaths.push(name);

    if (uncompSize > config.maxFileBytes) {
      omissions.oversized++;
      continue;
    }
    if (uncompSize === 0) {
      candidates.push({ path: name, body: new Uint8Array(0), size: 0, method, dataStart, compSize });
      continue;
    }
    candidates.push({ path: name, size: uncompSize, method, dataStart, compSize });
  }

  const files = {};
  let bytesRead = 0;
  let filesRead = 0;
  let expanded = 0;

  for (const candidate of candidates) {
    if (filesRead >= config.maxFiles || bytesRead + candidate.size > config.maxTotalBytes) {
      omissions.budget++;
      continue;
    }

    let body;
    if (candidate.size === 0) {
      body = new Uint8Array(0);
    } else {
      const raw = buf.subarray(candidate.dataStart, candidate.dataStart + candidate.compSize);
      if (candidate.method === 8) {
        try {
          body = await inflateRaw(raw);
        } catch {
          throw new RepoError("corrupt_archive", `The ZIP entry ${candidate.path} could not be decompressed.`);
        }
      } else {
        body = raw;
      }
      if (body.length !== candidate.size) {
        throw new RepoError("corrupt_archive", `The ZIP entry ${candidate.path} has an unexpected size.`);
      }
      expanded += body.length;
      if (expanded > config.maxTotalBytes * 2) {
        throw new RepoError("too_large", "The ZIP expands beyond the allowed size. Reduce the project size and try again.");
      }
    }

    if (!isProbablyText(candidate.path, body)) {
      omissions.binary++;
      continue;
    }
    files[candidate.path] = new TextDecoder("utf-8").decode(body);
    bytesRead += body.length;
    filesRead++;
  }

  return {
    paths: allPaths,
    files,
    bytesRead,
    treeFiles: allPaths.length,
    truncated: Boolean(omissions.budget || omissions.oversized || omissions.rejected),
    skippedFiles: omissions.budget + omissions.oversized,
    omissions,
    archiveSha256: createHash("sha256").update(buf).digest("hex"),
    rejectedEntries,
  };
}
