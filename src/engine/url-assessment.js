/* Published-App Observable Surface Assessment (passive HTTP/HTML checks only).
 *
 * Strictly bounded and SSRF-hardened:
 *   - Allows only http:/https: public hostnames on standard ports (80/443).
 *   - Rejects IPv4/IPv6 literals, localhost, .local/.internal, single-label
 *     hosts, and private/link-local/metadata ranges.
 *   - Uses manual redirect handling (max 3 hops) with full SSRF re-validation
 *     on every redirect target.
 *   - Caps HTML download at 512 KB and total timeout at 8 seconds.
 *   - Performs passive checks only; never probes auth, DBs, or backend routes.
 */

const MAX_HTML_BYTES = 512 * 1024;
const MAX_AUX_BYTES = 64 * 1024;
const MAX_REDIRECTS = 3;
const TOTAL_TIMEOUT_MS = 8000;
const MAX_LINKS_TO_CHECK = 8;
const USER_AGENT = "SlopCheck-SurfaceCheck/1.0 (+https://slopcheck.axionventures.com.au)";

const BLOCKED_HOST_EXACT = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
  ".lan",
  ".corp",
  ".intranet",
  ".private",
];

export class UrlSecurityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "UrlSecurityError";
    this.code = code;
  }
}

export function isPrivateOrReservedIp(ip) {
  const s = String(ip || "").trim().toLowerCase();
  if (!s) return true;
  if (s.includes(":")) {
    if (s === "::" || s === "::1") return true;
    if (s.startsWith("fe80:") || s.startsWith("fc") || s.startsWith("fd") || s.startsWith("ff")) return true;
    const v4Mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) return isPrivateOrReservedIp(v4Mapped[1]);
    return false;
  }
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return true;
  const parts = m.slice(1).map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isIpLikeHostname(host) {
  if (!host) return true;
  if (host.startsWith("[") || host.includes(":")) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (/^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i.test(host)) return true;
  const labels = host.split(".");
  if (labels.every((lbl) => /^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i.test(lbl))) return true;
  return false;
}

export function validatePublicHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    throw new UrlSecurityError("invalid_url", "Enter a public http:// or https:// website URL.");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) {
    throw new UrlSecurityError("invalid_url", "Enter a valid public website URL without spaces.");
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UrlSecurityError("invalid_url", "Could not parse that URL. Include https:// and a valid domain name.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UrlSecurityError("unsupported_protocol", "Only http:// and https:// website URLs are supported.");
  }
  if (parsed.username || parsed.password) {
    throw new UrlSecurityError("credentials_rejected", "URLs containing embedded usernames or passwords are not permitted.");
  }
  if (parsed.port) {
    const validDefault =
      (parsed.protocol === "http:" && parsed.port === "80") ||
      (parsed.protocol === "https:" && parsed.port === "443");
    if (!validDefault) {
      throw new UrlSecurityError("non_standard_port", "Only standard web ports (80 and 443) are allowed.");
    }
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host || host.length > 253) {
    throw new UrlSecurityError("invalid_host", "The URL does not include a valid public hostname.");
  }
  if (isIpLikeHostname(host)) {
    throw new UrlSecurityError("ip_literal_rejected", "Direct IP addresses are blocked. Enter a public domain name.");
  }
  if (BLOCKED_HOST_EXACT.has(host) || BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new UrlSecurityError("private_host_rejected", "Local, internal, and metadata hostnames cannot be scanned.");
  }
  if (!host.includes(".")) {
    throw new UrlSecurityError("private_host_rejected", "Single-label internal hostnames are not permitted.");
  }
  const tld = host.split(".").pop() || "";
  if (!/^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/.test(tld)) {
    throw new UrlSecurityError("invalid_host", "Enter a URL with a valid public domain suffix.");
  }

  return parsed;
}

