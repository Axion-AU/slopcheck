import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  chunk,
  main,
  decodeXml,
  diffSitemaps,
  parseSitemap,
  readState,
  retryAfterMs,
  stateFromSitemap,
  submitIndexNow,
  unacceptedUrls,
  urlsForChangedFiles,
  verifyKey,
  writeState,
} from '../scripts/indexnow.mjs';

const HOST = 'slopcheck.axionventures.com.au';
const KEY = 'faf083410516cf3fc4c9d4c557a1c7cd';

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://slopcheck.axionventures.com.au/about</loc>
  </url>
  <url>
    <loc>https://slopcheck.axionventures.com.au/services</loc>
    <lastmod>2026-12-01</lastmod>
  </url>
  <url>
    <loc>https://slopcheck.axionventures.com.au/writing/a&amp;b</loc>
    <lastmod>2026-12-18</lastmod>
  </url>
</urlset>`;

test('parseSitemap reads loc and lastmod, decodes entities and keeps null lastmod', () => {
  const entries = parseSitemap(SITEMAP);
  assert.equal(entries.size, 3);
  assert.equal(entries.get('https://slopcheck.axionventures.com.au/about'), null);
  assert.equal(entries.get('https://slopcheck.axionventures.com.au/services'), '2026-12-01');
  assert.equal(entries.get('https://slopcheck.axionventures.com.au/writing/a&b'), '2026-12-18');
});

test('parseSitemap ignores blocks without a loc', () => {
  const entries = parseSitemap('<urlset><url><lastmod>2026-12-01</lastmod></url></urlset>');
  assert.equal(entries.size, 0);
});

test('decodeXml decodes each entity once, so an escaped entity stays escaped', () => {
  assert.equal(decodeXml('a&amp;b'), 'a&b');
  assert.equal(decodeXml('a&amp;lt;b'), 'a&lt;b');
  assert.equal(decodeXml('&lt;tag&gt; &quot;q&quot; &apos;s&apos;'), '<tag> "q" \'s\'');
  assert.equal(decodeXml('&unknown; &amp;'), '&unknown; &');
});

test('retryAfterMs reads delay-seconds and HTTP-date, and rejects junk', () => {
  assert.equal(retryAfterMs('120'), 120000);
  const now = Date.parse('2026-12-19T03:00:00Z');
  assert.equal(retryAfterMs('Sat, 19 Dec 2026 03:00:30 GMT', now), 30000);
  assert.equal(retryAfterMs('Sat, 19 Dec 2026 02:59:00 GMT', now), 0);
  assert.equal(retryAfterMs('not-a-date'), null);
  assert.equal(retryAfterMs(null), null);
});

test('unacceptedUrls keeps only URLs that no successful batch accepted', () => {
  const urls = [`https://${HOST}/about`, `https://${HOST}/services`, `https://${HOST}/contact`];
  const submissions = [
    { urls: [`https://${HOST}/about`], ok: true, status: 200 },
    { urls: [`https://${HOST}/services`, `https://${HOST}/contact`], ok: false, status: 500 },
  ];
  assert.deepEqual(unacceptedUrls(urls, submissions), [`https://${HOST}/contact`, `https://${HOST}/services`]);
  assert.deepEqual(unacceptedUrls(urls, []), [...urls].sort());
});

test('diffSitemaps separates added, changed by lastmod and removed URLs', () => {
  const previous = new Map([
    ['https://slopcheck.axionventures.com.au/about', null],
    ['https://slopcheck.axionventures.com.au/services', '2026-12-01'],
    ['https://slopcheck.axionventures.com.au/old', null],
  ]);
  const current = new Map([
    ['https://slopcheck.axionventures.com.au/about', null],
    ['https://slopcheck.axionventures.com.au/services', '2026-12-05'],
    ['https://slopcheck.axionventures.com.au/new', '2026-12-19'],
  ]);
  const diff = diffSitemaps(previous, current);
  assert.deepEqual(diff.added, ['https://slopcheck.axionventures.com.au/new']);
  assert.deepEqual(diff.changed, ['https://slopcheck.axionventures.com.au/services']);
  assert.deepEqual(diff.removed, ['https://slopcheck.axionventures.com.au/old']);
  assert.deepEqual(diff.urls, [
    'https://slopcheck.axionventures.com.au/new',
    'https://slopcheck.axionventures.com.au/old',
    'https://slopcheck.axionventures.com.au/services',
  ]);
});

