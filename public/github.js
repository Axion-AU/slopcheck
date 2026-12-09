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

function combineSignals(signalA, signalB) {
  if (!signalA) return signalB;
  if (!signalB) return signalA;
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signalA, signalB]);
  }
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  if (signalA.aborted || signalB.aborted) {
    ctrl.abort();
  } else {
    signalA.addEventListener('abort', abort, { once: true });
    signalB.addEventListener('abort', abort, { once: true });
  }
  return ctrl.signal;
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

async function getJson(url, options = {}) {
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(), 20000);
  const signal = combineSignals(timeoutCtrl.signal, options.signal);
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json' },
      signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw new ScanError('Scan cancelled', 'The assessment was cancelled before completing.');
    }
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

export async function getRepoMeta(owner, repo, options = {}) {
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, options);
}

export async function getRepoRevision(owner, repo, options = {}) {
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/HEAD`, options);
}

export async function getTree(owner, repo, branch, options = {}) {
  const ref = String(branch || 'HEAD')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return getJson(`${API_ROOT}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${ref}?recursive=1`, options);
}

async function fetchRawFile(owner, repo, branch, path, options = {}) {
  const safePath = String(path).split('/').map(encodeURIComponent).join('/');
  const safeBranch = String(branch || 'HEAD').split('/').map(encodeURIComponent).join('/');
  const url = `${RAW_ROOT}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${safeBranch}/${safePath}`;
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(), 20000);
  const signal = combineSignals(timeoutCtrl.signal, options.signal);
  try {
    const response = await fetch(url, { cache: 'no-store', signal });
    if (!response.ok) return { path, ok: false, reason: `http_${response.status}` };
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0) return { path, ok: false, reason: 'empty_file' };
    if (buffer.byteLength > MAX_FILE_BYTES) return { path, ok: false, reason: 'oversized_file' };
    const probe = new Uint8Array(buffer, 0, Math.min(4096, buffer.byteLength));
    for (const byte of probe) {
      if (byte === 0) return { path, ok: false, reason: 'binary_file' };
    }
    return { path, ok: true, bytes: buffer.byteLength, text: new TextDecoder('utf-8').decode(buffer) };
  } catch (error) {
    if (options.signal?.aborted) {
      return { path, ok: false, reason: 'cancelled' };
    }
    return { path, ok: false, reason: error?.name === 'AbortError' ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

export async function sampleFiles(owner, repo, branch, chosen, options = {}) {
  const files = {};
  const failedReads = [];
  const oversizedFiles = [];
  const binaryFiles = [];
  const emptyFiles = [];
  const budgetSkipped = [];
  let bytesRead = 0;
  let exceededBudget = false;
  let truncated = false;

  for (let index = 0; index < chosen.length; index += BATCH_SIZE) {
    if (options.signal?.aborted) {
      throw new ScanError('Scan cancelled', 'The assessment was cancelled before all files were downloaded.');
    }
    const batch = chosen.slice(index, index + BATCH_SIZE);
    const fetched = await Promise.all(batch.map((path) => fetchRawFile(owner, repo, branch, path, options)));
    for (const item of fetched) {
      if (!item) continue;
      if (!item.ok) {
        if (item.reason === 'cancelled') {
          throw new ScanError('Scan cancelled', 'The assessment was cancelled before all files were downloaded.');
        }
        if (item.reason === 'oversized_file') oversizedFiles.push(item.path);
        else if (item.reason === 'binary_file') binaryFiles.push(item.path);
        else if (item.reason === 'empty_file') emptyFiles.push(item.path);
        else failedReads.push({ path: item.path, reason: item.reason });
        continue;
      }
      if (bytesRead + item.bytes > MAX_TOTAL_BYTES) {
        exceededBudget = true;
        truncated = true;
        budgetSkipped.push(item.path);
        continue;
      }
      files[item.path] = item.text;
      bytesRead += item.bytes;
    }
    if (typeof options.onProgress === 'function') {
      options.onProgress(Math.min(chosen.length, index + BATCH_SIZE), chosen.length);
    }
    if (exceededBudget) {
      for (const restPath of chosen.slice(index + BATCH_SIZE)) {
        budgetSkipped.push(restPath);
      }
      break;
    }
  }

  return {
    files,
    bytesRead,
    truncated,
    failedReads,
    oversizedFiles,
    binaryFiles,
    emptyFiles,
    budgetSkipped,
  };
}