async function readBoundedText(response, maxBytes) {
  const declaredLen = Number.parseInt(response.headers?.get?.("content-length") || "", 10);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes && !response.body) {
    return { text: "", bytesRead: 0, truncated: true };
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    const buf = new Uint8Array(await response.arrayBuffer());
    const truncated = buf.byteLength > maxBytes;
    const sliced = truncated ? buf.subarray(0, maxBytes) : buf;
    return {
      text: new TextDecoder("utf-8", { fatal: false }).decode(sliced),
      bytesRead: sliced.byteLength,
      truncated,
    };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      const keep = Math.max(0, maxBytes - total);
      if (keep > 0) chunks.push(value.subarray(0, keep));
      total += keep;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const combined = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    combined.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(combined),
    bytesRead: total,
    truncated,
  };
}

async function fetchWithValidatedRedirects(initialUrl, {
  fetchImpl = fetch,
  method = "GET",
  maxRedirects = MAX_REDIRECTS,
  signal,
  accept = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
  resolveIpFn = null,
} = {}) {
  let currentUrl = validatePublicHttpUrl(initialUrl).toString();
  const hops = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = validatePublicHttpUrl(currentUrl);
    if (typeof resolveIpFn === "function") {
      const ips = await resolveIpFn(parsed.hostname);
      for (const ip of Array.isArray(ips) ? ips : [ips]) {
        if (isPrivateOrReservedIp(ip)) {
          throw new UrlSecurityError("private_ip_resolved", "The target domain resolves to a private or reserved IP address.");
        }
      }
    }

    const res = await fetchImpl(currentUrl, {
      method,
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: accept,
      },
    });
    hops.push({ url: currentUrl, status: res.status });

    if (res.status >= 300 && res.status < 400) {
      if (res.body && typeof res.body.cancel === "function") {
        await res.body.cancel().catch(() => {});
      }
      const location = res.headers?.get?.("location");
      if (!location) {
        return { response: res, finalUrl: currentUrl, hops, redirectError: "redirect_missing_location" };
      }
      if (hop === maxRedirects) {
        throw new UrlSecurityError("too_many_redirects", `Exceeded the maximum of ${maxRedirects} HTTP redirects.`);
      }
      let resolved;
      try {
        resolved = new URL(location, currentUrl).toString();
      } catch {
        throw new UrlSecurityError("unsafe_redirect_target", "Redirect target is not a valid URL.");
      }
      currentUrl = validatePublicHttpUrl(resolved).toString();
      continue;
    }

    return { response: res, finalUrl: currentUrl, hops, redirectError: null };
  }

  throw new UrlSecurityError("too_many_redirects", `Exceeded the maximum of ${maxRedirects} HTTP redirects.`);
}

function getAttr(tagText, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = tagText.match(re);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3] ?? "").trim();
}

function decodeHtmlWhitespace(str) {
  return String(str || "").replace(/\s+/g, " ").trim();
}

function inspectHtmlDocument(html, baseUrl) {
  const htmlTag = html.match(/<html\b([^>]*)>/i);
  const htmlLang = htmlTag ? getAttr(htmlTag[0], "lang") : null;

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const titleText = titleMatch ? decodeHtmlWhitespace(titleMatch[1].replace(/<[^>]+>/g, "")) : "";

  let metaDescription = "";
  let hasViewport = false;
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const name = (getAttr(tag, "name") || "").toLowerCase();
    if (name === "description") metaDescription = decodeHtmlWhitespace(getAttr(tag, "content") || "");
    if (name === "viewport" && (getAttr(tag, "content") || "").length > 0) hasViewport = true;
  }

  const h1Count = [...html.matchAll(/<h1\b[^>]*>/gi)].length;

  const imgTags = [...html.matchAll(/<img\b[^>]*>/gi)];
  const imgsMissingAlt = [];
  for (const m of imgTags) {
    const tag = m[0];
    if (!/\balt\s*=/i.test(tag)) {
      imgsMissingAlt.push(getAttr(tag, "src") || "(inline image)");
    }
  }

  const base = new URL(baseUrl);
  const sameOriginLinks = [];
  const seenLinks = new Set([base.href]);
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = getAttr(m[0], "href");
    if (!href || href.startsWith("#") || /^(?:mailto:|tel:|javascript:|data:)/i.test(href)) continue;
    try {
      const resolved = new URL(href, base);
      resolved.hash = "";
      if (resolved.origin === base.origin && (resolved.protocol === "http:" || resolved.protocol === "https:")) {
        if (!seenLinks.has(resolved.href)) {
          seenLinks.add(resolved.href);
          sameOriginLinks.push(resolved.href);
          if (sameOriginLinks.length >= MAX_LINKS_TO_CHECK) break;
        }
      }
    } catch {
      /* ignore malformed href */
    }
  }

  const debugSignals = [];
  if (/\b(?:__next_error__|vite-error-overlay)\b/i.test(html)) {
    debugSignals.push("Rendered framework error overlay markup detected in HTML.");
  }
  if (/Traceback \(most recent call last\):|(?:ReferenceError|TypeError|SyntaxError):\s+[^\n<]{4,100}\n\s+at\s+/i.test(html)) {
    debugSignals.push("Server or runtime stack trace text appears in the HTML response.");
  }
  const secretLeakRegexes = [
    /\bsk_live_[A-Za-z0-9]{16,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bghp_[A-Za-z0-9]{30,}\b/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  ];
  if (secretLeakRegexes.some((re) => re.test(html))) {
    debugSignals.push("A live-shaped credential or private key token appears in the served HTML.");
  }
  const visibleBody = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ");
  if (/\blorem ipsum\b/i.test(visibleBody)) {
    debugSignals.push("Placeholder Lorem ipsum text appears on the live page.");
  }

  return {
    htmlLang: htmlLang || null,
    title: titleText || null,
    metaDescription: metaDescription || null,
    hasViewport,
    h1Count,
    totalImages: imgTags.length,
    imgsMissingAlt,
    sameOriginLinks,
    debugSignals,
  };
}

