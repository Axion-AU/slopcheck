/* Browser adapter for public GitHub API and raw file reads. */

const API_ROOT = 'https://api.github.com';
const RAW_ROOT = 'https://raw.githubusercontent.com';
const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 3 * 1024 * 1024;
const BATCH_SIZE = 6;

export class ScanError extends Error {
  constructor(title, detail) {
    super(title);
    this.title = title;
    this.detail = detail;
  }
}

function errorFromResponse(response, body) {
  const message = body && typeof body.message === 'string' ? body.message : '';
  const remaining = response.headers.get('x-ratelimit-remaining');
  const limited =
    response.status === 429 ||
    (response.status === 403 && (remaining === '0' || /rate limit/i.test(message)));

  if (limited) {
    return new ScanError(
      'GitHub rate limit reached',
      'Unauthenticated GitHub allows 60 API requests per hour per IP address. Wait for the hour to reset, or try again from another network.'
    );
  }
  if (response.status === 404) {
    return new ScanError(
      'Repository not available',
      'GitHub returned 404. The repository may be private, renamed or misspelled. Slopcheck can only read public repositories.'
    );
  }
  if (response.status === 409) {
    return new ScanError(
      'Repository is empty',
      'GitHub reports no commits on the default branch, so there is nothing to scan yet.'
    );
  }
  if (response.status === 451) {
    return new ScanError(
      'Repository not available',
      'GitHub will not serve this repository. It may be blocked for legal reasons.'
    );
  }
  const detail = message
    ? `GitHub returned ${response.status}: ${message}`
    : `GitHub returned an unexpected error (${response.status}). Try again shortly.`;
  return new ScanError('GitHub request failed', detail);
}

async function getJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    });
  } catch (error) {
    throw new ScanError(
      error && error.name === 'AbortError' ? 'GitHub did not respond' : 'Could not reach GitHub',
      error && error.name === 'AbortError'
        ? 'The request took longer than 20 seconds. Try again, or try a smaller repository.'
        : 'The request failed before a response arrived. Check your connection and try again.'
    );
  } finally {
    clearTimeout(timer);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw errorFromResponse(response, body);
  return body;
}

export async function getRepoMeta(owner, repo) {
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
}

export async function getRepoRevision(owner, repo) {
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/HEAD`);
}

export async function getTree(owner, repo, branch) {
  const ref = String(branch || 'HEAD')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${ref}?recursive=1`);
}

async function fetchRawFile(owner, repo, branch, path) {
  const safePath = String(path).split('/').map(encodeURIComponent).join('/');
  const safeBranch = String(branch || 'HEAD').split('/').map(encodeURIComponent).join('/');
  const url = `${RAW_ROOT}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${safeBranch}/${safePath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_FILE_BYTES) return null;
    return { path, bytes: buffer.byteLength, text: new TextDecoder('utf-8').decode(buffer) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function sampleFiles(owner, repo, branch, chosen) {
  const files = {};
  let bytesRead = 0;
  let exceededBudget = false;
  let truncated = false;

  for (let index = 0; index < chosen.length; index += BATCH_SIZE) {
    const batch = chosen.slice(index, index + BATCH_SIZE);
    const fetched = await Promise.all(batch.map((path) => fetchRawFile(owner, repo, branch, path)));
    for (const item of fetched) {
      if (!item) continue;
      if (bytesRead + item.bytes > MAX_TOTAL_BYTES) {
        exceededBudget = true;
        truncated = true;
        continue;
      }
      files[item.path] = item.text;
      bytesRead += item.bytes;
    }
    if (exceededBudget) break;
  }

  return { files, bytesRead, truncated };
}
