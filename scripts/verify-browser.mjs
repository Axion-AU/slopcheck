#!/usr/bin/env node
/* End-to-end headless Chromium verification of rendered UI, navigation,
 * responsive viewports, interactive scanner states, and screenshots.
 *
 * Uses Node's built-in HTTP server, WebSocket, and Chrome DevTools Protocol
 * with zero external dependencies.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";

const PUBLIC_DIR = resolve("public");
const SHOT_DIR = resolve(".tmp/screenshots");

const CHROME_CANDIDATES = [
  "/Users/ethan/Library/Caches/ms-playwright/chromium-1200/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
};

const EXAMPLE_FILES = {
  "package.json": JSON.stringify({
    name: "checkout-app",
    dependencies: { react: "^19.0.0", "@supabase/supabase-js": "^2.45.0" },
  }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
  "README.md": "# Checkout App\nExample repository fixture.\n",
  "src/App.tsx": "export function App() { return null; }\n",
  "src/hooks/useAudio.ts":
    "export function initAudio() {\n  const Ctx = window.AudioContext || (window as any).webkitAudioContext;\n  return Ctx ? new (Ctx as any)() : null;\n}\n",
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [`src/screen${i}.tsx`, `export const Screen${i} = () => ${i};\n`])
  ),
};

const EXAMPLE_TREE = [
  ...Object.keys(EXAMPLE_FILES),
  "package-lock.json",
  ...Array.from({ length: 32 }, (_, i) => `assets/audio-${i}.wav`),
].map((path) => ({ path, type: "blob" }));

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  throw new Error(`No Chromium binary found at ${CHROME_CANDIDATES.join(", ")}`);
}

async function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, "http://127.0.0.1");
      if (reqUrl.pathname === "/api/url-assess" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          mode: "url-surface",
          assessmentLabel: "Published-App Surface Check (Observable Only)",
          requestedUrl: "https://axionventures.com.au/",
          finalUrl: "https://axionventures.com.au/",
          status: 200,
          bytesRead: 4096,
          durationMs: 120,
          verdict: { label: "Surface gaps found", tone: "medium", summary: "Fixture surface check." },
          checksSummary: {
            transport: { https: true, status: 200, redirectCount: 0 },
            headers: { presentCount: 4 },
            metadata: { inspected: true, lang: "en", hasTitle: true, hasDescription: true, hasViewport: true, h1Count: 1, imgsMissingAlt: 0 },
            discovery: { robots: { ok: true }, sitemap: { ok: true } },
            links: { checkedCount: 2, brokenCount: 0, items: [] },
          },
          findings: [
            {
              id: "missing-csp",
              severity: "medium",
              area: "security",
              areaLabel: "Transport and headers",
              title: "Missing Content-Security-Policy header",
              why: "Fixture reason.",
              issue: "Checked response headers.",
              action: "Add CSP header.",
              evidence: ["https://axionventures.com.au/"],
              agentPrompt: "Add CSP header.",
            },
          ],
          limitations: ["Published-App Surface Check (Observable Only): passive checks only."],
        }));
        return;
      }
      if (reqUrl.pathname === "/api/assessment-activity" || reqUrl.pathname === "/api/share-promotion") {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (reqUrl.pathname.endsWith("activity")) {
          res.end(JSON.stringify({ reportsGenerated: 3 }));
        } else if (req.method === "GET") {
          res.end(JSON.stringify({ enabled: true }));
        } else {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const data = JSON.parse(Buffer.concat(chunks).toString());
          res.end(JSON.stringify(data.action === "start"
            ? { token: "fixture", text: "Fixture verdict and discount disclosure", expiresAt: Date.now() + 3600000 }
            : { checkout: "https://checkout.stripe.com/c/pay/cs_test_fixture", expiresAt: Date.now() + 3600000 }));
        }
        return;
      }
      let rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
      let filePath = resolve(PUBLIC_DIR, rel);
      if (!filePath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      const st = await stat(filePath).catch(() => null);
      if (st && st.isDirectory()) {
        filePath = join(filePath, "index.html");
      } else if (!st) {
        res.writeHead(404).end("Not found");
        return;
      }
      const body = await readFile(filePath);
      const mime = MIME[extname(filePath).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
      res.end(body);
    } catch (err) {
      res.writeHead(500).end(String(err));
    }
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
}

async function launchChrome() {
  const bin = findChrome();
  const profile = await mkdtemp(join(tmpdir(), "slopcheck-chrome-"));
  const proc = spawn(
    bin,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsBrowserUrl = await new Promise((resolveUrl, rejectUrl) => {
    let stderr = "";
    const timer = setTimeout(() => rejectUrl(new Error(`Chrome startup timeout: ${stderr}`)), 15000);
    proc.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      const match = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolveUrl(match[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      rejectUrl(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const port = new URL(wsBrowserUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  if (!pageTarget) throw new Error("No page target found");

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener("open", r, { once: true });
    ws.addEventListener("error", j, { once: true });
  });

  const cdp = new CdpClient(ws);
  return {
    cdp,
    async close() {
      try {
        ws.close();
      } catch {}
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      await rm(profile, { recursive: true, force: true });
    },
  };
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await mkdir(SHOT_DIR, { recursive: true });
  const { server, baseUrl } = await startStaticServer();
  const browser = await launchChrome();
  const { cdp } = browser;

  const consoleErrors = [];
  const runtimeExceptions = [];
  const badLocalResponses = [];
  let rawFetchDelayMs = 0;

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    try {
      await cdp.send("Browser.grantPermissions", {
        permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
        origin: baseUrl,
      });
    } catch {
      /* Older CDP builds without origin grant rely on userGesture: true below. */
    }
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "https://api.github.com/*" },
        { urlPattern: "https://raw.githubusercontent.com/*" },
      ],
    });

    cdp.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") {
        const msg = p.args.map((a) => a.value ?? a.description ?? "").join(" ");
        if (!/Failed to load resource: the server responded with a status of 4(?:04|29)/.test(msg)) {
          consoleErrors.push(msg);
        }
      }
    });
    cdp.on("Runtime.exceptionThrown", (p) => {
      runtimeExceptions.push(p.exceptionDetails.text || "uncaught exception");
    });
    cdp.on("Network.responseReceived", (p) => {
      if (p.response.url.startsWith(baseUrl) && p.response.status >= 400) {
        badLocalResponses.push(`${p.response.status} ${p.response.url}`);
      }
    });

    cdp.on("Fetch.requestPaused", async (p) => {
      const url = p.request.url;
      const fulfill = async (status, bodyObj, isJson = true) => {
        const text = isJson ? JSON.stringify(bodyObj) : String(bodyObj);
        await cdp.send("Fetch.fulfillRequest", {
          requestId: p.requestId,
          responseCode: status,
          responseHeaders: [
            { name: "Content-Type", value: isJson ? "application/json" : "text/plain; charset=utf-8" },
            { name: "Access-Control-Allow-Origin", value: "*" },
            { name: "Access-Control-Expose-Headers", value: "x-ratelimit-remaining" },
            { name: "x-ratelimit-remaining", value: status === 429 ? "0" : "58" },
          ],
          body: Buffer.from(text, "utf8").toString("base64"),
        });
      };

      if (url.startsWith("https://api.github.com/repos/private/repo")) {
        await fulfill(404, { message: "Not Found" });
        return;
      }
      if (url.startsWith("https://api.github.com/repos/limited/repo")) {
        await fulfill(429, { message: "API rate limit exceeded" });
        return;
      }
      if (url === "https://api.github.com/repos/example/checkout-app") {
        await fulfill(200, { default_branch: "main" });
        return;
      }
      if (url === "https://api.github.com/repos/example/checkout-app/commits/HEAD") {
        await fulfill(200, { sha: "a".repeat(40) });
        return;
      }
      if (url.startsWith("https://api.github.com/repos/example/checkout-app/git/trees/")) {
        await fulfill(200, { truncated: false, sha: "b".repeat(40), tree: EXAMPLE_TREE });
        return;
      }
      if (url.startsWith(`https://raw.githubusercontent.com/example/checkout-app/${"a".repeat(40)}/`)) {
        if (rawFetchDelayMs > 0) await delay(rawFetchDelayMs);
        const rel = decodeURIComponent(
          url.replace(`https://raw.githubusercontent.com/example/checkout-app/${"a".repeat(40)}/`, "")
        );
        if (Object.hasOwn(EXAMPLE_FILES, rel)) {
          await fulfill(200, EXAMPLE_FILES[rel], false);
        } else {
          await fulfill(404, "Not Found", false);
        }
        return;
      }
      await cdp.send("Fetch.continueRequest", { requestId: p.requestId });
    });

    const evalJs = async (expression) => {
      const res = await cdp.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (res.exceptionDetails) {
        throw new Error(`JS error: ${JSON.stringify(res.exceptionDetails)}`);
      }
      return res.result ? res.result.value : undefined;
    };

    const setViewport = async (width, height, mobile = false) => {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 2,
        mobile,
      });
    };

    const navigate = async (route) => {
      await cdp.send("Page.navigate", { url: `${baseUrl}${route}` });
      await delay(300);
      await evalJs(`new Promise(r => document.readyState === 'complete' ? r() : window.addEventListener('load', r, {once: true}))`);
      await delay(120);
    };

    const saveShot = async (filename, beyondViewport = true) => {
      const res = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: beyondViewport,
      });
      await writeFile(join(SHOT_DIR, filename), Buffer.from(res.data, "base64"));
    };

    const waitFor = async (predicateExpr, timeoutMs = 6000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (await evalJs(predicateExpr)) return true;
        await delay(50);
      }
      throw new Error(`Timeout waiting for: ${predicateExpr}`);
    };

    // 1. Cross-page layout consistency & responsive overflow audit (Desktop 1440 + Mobile 390)
    const routesToCheck = [
      { route: "/", expectedNav: "/" },
      { route: "/report/", expectedNav: "/report/" },
      { route: "/sample-report/", expectedNav: "/report/" },
      { route: "/methodology/", expectedNav: "/methodology/" },
      { route: "/guides/production-readiness/", expectedNav: "/methodology/" },
      { route: "/guides/codebase-handover/", expectedNav: "/methodology/" },
      { route: "/ci/", expectedNav: "/ci/" },
      { route: "/terms/", expectedNav: "/report/" },
      { route: "/thanks/", expectedNav: "/report/" },
    ];

    let baselineNav = null;
    let baselineFooter = null;

    for (const [label, width, height, mobile] of [
      ["desktop", 1440, 900, false],
      ["mobile", 390, 844, true],
    ]) {
      await setViewport(width, height, mobile);
      for (const { route, expectedNav } of routesToCheck) {
        await navigate(route);
        const info = await evalJs(`(() => {
          const navLinks = [...document.querySelectorAll('header nav a')].map(a => a.getAttribute('href') + ':' + a.textContent.trim());
          const current = document.querySelector('header nav a[aria-current="page"]')?.getAttribute('href') || null;
          const footerLinks = [...document.querySelectorAll('footer a')].map(a => a.getAttribute('href'));
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            navLinks,
            current,
            footerLinks,
          };
        })()`);

        assert.ok(
          info.overflow <= 1,
          `Horizontal overflow on ${route} (${label}): scrollWidth=${info.scrollWidth} > innerWidth=${info.innerWidth}`
        );
        assert.equal(info.current, expectedNav, `aria-current mismatch on ${route} (${label})`);

        const navKey = info.navLinks.join("|");
        const footerKey = info.footerLinks.join("|");
        if (!baselineNav) {
          baselineNav = navKey;
          baselineFooter = footerKey;
        } else {
          assert.equal(navKey, baselineNav, `Header nav drifted on ${route}`);
          assert.equal(footerKey, baselineFooter, `Footer links drifted on ${route}`);
        }

        if (label === "desktop" && route === "/") await saveShot("home-desktop.png");
        if (label === "mobile" && route === "/") await saveShot("home-mobile.png");
        if (label === "desktop" && route === "/report/") await saveShot("report-desktop.png");
        if (label === "mobile" && route === "/report/") await saveShot("report-mobile.png");
        if (label === "desktop" && route === "/sample-report/") await saveShot("sample-report-desktop.png");
        if (label === "desktop" && route === "/methodology/") await saveShot("methodology-desktop.png");
        if (label === "desktop" && route === "/ci/") {
          await evalJs(`document.getElementById('copy-yaml-btn').click()`);
          await waitFor(`document.getElementById('copy-yaml-status').textContent.length > 0`, 3000);
          const yamlStatus = await evalJs(`document.getElementById('copy-yaml-status').textContent`);
          assert.match(yamlStatus, /copied/i);
          await saveShot("ci-desktop.png");
        }
      }
    }

    // 2. Interactive scanner journey at Desktop 1440x900
    await setViewport(1440, 900, false);
    await navigate("/");

    await waitFor(`(() => {
      const el = document.getElementById('assessment-activity-count');
      return el && el.textContent === String(1 + Number(el.dataset.researchAssessments) + 3);
    })()`);

    // 2a. Empty submit -> error state
    await evalJs(`document.getElementById('scan-btn').click()`);
    await waitFor(`!document.getElementById('error').hidden`);
    const emptyErr = await evalJs(`({
      text: document.getElementById('error').textContent,
      invalid: document.getElementById('repo-input').getAttribute('aria-invalid'),
    })`);
    assert.match(emptyErr.text, /Enter a public GitHub repository/);
    assert.equal(emptyErr.invalid, "true");
    await saveShot("scan-error-desktop.png", false);

    // 2b. 404 private repo -> error state
    await evalJs(`(() => {
      const i = document.getElementById('repo-input');
      i.value = 'private/repo';
      i.dispatchEvent(new Event('input'));
      document.getElementById('scan-btn').click();
    })()`);
    await waitFor(`!document.getElementById('error').hidden`);
    const notFoundText = await evalJs(`document.getElementById('error').textContent`);
    assert.match(notFoundText, /Repository not available/);

    // 2c. 429 rate limit -> error state
    await evalJs(`(() => {
      const i = document.getElementById('repo-input');
      i.value = 'limited/repo';
      i.dispatchEvent(new Event('input'));
      document.getElementById('scan-btn').click();
    })()`);
    await waitFor(`!document.getElementById('error').hidden`);
    const limitText = await evalJs(`document.getElementById('error').textContent`);
    assert.match(limitText, /rate limit/i);

    // 2d. Loading state -> Results on example/checkout-app
    rawFetchDelayMs = 260;
    await evalJs(`(() => {
      const i = document.getElementById('repo-input');
      i.value = 'example/checkout-app';
      i.dispatchEvent(new Event('input'));
      document.getElementById('scan-btn').click();
    })()`);
    await waitFor(`!document.getElementById('progress').hidden`);
    await saveShot("scan-loading-desktop.png", false);

    rawFetchDelayMs = 0;
    await waitFor(`!document.getElementById('result').hidden && document.getElementById('progress').hidden`, 8000);
    await delay(150);

    const scanOutput = await evalJs(`(() => {
      const links = [...document.querySelectorAll('#findings .evidence-list a')].map(a => a.href);
      const ctaHref = document.querySelector('#result-cta a.btn')?.href || '';
      const areaCards = document.querySelectorAll('#areas-grid .area-card').length;
      const sponsorVisible = !document.getElementById('sponsor-slot')?.hidden;
      const copyPromptCount = document.querySelectorAll('.finding-actions button[data-copy-prompt]').length;
      return {
        repoName: document.getElementById('repo-name').textContent,
        grade: document.getElementById('grade-value').textContent,
        areaCards,
        sponsorVisible,
        copyPromptCount,
        findingsCount: document.querySelectorAll('#findings article.finding').length,
        shareLink: document.getElementById('share-link').value,
        links,
        ctaHref,
        ctaTitle: document.getElementById('result-cta-title').textContent,
      };
    })()`);

    assert.equal(scanOutput.repoName, "example/checkout-app");
    assert.equal(scanOutput.areaCards, 4, "renders all 4 assessment areas");
    assert.equal(scanOutput.sponsorVisible, true, "renders zero-cookie sponsor slot");
    assert.ok(scanOutput.findingsCount >= 1, "renders unblurred actionable findings");
    assert.equal(scanOutput.copyPromptCount, scanOutput.findingsCount);
    assert.match(scanOutput.shareLink, /\?repo=example(?:\/|%2F)checkout-app/);
    assert.match(scanOutput.ctaHref, /buy\.stripe\.com|\/report\/#purchase/);
    assert.match(scanOutput.ctaTitle, /example\/checkout-app/);

    await waitFor(`!document.getElementById('share-promotion').hidden`);
    const destinations = await evalJs(`['x', 'linkedin', 'bluesky'].map(
      (name) => new URL(document.getElementById('score-' + name).href).hostname
    )`);
    assert.deepEqual(destinations, ["twitter.com", "www.linkedin.com", "bsky.app"]);
    await evalJs(`document.getElementById('prepare-share-promotion').click()`);
    await waitFor(`!document.getElementById('verify-share-form').hidden`);
    await evalJs(`document.getElementById('share-post-url').value = 'https://bsky.app/profile/example.test/post/abc';
      document.getElementById('verify-share-form').requestSubmit();`);
    await waitFor(`!document.getElementById('share-promotion-checkout').hidden`);
    assert.match(await evalJs(`document.getElementById('share-promotion-checkout').href`), /^https:\/\/checkout\.stripe\.com\//);

    // Copy summary button & prompt button interactions
    await evalJs(`document.getElementById('copy-summary-btn').click()`);
    await waitFor(`document.getElementById('copy-status').textContent.length > 0`, 3000);
    const copyStatus = await evalJs(`document.getElementById('copy-status').textContent`);
    assert.match(copyStatus, /copied/i);

    await saveShot("scan-results-desktop.png");

    // 2e. Mobile viewport view of scan results
    await setViewport(390, 844, true);
    await delay(120);
    const mobileOverflow = await evalJs(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(mobileOverflow <= 1, `Scan results mobile horizontal overflow: ${mobileOverflow}`);
    await saveShot("scan-results-mobile.png");

    await navigate("/?repo=example/checkout-app");
    await waitFor(`!document.getElementById('share-promotion-checkout').hidden`, 8000);
    assert.equal(await evalJs(`document.getElementById('verify-share-form').hidden`), true);

    // 2f. Local ZIP private scan & multi-repo bypass check in browser
    await setViewport(1440, 900, false);
    await navigate("/");
    const zipTestResult = await evalJs(`(async () => {
      function makeZip(entries) {
        const enc = new TextEncoder();
        const locs = [], cens = [];
        let off = 0;
        for (const it of entries) {
          const nb = enc.encode(it.name), db = enc.encode(it.data);
          const loc = new Uint8Array(30 + nb.length);
          const lv = new DataView(loc.buffer);
          lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true);
          lv.setUint32(18, db.length, true); lv.setUint32(22, db.length, true); lv.setUint16(26, nb.length, true);
          loc.set(nb, 30);
          const cen = new Uint8Array(46 + nb.length);
          const cv = new DataView(cen.buffer);
          cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
          cv.setUint32(20, db.length, true); cv.setUint32(24, db.length, true);
          cv.setUint16(28, nb.length, true); cv.setUint32(42, off, true);
          cen.set(nb, 46);
          locs.push(loc, db); cens.push(cen); off += loc.length + db.length;
        }
        const cdOff = off, cdSize = cens.reduce((s, x) => s + x.length, 0);
        const eocd = new Uint8Array(22); const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
        ev.setUint32(12, cdSize, true); ev.setUint32(16, cdOff, true);
        const out = new Uint8Array(off + cdSize + 22);
        let p = 0; for (const b of [...locs, ...cens, eocd]) { out.set(b, p); p += b.length; }
        return out;
      }
      function dropZip(name, bytes) {
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], name, { type: 'application/zip' }));
        const input = document.getElementById('zip-input');
        input.files = dt.files;
        input.dispatchEvent(new Event('change'));
      }
      document.querySelector('[data-source-mode="zip"]').click();
      // Multi-repo ZIP blocked by Free entitlement
      dropZip('multi.zip', makeZip([
        { name: 'repo-a/package.json', data: '{"name":"repo-a"}' },
        { name: 'repo-a/src/a.js', data: 'eval("1");' },
        { name: 'repo-b/package.json', data: '{"name":"repo-b"}' },
        { name: 'repo-b/src/b.js', data: 'console.log(1);' },
      ]));
      await new Promise(r => setTimeout(r, 400));
      const pickerVisible = !document.getElementById('multi-repo-picker').hidden;
      const pickerCount = document.querySelectorAll('#multi-repo-options button').length;
      // Pick repo-a free -> should show result with share-private-note visible!
      document.querySelector('#multi-repo-options button').click();
      await new Promise(r => setTimeout(r, 500));
      return {
        pickerVisible,
        pickerCount,
        resultVisible: !document.getElementById('result').hidden,
        privateNoteVisible: !document.getElementById('share-private-note').hidden,
        publicShareHidden: document.getElementById('share-public-row').hidden,
      };
    })()`);
    assert.equal(zipTestResult.pickerVisible, true, "multi-repo ZIP shows repository picker on Free");
    assert.equal(zipTestResult.pickerCount, 2);
    assert.equal(zipTestResult.resultVisible, true);
    assert.equal(zipTestResult.privateNoteVisible, true, "private ZIP disables public share URL");
    assert.equal(zipTestResult.publicShareHidden, true);

    // 2f-bis. Published App URL surface check tab
    await navigate("/");
    const urlTabResult = await evalJs(`(async () => {
      document.querySelector('[data-source-mode="url"]').click();
      const input = document.getElementById('url-input');
      input.value = 'https://axionventures.com.au';
      document.getElementById('scan-btn').click();
      await new Promise(r => setTimeout(r, 350));
      return {
        resultVisible: !document.getElementById('result').hidden,
        limitationsVisible: !document.getElementById('surface-limitations').hidden,
        modeAttr: document.getElementById('result').getAttribute('data-source-mode'),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`);
    assert.equal(urlTabResult.resultVisible, true);
    assert.equal(urlTabResult.limitationsVisible, true);
    assert.equal(urlTabResult.modeAttr, "url");
    assert.ok(urlTabResult.overflow <= 1);

    // 2g. Real navigation click transition to /report/ & test multi-repo pre-check
    await evalJs(`document.querySelector('header nav a[href="/report/"]').click()`);
    await delay(400);
    const reportPath = await evalJs(`window.location.pathname`);
    assert.equal(reportPath, "/report/");
    await evalJs(`(async () => {
      document.getElementById('precheck-urls').value = 'https://github.com/example/checkout-app';
      document.getElementById('precheck-btn').click();
      await new Promise(r => setTimeout(r, 450));
    })()`);
    await saveShot("report-precheck-desktop.png");

    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join("; ")}`);
    assert.deepEqual(runtimeExceptions, [], `Uncaught exceptions: ${runtimeExceptions.join("; ")}`);
    assert.deepEqual(badLocalResponses, [], `4xx/5xx local assets: ${badLocalResponses.join("; ")}`);

    console.log(
      JSON.stringify(
        {
          ok: true,
          routesChecked: routesToCheck.length * 2,
          areaCards: scanOutput.areaCards,
          scanFindings: scanOutput.findingsCount,
          zipTestResult,
          screenshotsDir: ".tmp/screenshots",
        },
        null,
        2
      )
    );
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