test('diffSitemaps treats a missing lastmod as no change signal, not as changed', () => {
  const previous = new Map([['https://slopcheck.axionventures.com.au/about', null]]);
  const current = new Map([['https://slopcheck.axionventures.com.au/about', null]]);
  const diff = diffSitemaps(previous, current);
  assert.deepEqual(diff.urls, []);
});

test('chunk splits into request-sized batches and rejects a bad size', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 2), []);
  assert.throws(() => chunk([1], 0), RangeError);
});

test('submitIndexNow deduplicates, drops foreign hosts and posts the IndexNow payload', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  const results = await submitIndexNow(
    [
      `https://${HOST}/about`,
      `https://${HOST}/about`,
      `https://${HOST}/services`,
      'https://elsewhere.example/about',
      'http://slopcheck.axionventures.com.au/insecure',
    ],
    { host: HOST, key: KEY, fetchImpl },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.indexnow.org/indexnow');
  assert.deepEqual(calls[0].body, {
    host: HOST,
    key: KEY,
    keyLocation: `https://${HOST}/${KEY}.txt`,
    urlList: [`https://${HOST}/about`, `https://${HOST}/services`],
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, true);
});

test('submitIndexNow retries 429 honouring Retry-After, then succeeds', async () => {
  const waits = [];
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts === 1) {
      return { ok: false, status: 429, headers: { get: () => '2' } };
    }
    return { ok: true, status: 200 };
  };
  const results = await submitIndexNow([`https://${HOST}/about`], {
    host: HOST,
    key: KEY,
    fetchImpl,
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [2000]);
  assert.equal(results[0].ok, true);
});

test('submitIndexNow does not retry a non-retryable response', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    return { ok: false, status: 400, headers: { get: () => null } };
  };
  const results = await submitIndexNow([`https://${HOST}/about`], { host: HOST, key: KEY, fetchImpl });
  assert.equal(attempts, 1);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].status, 400);
});

test('submitIndexNow gives up after the retry budget on repeated 500', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    return { ok: false, status: 500, headers: { get: () => null } };
  };
  const results = await submitIndexNow([`https://${HOST}/about`], {
    host: HOST,
    key: KEY,
    fetchImpl,
    retries: 2,
    sleep: async () => {},
  });
  assert.equal(attempts, 3);
  assert.equal(results[0].ok, false);
});

test('submitIndexNow rejects an invalid key before any request', async () => {
  let called = false;
  await assert.rejects(
    submitIndexNow([`https://${HOST}/about`], {
      host: HOST,
      key: 'short',
      fetchImpl: async () => {
        called = true;
        return { ok: true, status: 200 };
      },
    }),
    /key must be/,
  );
  assert.equal(called, false);
});

test('verifyKey accepts only a 200 whose body is the key', async () => {
  const ok = await verifyKey({
    host: HOST,
    key: KEY,
    fetchImpl: async (url) => ({ ok: true, status: 200, text: async () => `${KEY}\n`, url }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.url, `https://${HOST}/${KEY}.txt`);
  const wrongBody = await verifyKey({
    host: HOST,
    key: KEY,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'not-the-key' }),
  });
  assert.equal(wrongBody.ok, false);
  const notFound = await verifyKey({
    host: HOST,
    key: KEY,
    fetchImpl: async () => ({ ok: false, status: 404, text: async () => '' }),
  });
  assert.equal(notFound.ok, false);
});

test('urlsForChangedFiles maps a public page change to its canonical URL only', () => {
  const known = [`https://${HOST}/`, `https://${HOST}/report/`, `https://${HOST}/guides/replit-app-code-assessment/`];
  assert.deepEqual(urlsForChangedFiles(['public/report/index.html'], known), [`https://${HOST}/report/`]);
  assert.deepEqual(urlsForChangedFiles(['public/index.html'], known), [`https://${HOST}/`]);
  assert.deepEqual(
    urlsForChangedFiles(['public/guides/replit-app-code-assessment/index.html'], known),
    [`https://${HOST}/guides/replit-app-code-assessment/`],
  );
});

test('urlsForChangedFiles treats src and shared public assets as every page', () => {
  const known = [`https://${HOST}/`, `https://${HOST}/report/`];
  assert.deepEqual(urlsForChangedFiles(['src/site/layout.js'], known), known);
  assert.deepEqual(urlsForChangedFiles(['src/engine/classify.js'], known), known);
  assert.deepEqual(urlsForChangedFiles(['public/app.js'], known), known);
  assert.deepEqual(urlsForChangedFiles(['wrangler.jsonc'], known), known);
});

