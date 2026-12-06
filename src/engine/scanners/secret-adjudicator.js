/* Deterministic usage-aware secret adjudicator (pure-JS, Node + Browser safe).
 *
 * Prevents heuristic secret rules (such as Gitleaks generic-api-key) from
 * raising credential rotation alarms on browser sessionStorage/localStorage
 * keys, UI preference identifiers, and analytics constants.
 */

const HIGH_CONF_RULE_RE = /(?:stripe|aws|github|gitlab|private[-_ ]key|slack|anthropic|openai|twilio|sendgrid|google[-_ ]api)/i;
const HIGH_CONF_LITERAL_RE = /(?:sk_(?:live|test)_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]+-----)/;

const BENIGN_CALL_RE = /\b(?:localStorage|sessionStorage|cookies?|cookieStore|indexedDB|searchParams|URLSearchParams)\.(?:getItem|setItem|removeItem|get|set|has|delete)|(?:^|\.)(?:getItem|setItem|removeItem|getAttribute|setAttribute|removeAttribute|track[A-Z]\w*|dispatchEvent|querySelector)\b/;
const CREDENTIAL_SINK_RE = /\b(?:authorization|bearer|x-api-key|x-auth-token|hmac|createHmac|createCipher|createSign|subtle\.sign|jwt\.|jsonwebtoken|authClient|apiKey|secretKey|privateKey|webhookSecret|signingSecret|password|tokenHeader)\b/i;
const STORAGE_CONST_NAME_RE = /(?:STORAGE|CACHE|COOKIE|DISMISSED|SEEN|ATTEMPTED|ONBOARDING|PREF|BANNER|TOOLTIP|TOUR|WALKTHROUGH|FLAG)_KEY$/i;
const JS_TS_RE = /\.(?:[cm]?[jt]sx?|astro)$/i;

function findDeclarationOnLine(fileText, targetLine) {
  const lines = fileText.split(/\r?\n/);
  const slice = lines.slice(Math.max(0, targetLine - 1), Math.min(lines.length, targetLine + 2)).join(" ");
  const m = slice.match(/\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*[^=]+)?\s*=\s*(['"`])([^'"`\n]+)\2/);
  if (!m) return null;
  return { identName: m[1], literalValue: m[3] };
}

function classifyIdentifierUsages(fileText, identName) {
  const lines = fileText.split(/\r?\n/);
  const identRe = new RegExp(`\\b${identName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  let usages = 0;
  let benignUsages = 0;
  let credentialSinks = 0;
  const evidenceNotes = new Set();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!identRe.test(line)) continue;
    if (new RegExp(`\\b(?:const|let|var)\\s+${identName}\\b`).test(line)) continue;
    usages++;
    const windowText = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 2)).join(" ");
    if (BENIGN_CALL_RE.test(windowText)) {
      benignUsages++;
      const sinkMatch = windowText.match(/\b(localStorage|sessionStorage|cookies?|cookieStore|searchParams|URLSearchParams)\b/);
      if (sinkMatch) evidenceNotes.add(sinkMatch[1]);
      else evidenceNotes.add("browser-storage-or-dom-attr");
    }
    if (CREDENTIAL_SINK_RE.test(windowText)) {
      credentialSinks++;
    }
  }
  return { usages, benignUsages, credentialSinks, evidenceNotes: [...evidenceNotes] };
}

/**
 * Determine whether a generic heuristic secret match is provably a benign
 * browser storage, cache, or UI identifier rather than a credential.
 */
export function adjudicateSecretFinding({ item, fileText }) {
  const ruleId = String((item && item.ruleId) || "");
  const snippet = String((item && item.evidence && item.evidence.snippet) || "");

  if (HIGH_CONF_RULE_RE.test(ruleId) || HIGH_CONF_LITERAL_RE.test(snippet)) {
    return { downgrade: false };
  }

  if (typeof fileText !== "string" || !fileText || !JS_TS_RE.test(String(item.path || ""))) {
    return { downgrade: false };
  }

  const startLine = Number(item && item.startLine);
  if (!Number.isFinite(startLine) || startLine <= 0) {
    return { downgrade: false };
  }

  const decl = findDeclarationOnLine(fileText, startLine);
  if (!decl) return { downgrade: false };

  const stats = classifyIdentifierUsages(fileText, decl.identName);
  if (stats.credentialSinks > 0) {
    return { downgrade: false };
  }

  const looksReadableIdentifier = /^[a-z0-9][a-z0-9_.:/-]{4,}$/.test(decl.literalValue) && /[_.:/-]/.test(decl.literalValue);

  if (stats.benignUsages > 0 && stats.benignUsages === stats.usages) {
    return {
      downgrade: true,
      identifier: decl.identName,
      sinks: stats.evidenceNotes,
      reason: `Usage analysis confirms \`${decl.identName}\` on line ${startLine} only feeds client storage or UI state (${stats.evidenceNotes.join(", ")}), not a credential sink.`,
    };
  }

  if (STORAGE_CONST_NAME_RE.test(decl.identName) && looksReadableIdentifier && stats.credentialSinks === 0) {
    return {
      downgrade: true,
      identifier: decl.identName,
      sinks: stats.evidenceNotes,
      reason: `Constant \`${decl.identName}\` on line ${startLine} holds a lowercase storage/UI identifier with zero credential or auth header sinks.`,
    };
  }

  return { downgrade: false };
}
