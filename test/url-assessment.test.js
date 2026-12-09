import { test } from "node:test";
import assert from "node:assert/strict";

import { assessPublishedUrl, isPrivateOrReservedIp, UrlSecurityError, validatePublicHttpUrl } from "../src/engine/url-assessment.js";
import { createApp } from "../src/worker.js";
import { makeEnv } from "./helpers.js";

function memoryKv() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { map.set(key, value); },
  };
}

test("validatePublicHttpUrl rejects SSRF targets, IP literals, non-standard ports, and credentials", () => {
  const blocked = [
    "http://127.0.0.1/",
    "http://localhost/admin",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://service.internal/",
    "http://printer.local/",
    "https://example.com:8443/",
    "ftp://example.com/file.zip",
    "https://user:pass@example.com/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://redis/",
  ];

  for (const target of blocked) {
    assert.throws(
      () => validatePublicHttpUrl(target),
      (err) => err instanceof UrlSecurityError,
      `Expected SSRF rejection for ${target}`
    );
  }

  assert.equal(validatePublicHttpUrl("https://axionventures.com.au/").hostname, "axionventures.com.au");
  assert.equal(isPrivateOrReservedIp("10.0.0.5"), true);
  assert.equal(isPrivateOrReservedIp("192.168.1.1"), true);
  assert.equal(isPrivateOrReservedIp("172.16.0.1"), true);
  assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
});

test("assessPublishedUrl rejects redirects to private targets and redirect chains > 3", async () => {
  await assert.rejects(
    () =>
      assessPublishedUrl("https://public.example.com/", {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } }),
      }),
    (err) => err instanceof UrlSecurityError && err.code === "ip_literal_rejected"
  );

  await assert.rejects(
    () =>
      assessPublishedUrl("https://public.example.com/", {
        fetchImpl: async (url) => {
          const hop = Number(new URL(url).searchParams.get("h") || "0") + 1;
          return new Response(null, { status: 302, headers: { location: `https://public.example.com/?h=${hop}` } });
        },
      }),
    (err) => err instanceof UrlSecurityError && err.code === "too_many_redirects"
  );

  await assert.rejects(
    () =>
      assessPublishedUrl("https://rebind.example.com/", {
        resolveIpFn: async () => ["169.254.169.254"],
        fetchImpl: async () => new Response("nope", { status: 200 }),
      }),
    (err) => err instanceof UrlSecurityError && err.code === "private_ip_resolved"
  );
});

test("assessPublishedUrl inspects headers, HTML metadata, discovery files, and bounded same-origin links", async () => {
  const fixtureHtml = `<!DOCTYPE html>
<html>
<head></head>
<body>
  <img src="/hero.png">
  <p>Lorem ipsum dolor sit amet.</p>
  <a href="/about">About</a>
  <a href="/broken">Broken</a>
  <a href="https://external.example.org/out">External</a>
</body>
</html>`;

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || "GET" });
    const u = new URL(url);
    if (u.pathname === "/") {
      return new Response(fixtureHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (u.pathname === "/robots.txt") return new Response("Not found", { status: 404 });
    if (u.pathname === "/sitemap.xml") return new Response("Not found", { status: 404 });
    if (u.pathname === "/about") return new Response("", { status: 200 });
    if (u.pathname === "/broken") return new Response("", { status: 404 });
    return new Response("", { status: 200 });
  };

  const result = await assessPublishedUrl("https://app.example.com/", { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "url-surface");
  assert.match(result.assessmentLabel, /Published-App Surface Check/i);
  assert.ok(result.limitations.some((l) => /Does NOT inspect backend/i.test(l)));

  const ids = new Set(result.findings.map((f) => f.id));
  for (const expectedId of [
    "missing-hsts",
    "missing-csp",
    "missing-x-content-type-options",
    "missing-frame-protection",
    "missing-referrer-policy",
    "missing-html-lang",
    "missing-page-title",
    "missing-meta-description",
    "missing-viewport",
    "missing-h1",
    "missing-image-alt",
    "exposed-debug-or-placeholder",
    "discovery-files-unreachable",
    "broken-same-origin-links",
  ]) {
    assert.ok(ids.has(expectedId), `Expected surface finding ${expectedId}`);
  }

  assert.equal(result.checksSummary.links.checkedCount, 2);
  assert.equal(result.checksSummary.links.brokenCount, 1);
  assert.equal(calls.some((c) => c.url.includes("external.example.org")), false, "never fetches external links");
});

test("POST /api/url-assess enforces SSRF rules, rate limits, and returns surface assessment", async () => {
  const env = makeEnv({ LEADS: memoryKv() });
  const app = createApp({
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.pathname === "/") {
        return new Response("<!doctype html><html lang='en'><head><title>App</title><meta name='description' content='Desc'><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>App</h1></body></html>", {
          status: 200,
          headers: {
            "content-type": "text/html",
            "strict-transport-security": "max-age=31536000",
            "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
            "x-content-type-options": "nosniff",
            "referrer-policy": "strict-origin-when-cross-origin",
          },
        });
      }
      if (u.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      if (u.pathname === "/sitemap.xml") return new Response("<urlset></urlset>", { status: 200 });
      return new Response("", { status: 200 });
    },
    now: () => new Date("2026-12-09T09:00:00Z"),
  });

  const ssrfRes = await app(new Request("https://slopcheck.test/api/url-assess", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.1" },
    body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data/" }),
  }), env);
  assert.equal(ssrfRes.status, 400);

  const okRes = await app(new Request("https://slopcheck.test/api/url-assess", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.2" },
    body: JSON.stringify({ url: "https://clean.example.com/" }),
  }), env);
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.findings.length, 0);
  assert.equal(okBody.verdict.label, "Observable surface healthy");

  // Rate limit after 20 requests in the hour bucket
  for (let i = 0; i < 19; i++) {
    const r = await app(new Request("https://slopcheck.test/api/url-assess", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.2" },
      body: JSON.stringify({ url: "https://clean.example.com/" }),
    }), env);
    assert.equal(r.status, 200);
  }
  const limited = await app(new Request("https://slopcheck.test/api/url-assess", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.2" },
    body: JSON.stringify({ url: "https://clean.example.com/" }),
  }), env);
  assert.equal(limited.status, 429);
});
