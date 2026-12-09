/* Zero-dependency pure-JS ZIP archive parser for Browser, Node, and Cloudflare Workers.
 *
 * Security controls:
 *   - Rejects encrypted entries, Unix symlinks, null bytes, absolute paths,
 *     Windows drive letters, and `..` path traversal.
 *   - Rejects multi-disk and ZIP64 archives cleanly with plain-language errors.
 *   - Parses Central Directory headers, validates bounds against EOCD, and
 *     verifies actual decompressed byte lengths against archive headers and
 *     configurable zip-bomb ratio/byte limits.
 *   - Never executes submitted code.
 */

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

export const DEFAULT_ZIP_LIMITS = {
  maxCompressedBytes: 30 * 1024 * 1024,
  maxEntries: 20_000,
  maxFileBytes: 256 * 1024,
  maxTotalUncompressedBytes: 18 * 1024 * 1024,
  maxCompressionRatio: 100,
};

export class ZipSecurityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ZipSecurityError";
    this.code = code;
  }
}

const BINARY_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|bmp|ico|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|mp[34]|wav|ogg|webm|mov|avi|woff2?|ttf|otf|eot|so|dylib|dll|exe|bin|wasm|class|jar|lockb|db|sqlite3?|parquet)$/i;

const TEXT_EXT_RE =
  /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts|vue|svelte|astro|mdx?|py|rb|go|php|java|kt|swift|cs|rs|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|txt|rst|env|sh|bash|zsh|sql|html?|css|scss|sass|less|xml|svg|graphql|gql|proto|lock|gradle|properties|tf|hcl|dockerfile|gitignore|gitattributes|editorconfig|npmrc|nvmrc)$/i;

function u16(view, off) {
  return view.getUint16(off, true);
}

function u32(view, off) {
  return view.getUint32(off, true);
}

function normalizeAndValidateZipPath(rawName) {
  if (typeof rawName !== "string" || rawName.length === 0) return { ok: false, reason: "empty_path" };
  if (rawName.includes("\0")) return { ok: false, reason: "null_byte" };
  const slashNorm = rawName.replace(/\\/g, "/");
  if (/^[a-zA-Z]:/.test(slashNorm) || slashNorm.startsWith("/")) {
    return { ok: false, reason: "absolute_path" };
  }
  const parts = slashNorm.split("/").filter((seg) => seg !== "" && seg !== ".");
  if (parts.some((seg) => seg === "..")) {
    return { ok: false, reason: "path_traversal" };
  }
  const clean = parts.join("/");
  return { ok: true, path: clean, isDir: slashNorm.endsWith("/") };
}

function isProbablyTextBytes(name, bytes) {
  if (BINARY_EXT_RE.test(name)) return false;
  if (TEXT_EXT_RE.test(name)) return true;
  if (bytes.length === 0) return true;
  const probe = bytes.subarray(0, Math.min(4096, bytes.length));
  for (const byte of probe) {
    if (byte === 0) return false;
  }
  return true;
}

