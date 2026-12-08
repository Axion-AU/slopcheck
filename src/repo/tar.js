/* Repository source loading.
 *
 * Two pieces:
 *   fetchRepository()      -> gzipped tarball bytes from codeload.github.com
 *   extractTarGz()         -> {paths, files} from the tarball, bounded
 *
 * The tarball route is used instead of the GitHub contents API because a
 * report needs every file, and the contents API costs one request per
 * directory. One download, one rate-limit slot, complete tree.
 */

const TAR_BLOCK = 512;

export const DEFAULT_LIMITS = {
  maxEntries: 20000,
  maxFiles: 1500,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxCompressedBytes: 40 * 1024 * 1024,
};

export class RepoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RepoError";
    this.code = code;
  }
}

/** Extensions we treat as text without sniffing content. */
const TEXT_EXT =
  /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts|vue|svelte|py|rb|go|php|java|kt|swift|cs|rs|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|md|markdown|txt|rst|env|sh|bash|zsh|sql|html|htm|css|scss|sass|less|xml|svg|graphql|gql|proto|lock|gradle|properties|tf|hcl|dockerfile|gitignore|gitattributes|editorconfig|npmrc|nvmrc)$/i;

const BINARY_EXT =
  /\.(?:png|jpe?g|gif|webp|bmp|ico|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|mp[34]|wav|ogg|webm|mov|avi|woff2?|ttf|otf|eot|so|dylib|dll|exe|bin|wasm|class|jar|lockb|db|sqlite3?|parquet)$/i;

const PRIORITY_NAMES = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "tsconfig.json",
  "jsconfig.json",
  "README.md",
  "wrangler.toml",
  "wrangler.jsonc",
  ".gitignore",
  "Dockerfile",
  "docker-compose.yml",
  "LICENSE",
  "LICENCE",
];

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

function isProbablyText(name, bytes) {
  if (BINARY_EXT.test(name)) return false;
  if (TEXT_EXT.test(name)) return true;
  if (bytes.length === 0) return true;
  const probe = bytes.subarray(0, Math.min(4096, bytes.length));
  for (const byte of probe) if (byte === 0) return false;
  return true;
}

function stripRoot(path) {
  const slash = path.indexOf("/");
  return slash === -1 ? path : path.slice(slash + 1);
}

/**
 * Decompress and parse a .tar.gz produced by codeload.
 * @param {Uint8Array} compressed
 * @param {object} [limits]
 */
export async function extractTarGz(compressed, limits = {}) {
  const config = { ...DEFAULT_LIMITS, ...limits };

  if (compressed.length > config.maxCompressedBytes) {
    throw new RepoError(
      "too_large",
      `The repository archive is ${Math.round(compressed.length / 1024 / 1024)} MB compressed, over the ${Math.round(
        config.maxCompressedBytes / 1024 / 1024
      )} MB limit for an automated report.`
    );
  }

  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const decompressed = new Uint8Array(await new Response(stream).arrayBuffer());

  const allPaths = [];
  const candidates = [];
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

    if (type === "L" || type === "x") {
      // GNU long name / pax extended header: the next entry carries the real path.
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

    if (type === "0" || type === "\0" || type === "7") {
      let name = headerName;
      if (pendingPaxPath) name = pendingPaxPath;
      else if (pendingLongName) name = pendingLongName;
      else if (prefix) name = `${prefix}/${headerName}`;
      pendingPaxPath = null;
      pendingLongName = null;

      const relative = stripRoot(name);
      const isOsJunk = /(?:^|\/)(?:\._[^/]+|\.DS_Store)$/.test(relative);
      if (relative && !relative.endsWith("/") && !isOsJunk && allPaths.length < config.maxEntries) {
        allPaths.push(relative);
        if (size > 0 && size <= config.maxFileBytes) {
          const body = decompressed.subarray(dataStart, dataEnd);
          if (isProbablyText(relative, body)) {
            candidates.push({ path: relative, body, size });
          }
        }
      }
    }

    offset = padded;
  }

  // Read priority files first, then everything else shallow-first, until the
  // byte or file budget is spent. Truncation is reported, never hidden.
  const nameOf = (path) => path.split("/").pop();
  const depthOf = (path) => path.split("/").length;
  candidates.sort((a, b) => {
    const pa = PRIORITY_NAMES.includes(nameOf(a.path)) && depthOf(a.path) === 1 ? 0 : 1;
    const pb = PRIORITY_NAMES.includes(nameOf(b.path)) && depthOf(b.path) === 1 ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (depthOf(a.path) !== depthOf(b.path)) return depthOf(a.path) - depthOf(b.path);
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });

  const files = {};
  let bytesRead = 0;
  let truncated = allPaths.length >= config.maxEntries;

  for (const candidate of candidates) {
    if (Object.keys(files).length >= config.maxFiles) {
      truncated = true;
      break;
    }
    if (bytesRead + candidate.size > config.maxTotalBytes) {
      truncated = true;
      continue;
    }
    files[candidate.path] = new TextDecoder("utf-8").decode(candidate.body);
    bytesRead += candidate.size;
  }

  const read = Object.keys(files).length;
  if (read < candidates.length) truncated = true;

  return {
    paths: allPaths,
    files,
    bytesRead,
    truncated,
    skippedFiles: Math.max(0, candidates.length - read),
  };
}