test('urlsForChangedFiles ignores docs, tests, tooling and benchmarks', () => {
  const known = [`https://${HOST}/report/`];
  assert.deepEqual(
    urlsForChangedFiles(
      ['docs/product/notes.md', 'test/indexnow.test.js', 'scripts/indexnow.mjs', 'benchmarks/results.json', '.github/workflows/indexnow.yml', 'package.json'],
      known,
    ),
    [],
  );
});

test('urlsForChangedFiles resolves a deleted page from the previous canonical URL', () => {
  const known = [`https://${HOST}/retired-page/`, `https://${HOST}/about/`];
  assert.deepEqual(urlsForChangedFiles(['public/retired-page/index.html'], known), [`https://${HOST}/retired-page/`]);
});

test('state round-trips through a JSON file and a missing file reads as null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'indexnow-'));
  try {
    const path = join(dir, 'state.json');
    assert.equal(readState(path), null);
    const entries = new Map([[`https://${HOST}/about`, null], [`https://${HOST}/services`, '2026-12-01']]);
    const state = stateFromSitemap(entries, {
      host: HOST,
      capturedAt: '2026-12-19T00:00:00.000Z',
      pending: [`https://${HOST}/contact`, `https://${HOST}/contact`],
    });
    writeState(path, state);
    assert.deepEqual(readState(path), state);
    assert.deepEqual(readState(path).pending, [`https://${HOST}/contact`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main baselines from a sitemap file and writes no submission', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'indexnow-main-'));
  try {
    const sitemapPath = join(dir, 'sitemap.xml');
    const keyPath = join(dir, 'key.txt');
    const statePath = join(dir, 'state.json');
    writeFileSync(sitemapPath, SITEMAP);
    writeFileSync(keyPath, `${KEY}\n`);
    const result = await main(
      ['--host', HOST, '--key', KEY, '--state', statePath, '--sitemap-file', sitemapPath, '--key-file', keyPath],
      {},
    );
    assert.equal(result.baseline, true);
    assert.deepEqual(result.submissions, []);
    assert.equal(Object.keys(readState(statePath).entries).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main dry run retries pending URLs from a previous failed run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'indexnow-main-'));
  try {
    const sitemapPath = join(dir, 'sitemap.xml');
    const keyPath = join(dir, 'key.txt');
    const statePath = join(dir, 'state.json');
    writeFileSync(sitemapPath, SITEMAP);
    writeFileSync(keyPath, KEY);
    const entries = parseSitemap(SITEMAP);
    writeState(
      statePath,
      stateFromSitemap(entries, {
        host: HOST,
        capturedAt: '2026-12-18T00:00:00.000Z',
        pending: [`https://${HOST}/services`],
      }),
    );
    const result = await main(
      ['--host', HOST, '--key', KEY, '--state', statePath, '--sitemap-file', sitemapPath, '--key-file', keyPath, '--dry-run'],
      {},
    );
    assert.deepEqual(result.submitUrls, [`https://${HOST}/services`]);
    assert.equal(readState(statePath).pending.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main dry run reports a lastmod change against saved state and submits nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'indexnow-main-'));
  try {
    const sitemapPath = join(dir, 'sitemap.xml');
    const keyPath = join(dir, 'key.txt');
    const statePath = join(dir, 'state.json');
    writeFileSync(sitemapPath, SITEMAP);
    writeFileSync(keyPath, KEY);
    const previous = new Map([
      ['https://slopcheck.axionventures.com.au/about', null],
      ['https://slopcheck.axionventures.com.au/services', '2026-11-01'],
      ['https://slopcheck.axionventures.com.au/writing/a&b', '2026-12-18'],
    ]);
    writeState(statePath, stateFromSitemap(previous, { host: HOST, capturedAt: '2026-12-18T00:00:00.000Z' }));
    const result = await main(
      ['--host', HOST, '--key', KEY, '--state', statePath, '--sitemap-file', sitemapPath, '--key-file', keyPath, '--dry-run'],
      {},
    );
    assert.deepEqual(result.submitUrls, ['https://slopcheck.axionventures.com.au/services']);
    assert.deepEqual(result.submissions, []);
    assert.equal(readState(statePath).capturedAt, '2026-12-18T00:00:00.000Z');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