function makeSurfaceFinding({ id, severity, area, title, why, whatChecked, action, evidence, prompt }) {
  return {
    id,
    severity,
    area,
    areaLabel: area === "security" ? "Transport and headers" : area === "links" ? "Navigation and discovery" : "Metadata and accessibility",
    title,
    why,
    issue: whatChecked,
    action,
    evidence,
    limitation: "Observed from public HTTP responses and static HTML only. Does not inspect backend code, authentication, or database rules.",
    agentPrompt: prompt,
  };
}

export async function assessPublishedUrl(rawUrl, { fetchImpl = fetch, resolveIpFn = null, timeoutMs = TOTAL_TIMEOUT_MS } = {}) {
  const initialParsed = validatePublicHttpUrl(rawUrl);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let rootResult;
    try {
      rootResult = await fetchWithValidatedRedirects(initialParsed.toString(), {
        fetchImpl,
        method: "GET",
        signal: controller.signal,
        resolveIpFn,
      });
    } catch (err) {
      if (err instanceof UrlSecurityError) throw err;
      throw new UrlSecurityError(
        err?.name === "AbortError" ? "timeout" : "fetch_failed",
        err?.name === "AbortError"
          ? "The website did not respond within 8 seconds."
          : `Could not fetch ${initialParsed.hostname}: ${err?.message || "network error"}`
      );
    }

    const { response, finalUrl, hops } = rootResult;
    const finalParsed = new URL(finalUrl);
    const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();
    const isHtml = contentType.includes("text/html") || contentType.includes("application/xhtml+xml") || contentType === "";

    const bodyRead = isHtml
      ? await readBoundedText(response, MAX_HTML_BYTES)
      : { text: "", bytesRead: 0, truncated: false };
    if (!isHtml && response.body && typeof response.body.cancel === "function") {
      await response.body.cancel().catch(() => {});
    }

    const findings = [];
    const headerGet = (name) => response.headers?.get?.(name) || "";
    const csp = headerGet("content-security-policy");
    const hsts = headerGet("strict-transport-security");
    const xcto = headerGet("x-content-type-options");
    const xfo = headerGet("x-frame-options");
    const referrerPolicy = headerGet("referrer-policy");

    if (finalParsed.protocol !== "https:") {
      findings.push(makeSurfaceFinding({
        id: "http-without-https",
        severity: "high",
        area: "security",
        title: "Published site served without HTTPS redirect",
        why: "Traffic sent over plain HTTP can be read or modified in transit, and browsers mark login and checkout forms as insecure.",
        whatChecked: `Requested ${initialParsed.toString()} and followed ${hops.length - 1} redirect(s) to ${finalUrl}.`,
        action: "Enable HTTPS and configure a permanent 301/308 redirect from http:// to https:// at your hosting edge.",
        evidence: [finalUrl],
        prompt: `Configure ${finalParsed.hostname} hosting so all http:// requests redirect permanently to https://.`,
      }));
    }

    if (response.status >= 400) {
      findings.push(makeSurfaceFinding({
        id: "http-error-status",
        severity: response.status >= 500 || response.status === 404 ? "high" : "medium",
        area: "security",
        title: `Homepage returned HTTP ${response.status}`,
        why: "Visitors and search crawlers receive an error status instead of a live application response.",
        whatChecked: `Inspected HTTP response status for ${finalUrl}.`,
        action: "Check hosting routing rules and server logs so the entry route returns HTTP 200.",
        evidence: [`${finalUrl} (HTTP ${response.status})`],
        prompt: `Investigate why ${finalUrl} returns HTTP ${response.status} and restore a healthy 200 response.`,
      }));
    }

    if (finalParsed.protocol === "https:" && !hsts) {
      findings.push(makeSurfaceFinding({
        id: "missing-hsts",
        severity: "medium",
        area: "security",
        title: "Missing Strict-Transport-Security (HSTS) header",
        why: "Without HSTS, first-visit browsers or downgraded links may attempt plain HTTP connections before redirecting.",
        whatChecked: `Checked response headers on ${finalUrl} for Strict-Transport-Security.`,
        action: "Add Strict-Transport-Security: max-age=31536000; includeSubDomains to production HTTPS responses.",
        evidence: [finalUrl],
        prompt: "Add a Strict-Transport-Security header (for example max-age=31536000; includeSubDomains) to production responses.",
      }));
    }

    if (!csp) {
      findings.push(makeSurfaceFinding({
        id: "missing-csp",
        severity: "medium",
        area: "security",
        title: "Missing Content-Security-Policy header",
        why: "Without a Content Security Policy, injected third-party scripts or inline XSS payloads face no browser-enforced execution boundary.",
        whatChecked: `Checked response headers on ${finalUrl} for Content-Security-Policy.`,
        action: "Define a Content-Security-Policy header allowing only your app origin and required API or analytics hosts.",
        evidence: [finalUrl],
        prompt: "Add a Content-Security-Policy header in hosting headers or middleware restricting script-src and connect-src to known origins.",
      }));
    }

    if (xcto.toLowerCase() !== "nosniff") {
      findings.push(makeSurfaceFinding({
        id: "missing-x-content-type-options",
        severity: "low",
        area: "security",
        title: "Missing X-Content-Type-Options: nosniff header",
        why: "Allows older browsers to MIME-sniff uploaded or served files as executable scripts or HTML.",
        whatChecked: `Checked X-Content-Type-Options header on ${finalUrl}.`,
        action: "Set X-Content-Type-Options: nosniff on all HTTP responses.",
        evidence: [finalUrl],
        prompt: "Add X-Content-Type-Options: nosniff to your response headers configuration.",
      }));
    }

    const hasFrameAncestors = /frame-ancestors\s+/i.test(csp);
    if (!xfo && !hasFrameAncestors) {
      findings.push(makeSurfaceFinding({
        id: "missing-frame-protection",
        severity: "low",
        area: "security",
        title: "Missing clickjacking frame protection",
        why: "Other sites can embed your published pages in hidden iframes unless restricted via frame-ancestors or X-Frame-Options.",
        whatChecked: `Checked X-Frame-Options and CSP frame-ancestors on ${finalUrl}.`,
        action: "Add frame-ancestors 'none' (or 'self') to Content-Security-Policy, or set X-Frame-Options: DENY.",
        evidence: [finalUrl],
        prompt: "Add frame-ancestors 'none' to Content-Security-Policy or X-Frame-Options: DENY to prevent clickjacking.",
      }));
    }

    if (!referrerPolicy) {
      findings.push(makeSurfaceFinding({
        id: "missing-referrer-policy",
        severity: "low",
        area: "security",
        title: "Missing Referrer-Policy header",
        why: "Without an explicit Referrer-Policy, full path or query string details may leak to external links clicked from your app.",
        whatChecked: `Checked Referrer-Policy header on ${finalUrl}.`,
        action: "Set Referrer-Policy: strict-origin-when-cross-origin on responses.",
        evidence: [finalUrl],
        prompt: "Add Referrer-Policy: strict-origin-when-cross-origin to your site response headers.",
      }));
    }

    let htmlAudit = null;
    if (isHtml && bodyRead.text) {
      htmlAudit = inspectHtmlDocument(bodyRead.text, finalUrl);

      if (!htmlAudit.htmlLang) {
        findings.push(makeSurfaceFinding({
          id: "missing-html-lang",
          severity: "low",
          area: "accessibility",
          title: "Document <html> element is missing a lang attribute",
          why: "Screen readers and search engines need <html lang=\"...\"> to pronounce text and index language accurately.",
          whatChecked: "Inspected the opening <html> tag in the downloaded HTML.",
          action: "Add a valid language tag such as <html lang=\"en\"> on your root document template.",
          evidence: [finalUrl],
          prompt: "Set an explicit lang attribute (for example lang=\"en\") on the root <html> element.",
        }));
      }
      if (!htmlAudit.title) {
        findings.push(makeSurfaceFinding({
          id: "missing-page-title",
          severity: "medium",
          area: "accessibility",
          title: "Page is missing a non-empty <title>",
          why: "Browser tabs, bookmarks, screen readers, and search results rely on a clear page title.",
          whatChecked: "Inspected <head> for a non-empty <title> element.",
          action: "Add a descriptive <title> unique to each route.",
          evidence: [finalUrl],
          prompt: "Add a descriptive non-empty <title> element to the document head.",
        }));
      }
      if (!htmlAudit.metaDescription) {
        findings.push(makeSurfaceFinding({
          id: "missing-meta-description",
          severity: "low",
          area: "accessibility",
          title: "Page is missing a meta description",
          why: "Search engines and link previews fall back to arbitrary page snippets when no meta description is provided.",
          whatChecked: "Inspected <meta name=\"description\"> in the HTML head.",
          action: "Add a concise <meta name=\"description\" content=\"...\"> describing what the app does.",
          evidence: [finalUrl],
          prompt: "Add a unique <meta name=\"description\"> tag summarising the page purpose.",
        }));
      }
      if (!htmlAudit.hasViewport) {
        findings.push(makeSurfaceFinding({
          id: "missing-viewport",
          severity: "medium",
          area: "accessibility",
          title: "Page is missing a responsive viewport meta tag",
          why: "Mobile browsers render desktop-width layouts zoomed out when <meta name=\"viewport\"> is absent.",
          whatChecked: "Inspected <meta name=\"viewport\"> in the HTML head.",
          action: "Include <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> in the layout.",
          evidence: [finalUrl],
          prompt: "Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> inside <head>.",
        }));
      }
      if (htmlAudit.h1Count === 0) {
        findings.push(makeSurfaceFinding({
          id: "missing-h1",
          severity: "low",
          area: "accessibility",
          title: "No primary <h1> heading found in initial HTML",
          why: "Assistive technologies and crawlers use <h1> to identify the main topic of the page (note: client-rendered SPAs may mount headings after JS loads).",
          whatChecked: "Counted <h1> elements in the initial HTTP HTML response.",
          action: "Ensure each page renders one clear <h1> heading in the initial document or main shell.",
          evidence: [finalUrl],
          prompt: "Ensure the main page landmark renders one clear <h1> heading.",
        }));
      }
      if (htmlAudit.imgsMissingAlt.length > 0) {
        findings.push(makeSurfaceFinding({
          id: "missing-image-alt",
          severity: "medium",
          area: "accessibility",
          title: `${htmlAudit.imgsMissingAlt.length} image${htmlAudit.imgsMissingAlt.length === 1 ? " is" : "s are"} missing an alt attribute`,
          why: "Images without alt attributes read raw filenames to screen reader users and fail basic WCAG accessibility checks.",
          whatChecked: `Inspected ${htmlAudit.totalImages} <img> tag(s) in the HTML document.`,
          action: "Add descriptive alt text to informative images, or alt=\"\" on purely decorative graphics.",
          evidence: htmlAudit.imgsMissingAlt.slice(0, 5),
          prompt: `Add explicit alt attributes to the flagged <img> tags (${htmlAudit.imgsMissingAlt.slice(0, 5).join(", ")}).`,
        }));
      }
      if (htmlAudit.debugSignals.length > 0) {
        const hasSecretOrTrace = htmlAudit.debugSignals.some((s) => /credential|stack trace|error overlay/i.test(s));
        findings.push(makeSurfaceFinding({
          id: "exposed-debug-or-placeholder",
          severity: hasSecretOrTrace ? "high" : "low",
          area: "security",
          title: "Exposed debug, error, or placeholder signals in public HTML",
          why: htmlAudit.debugSignals.join(" "),
          whatChecked: "Passively scanned the served HTML response for error overlays, stack traces, placeholder copy, and key-shaped tokens.",
          action: "Remove error overlays, stack traces, placeholder copy, or exposed client tokens before sharing with users.",
          evidence: [finalUrl],
          prompt: `Inspect the served HTML at ${finalUrl} for: ${htmlAudit.debugSignals.join(" ")} and remove exposed debug or placeholder content.`,
        }));
      }
    }

    // Discovery files (robots.txt and sitemap.xml)
    const origin = finalParsed.origin;
    const discovery = { robots: { status: null, ok: false }, sitemap: { status: null, ok: false } };
    for (const [key, relPath] of [["robots", "/robots.txt"], ["sitemap", "/sitemap.xml"]]) {
      try {
        const res = await fetchWithValidatedRedirects(`${origin}${relPath}`, {
          fetchImpl,
          method: "GET",
          maxRedirects: 2,
          signal: controller.signal,
          accept: "text/plain,application/xml,text/xml,*/*;q=0.5",
          resolveIpFn,
        });
        const txt = await readBoundedText(res.response, MAX_AUX_BYTES);
        discovery[key] = {
          status: res.response.status,
          ok: res.response.status >= 200 && res.response.status < 300 && txt.text.trim().length > 0,
        };
      } catch {
        discovery[key] = { status: null, ok: false };
      }
    }
    if (!discovery.robots.ok || !discovery.sitemap.ok) {
      const missingParts = [];
      if (!discovery.robots.ok) missingParts.push("robots.txt");
      if (!discovery.sitemap.ok) missingParts.push("sitemap.xml");
      findings.push(makeSurfaceFinding({
        id: "discovery-files-unreachable",
        severity: "low",
        area: "links",
        title: `Discovery file${missingParts.length > 1 ? "s" : ""} unreachable (${missingParts.join(" and ")})`,
        why: "Search engines and AI retrieval crawlers use robots.txt and sitemap.xml to discover canonical pages reliably.",
        whatChecked: `Checked ${origin}/robots.txt (HTTP ${discovery.robots.status ?? "error"}) and ${origin}/sitemap.xml (HTTP ${discovery.sitemap.status ?? "error"}).`,
        action: "Publish valid robots.txt and sitemap.xml files at your domain root listing indexable public routes.",
        evidence: missingParts.map((p) => `${origin}/${p}`),
        prompt: `Add valid ${missingParts.join(" and ")} files at the root of ${origin}.`,
      }));
    }

    // Bounded same-origin link check (<= 8 links)
    const checkedLinks = [];
    const candidateLinks = htmlAudit?.sameOriginLinks || [];
    for (const linkUrl of candidateLinks.slice(0, MAX_LINKS_TO_CHECK)) {
      try {
        let linkRes = await fetchWithValidatedRedirects(linkUrl, {
          fetchImpl,
          method: "HEAD",
          maxRedirects: 2,
          signal: controller.signal,
          resolveIpFn,
        });
        if (linkRes.response.status === 405 || linkRes.response.status === 501) {
          linkRes = await fetchWithValidatedRedirects(linkUrl, {
            fetchImpl,
            method: "GET",
            maxRedirects: 2,
            signal: controller.signal,
            resolveIpFn,
          });
          if (linkRes.response.body && typeof linkRes.response.body.cancel === "function") {
            await linkRes.response.body.cancel().catch(() => {});
          }
        }
        checkedLinks.push({
          url: linkUrl,
          status: linkRes.response.status,
          ok: linkRes.response.status >= 200 && linkRes.response.status < 400,
        });
      } catch {
        checkedLinks.push({ url: linkUrl, status: null, ok: false });
      }
    }

    const brokenLinks = checkedLinks.filter((l) => !l.ok);
    if (brokenLinks.length > 0) {
      findings.push(makeSurfaceFinding({
        id: "broken-same-origin-links",
        severity: "medium",
        area: "links",
        title: `${brokenLinks.length} broken same-origin link${brokenLinks.length === 1 ? "" : "s"} found in sampled navigation`,
        why: "Links from your landing page that return HTTP errors strand visitors and break product journeys.",
        whatChecked: `Checked ${checkedLinks.length} same-origin link(s) discovered on ${finalUrl}.`,
        action: "Fix or remove the broken routes so every linked page resolves with HTTP 200.",
        evidence: brokenLinks.map((l) => `${l.url}${l.status ? ` (HTTP ${l.status})` : " (unreachable)"}`),
        prompt: `Repair these broken routes linked from ${finalUrl}: ${brokenLinks.map((l) => l.url).join(", ")}.`,
      }));
    }

    const highCount = findings.filter((f) => f.severity === "high").length;
    const mediumCount = findings.filter((f) => f.severity === "medium").length;
    const lowCount = findings.filter((f) => f.severity === "low").length;

    let verdictLabel = "Observable surface healthy";
    let verdictTone = "ok";
    if (highCount > 0) {
      verdictLabel = "Surface action needed";
      verdictTone = "high";
    } else if (mediumCount > 0) {
      verdictLabel = "Surface gaps found";
      verdictTone = "medium";
    } else if (lowCount > 0) {
      verdictLabel = "Minor surface improvements";
      verdictTone = "low";
    }

    const headersPresentCount = [
      finalParsed.protocol === "https:" ? hsts : "na",
      csp,
      xcto.toLowerCase() === "nosniff" ? "nosniff" : "",
      xfo || hasFrameAncestors ? "frame" : "",
      referrerPolicy,
    ].filter(Boolean).length;

    return {
      ok: true,
      mode: "url-surface",
      assessmentLabel: "Published-App Surface Check (Observable Only)",
      requestedUrl: initialParsed.toString(),
      finalUrl,
      status: response.status,
      contentType,
      hops,
      bytesRead: bodyRead.bytesRead,
      truncatedHtml: bodyRead.truncated,
      durationMs: Date.now() - startedAt,
      verdict: {
        label: verdictLabel,
        tone: verdictTone,
        summary:
          findings.length === 0
            ? "Observable transport, headers, HTML metadata, discovery files, and sampled links passed passive checks. Source inspection is still needed to verify backend code and authentication."
            : `Found ${findings.length} observable issue${findings.length === 1 ? "" : "s"} (${highCount} high, ${mediumCount} medium, ${lowCount} low) on the published surface.`,
      },
      checksSummary: {
        transport: {
          https: finalParsed.protocol === "https:",
          status: response.status,
          redirectCount: Math.max(0, hops.length - 1),
        },
        headers: {
          presentCount: headersPresentCount,
          hsts: Boolean(hsts),
          csp: Boolean(csp),
          xContentTypeOptions: xcto.toLowerCase() === "nosniff",
          frameProtection: Boolean(xfo || hasFrameAncestors),
          referrerPolicy: Boolean(referrerPolicy),
        },
        metadata: htmlAudit
          ? {
              inspected: true,
              lang: htmlAudit.htmlLang,
              hasTitle: Boolean(htmlAudit.title),
              hasDescription: Boolean(htmlAudit.metaDescription),
              hasViewport: htmlAudit.hasViewport,
              h1Count: htmlAudit.h1Count,
              imgsMissingAlt: htmlAudit.imgsMissingAlt.length,
            }
          : { inspected: false },
        discovery,
        links: {
          checkedCount: checkedLinks.length,
          brokenCount: brokenLinks.length,
          items: checkedLinks,
        },
      },
      findings,
      limitations: [
        "Published-App Surface Check (Observable Only): inspects only public HTTP responses, response headers, initial HTML (up to 512 KB), robots.txt/sitemap.xml, and up to 8 same-origin links.",
        "Does NOT inspect backend source code, authentication flows, database permissions, API authorisation, or hidden client-side bundle logic.",
        "Does NOT execute JavaScript in a headless browser or run penetration testing.",
        "To verify code quality, secrets, dependencies, and internal architecture, upload a Local ZIP archive or scan a Public GitHub repository.",
      ],
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches a public page and its same-origin stylesheets for the free design
 * and copy preview. Uses the same SSRF and redirect validation as the surface
 * check. Returns the source text; the browser runs the design and copy
 * scanners locally, so the Worker stays network-bound and cheap.
 */
export async function fetchPublishedSiteSource(rawUrl, {
  fetchImpl = fetch,
  resolveIpFn = null,
  timeoutMs = 15000,
  maxCssFiles = 5,
} = {}) {
  const initialParsed = validatePublicHttpUrl(rawUrl);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let rootResult;
    try {
      rootResult = await fetchWithValidatedRedirects(initialParsed.toString(), {
        fetchImpl,
        method: "GET",
        signal: controller.signal,
        resolveIpFn,
      });
    } catch (err) {
      if (err instanceof UrlSecurityError) throw err;
      throw new UrlSecurityError(
        err?.name === "AbortError" ? "timeout" : "fetch_failed",
        err?.name === "AbortError"
          ? "The website did not respond in time."
          : `Could not fetch ${initialParsed.hostname}: ${err?.message || "network error"}`,
      );
    }

    const { response, finalUrl, hops } = rootResult;
    const finalParsed = new URL(finalUrl);
    const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();
    const isHtml = contentType.includes("text/html") || contentType.includes("application/xhtml+xml") || contentType === "";
    if (!isHtml) {
      if (response.body && typeof response.body.cancel === "function") {
        await response.body.cancel().catch(() => {});
      }
      throw new UrlSecurityError("not_html", "That URL did not return an HTML page.");
    }

    const bodyRead = await readBoundedText(response, MAX_HTML_BYTES);
    const html = bodyRead.text;
    const hrefs = [];
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
      const tag = m[0];
      if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) continue;
      const href = getAttr(tag, "href");
      if (!href) continue;
      try {
        const u = new URL(href, finalParsed);
        if (u.origin !== finalParsed.origin) continue;
        if (!hrefs.includes(u.toString())) hrefs.push(u.toString());
      } catch {
        /* ignore malformed href */
      }
      if (hrefs.length >= maxCssFiles) break;
    }

    const css = [];
    await Promise.allSettled(
      hrefs.map(async (href) => {
        try {
          const result = await fetchWithValidatedRedirects(href, {
            fetchImpl,
            method: "GET",
            signal: controller.signal,
            resolveIpFn,
            accept: "text/css,*/*;q=0.1",
          });
          const ct = (result.response.headers?.get?.("content-type") || "").toLowerCase();
          if (ct && !ct.includes("text/css") && !ct.includes("text/plain")) {
            if (result.response.body && typeof result.response.body.cancel === "function") {
              await result.response.body.cancel().catch(() => {});
            }
            return;
          }
          const read = await readBoundedText(result.response, 256 * 1024);
          if (read.text.trim()) css.push({ url: result.finalUrl, text: read.text });
        } catch {
          /* a missing stylesheet is not fatal for the preview */
        }
      }),
    );

    for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      if (m[1].trim()) css.push({ url: `${finalUrl}#inline-style`, text: m[1] });
    }

    return {
      ok: true,
      requestedUrl: initialParsed.toString(),
      finalUrl,
      status: response.status,
      hops,
      html,
      css,
      htmlBytes: bodyRead.bytesRead,
      htmlTruncated: bodyRead.truncated,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (err instanceof UrlSecurityError) throw err;
    throw new UrlSecurityError(
      err?.name === "AbortError" ? "timeout" : "fetch_failed",
      err?.name === "AbortError" ? "The website did not respond in time." : "Could not fetch the published page.",
    );
  } finally {
    clearTimeout(timer);
  }
}