async function inflateRawBounded(compressedSlice, maxOutputBytes) {
  if (typeof DecompressionStream !== "function") {
    throw new ZipSecurityError("unsupported_runtime", "Deflate decompression stream is not available in this runtime.");
  }
  const stream = new Blob([compressedSlice]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxOutputBytes) {
      await reader.cancel().catch(() => {});
      return { exceeded: true, total };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return { exceeded: false, bytes: out };
}

function findEocdOffset(bytes, view) {
  const minOff = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOff; i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.length) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * Parse a ZIP Uint8Array into bounded validated entries + git-boundary hints + exclusion ledger.
 * @param {Uint8Array} bytes
 * @param {object} [limits]
 */
export async function parseZipArchive(bytes, limits = {}) {
  const config = { ...DEFAULT_ZIP_LIMITS, ...limits };
  if (!(bytes instanceof Uint8Array)) {
    throw new ZipSecurityError("invalid_zip", "ZIP input must be a byte array.");
  }
  if (bytes.length > config.maxCompressedBytes) {
    throw new ZipSecurityError(
      "too_large",
      `Archive is ${Math.round(bytes.length / 1024 / 1024)} MB compressed, exceeding the ${Math.round(config.maxCompressedBytes / 1024 / 1024)} MB limit.`
    );
  }
  if (bytes.length < 22) {
    throw new ZipSecurityError("invalid_zip", "The uploaded file is not a valid ZIP archive.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOff = findEocdOffset(bytes, view);
  if (eocdOff === -1) {
    throw new ZipSecurityError("invalid_zip", "Could not locate ZIP central directory.");
  }

  const diskNumber = u16(view, eocdOff + 4);
  const cdStartDisk = u16(view, eocdOff + 6);
  if (diskNumber !== 0 || cdStartDisk !== 0) {
    throw new ZipSecurityError("invalid_zip", "Multi-disk split ZIP archives are not supported.");
  }

  const totalEntries = u16(view, eocdOff + 10);
  const cdSize = u32(view, eocdOff + 12);
  const cdOffset = u32(view, eocdOff + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipSecurityError("unsupported_zip64", "ZIP64 archives are not supported in the browser.");
  }
  if (totalEntries > config.maxEntries || cdOffset + cdSize > eocdOff) {
    throw new ZipSecurityError("invalid_zip", "ZIP entry count or central directory bounds exceed safe limits.");
  }

  const decoderUtf8 = new TextDecoder("utf-8", { fatal: false });
  const gitMarkers = new Set();
  const entries = [];
  const allPaths = [];
  const exclusions = {
    osMetadata: 0,
    gitMetadata: 0,
    dependenciesAndBuild: 0,
    oversizedFiles: 0,
    emptyFiles: 0,
    binaryFiles: 0,
    unsupportedCompression: 0,
    totalSizeBudgetSkipped: 0,
  };
  const excludedSample = [];
  const recordExclusion = (path, reason) => {
    if (excludedSample.length < 30) excludedSample.push({ path, reason });
  };

  let totalDecompressed = 0;
  let offset = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > eocdOff || u32(view, offset) !== SIG_CEN) {
      throw new ZipSecurityError("invalid_zip", "Corrupted ZIP central directory entry.");
    }
    const flags = u16(view, offset + 8);
    const method = u16(view, offset + 10);
    const compressedSize = u32(view, offset + 20);
    const uncompressedSize = u32(view, offset + 24);
    const nameLen = u16(view, offset + 28);
    const extraLen = u16(view, offset + 30);
    const commentLen = u16(view, offset + 32);
    const externalAttrs = u32(view, offset + 38);
    const localHeaderOff = u32(view, offset + 42);
    const nextOffset = offset + 46 + nameLen + extraLen + commentLen;
    if (nextOffset > cdOffset + cdSize) {
      throw new ZipSecurityError("invalid_zip", "ZIP directory header extends past central directory bounds.");
    }

    const rawName = decoderUtf8.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset = nextOffset;

    if (flags & 0x01) {
      throw new ZipSecurityError("encrypted_archive", `Encrypted ZIP entries ("${rawName}") are not supported.`);
    }
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new ZipSecurityError("symlink_rejected", `Symbolic link entry "${rawName}" rejected by archive security policy.`);
    }

    const norm = normalizeAndValidateZipPath(rawName);
    if (!norm.ok) {
      throw new ZipSecurityError("path_traversal", `Unsafe archive path "${rawName}" (${norm.reason}).`);
    }
    if (!norm.path || norm.isDir) continue;

    // Skip OS metadata and dependency/build bloat, while recording `.git` repo boundaries
    if (/(?:^|\/)(?:__MACOSX|\.DS_Store|._[^/]+)$/.test(norm.path) || norm.path.startsWith("__MACOSX/")) {
      exclusions.osMetadata++;
      continue;
    }
    const gitIdx = norm.path.split("/").indexOf(".git");
    if (gitIdx !== -1) {
      const repoPrefix = norm.path.split("/").slice(0, gitIdx).join("/");
      gitMarkers.add(repoPrefix);
      exclusions.gitMetadata++;
      continue;
    }
    if (/(?:^|\/)(?:node_modules|vendor|\.next|dist|build|\.venv|venv|__pycache__)\//.test(norm.path)) {
      exclusions.dependenciesAndBuild++;
      recordExclusion(norm.path, "dependencies_or_build");
      continue;
    }

    if (uncompressedSize > 64 * 1024 && (compressedSize === 0 || uncompressedSize / compressedSize > config.maxCompressionRatio)) {
      throw new ZipSecurityError("zip_bomb", `Entry "${norm.path}" exceeds safe compression ratio (${config.maxCompressionRatio}x).`);
    }

    allPaths.push(norm.path);

    if (uncompressedSize === 0) {
      exclusions.emptyFiles++;
      recordExclusion(norm.path, "empty_file");
      continue;
    }
    if (uncompressedSize > config.maxFileBytes) {
      exclusions.oversizedFiles++;
      recordExclusion(norm.path, "exceeds_file_size_limit");
      continue;
    }
    if (totalDecompressed + uncompressedSize > config.maxTotalUncompressedBytes) {
      exclusions.totalSizeBudgetSkipped++;
      recordExclusion(norm.path, "exceeds_archive_memory_budget");
      continue;
    }

    if (localHeaderOff + 30 > cdOffset || u32(view, localHeaderOff) !== SIG_LOC) {
      throw new ZipSecurityError("invalid_zip", `Invalid local file header for "${norm.path}".`);
    }
    const locNameLen = u16(view, localHeaderOff + 26);
    const locExtraLen = u16(view, localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + locNameLen + locExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new ZipSecurityError("invalid_zip", `Truncated payload for "${norm.path}".`);
    }
    const payload = bytes.subarray(dataStart, dataEnd);

    let fileBytes;
    if (method === 0) {
      if (compressedSize !== uncompressedSize || payload.byteLength > config.maxFileBytes || totalDecompressed + payload.byteLength > config.maxTotalUncompressedBytes) {
        throw new ZipSecurityError("invalid_zip", `Stored entry "${norm.path}" has mismatched or oversized payload bounds.`);
      }
      fileBytes = payload;
    } else if (method === 8) {
      const remaining = Math.max(0, config.maxTotalUncompressedBytes - totalDecompressed);
      const cap = Math.min(config.maxFileBytes, remaining);
      const inflated = await inflateRawBounded(payload, cap);
      if (inflated.exceeded) {
        if (compressedSize === 0 || cap / compressedSize > config.maxCompressionRatio) {
          throw new ZipSecurityError("zip_bomb", `Entry "${norm.path}" exceeded declared size limits.`);
        }
        exclusions.oversizedFiles++;
        recordExclusion(norm.path, "exceeds_file_size_limit");
        continue;
      }
      fileBytes = inflated.bytes;
    } else {
      exclusions.unsupportedCompression++;
      recordExclusion(norm.path, "unsupported_compression");
      continue;
    }

    if (fileBytes.length > 64 * 1024 && (compressedSize === 0 || fileBytes.length / compressedSize > config.maxCompressionRatio)) {
      throw new ZipSecurityError("zip_bomb", `Entry "${norm.path}" exceeded compression ratio limit.`);
    }

    totalDecompressed += fileBytes.length;
    if (!isProbablyTextBytes(norm.path, fileBytes)) {
      exclusions.binaryFiles++;
      recordExclusion(norm.path, "binary_file");
      continue;
    }

    entries.push({
      path: norm.path,
      size: fileBytes.length,
      text: decoderUtf8.decode(fileBytes),
    });
  }

  return {
    allPaths,
    entries,
    gitMarkers: [...gitMarkers],
    totalDecompressed,
    exclusions,
    excludedSample,
  };
}