/**
 * Download the repository tarball. Requires a GitHub token in the Worker: an
 * anonymous request is limited to 60 per hour per IP, which is not a budget a
 * paid order can depend on.
 */
export async function fetchRepository(
  { owner, repo, ref = "HEAD", token, fetchImpl = fetch },
  limits = {}
) {
  const config = { ...DEFAULT_LIMITS, ...limits };
  const url = `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/${encodeURIComponent(ref)}`;
  const headers = { "User-Agent": "slopcheck-report/2.0 (+https://slopcheck.axionventures.com.au)" };
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetchImpl(url, { headers, redirect: "follow" });
  } catch (error) {
    throw new RepoError("network", `Could not reach GitHub to download the repository: ${error.message}`);
  }

  if (response.status === 404) {
    throw new RepoError(
      "not_found",
      "GitHub returned 404 for this repository. It may be private, renamed, deleted, or the URL may be wrong."
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new RepoError(
      "forbidden",
      `GitHub refused the request (${response.status}). The repository may be private or the access token may have expired.`
    );
  }
  if (response.status === 429) {
    throw new RepoError("rate_limited", "GitHub rate limited the download. The order can be retried in a few minutes.");
  }
  if (!response.ok) {
    throw new RepoError("http_error", `GitHub returned ${response.status} while downloading the repository.`);
  }

  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.length > config.maxCompressedBytes) {
    throw new RepoError(
      "too_large",
      `The repository archive is ${Math.round(buffer.length / 1024 / 1024)} MB compressed, over the automated report limit.`
    );
  }
  return buffer;
}


/** Resolve the default branch once, then download that exact revision. */
export async function resolveRepositoryRevision({ owner, repo, token, fetchImpl = fetch }) {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/HEAD`;
  const headers = { Accept: "application/vnd.github.sha", "User-Agent": "slopcheck-report/3" };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetchImpl(url, { headers, redirect: "error" });
  } catch {
    throw new RepoError("network", "Could not reach GitHub to resolve the repository revision.");
  }
  if (!response.ok) {
    const code = { 404: "not_found", 401: "forbidden", 403: "forbidden", 429: "rate_limited" }[response.status] || "http_error";
    throw new RepoError(code, `GitHub returned ${response.status} while resolving the repository revision.`);
  }
  const commitSha = (await response.text()).trim();
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    throw new RepoError("http_error", "GitHub did not return a valid commit SHA.");
  }
  return commitSha;
}

export async function fetchPinnedRepository(options, limits = {}) {
  const commitSha = await resolveRepositoryRevision(options);
  const compressed = await fetchRepository({ ...options, ref: commitSha }, limits);
  return { compressed, commitSha };
}
