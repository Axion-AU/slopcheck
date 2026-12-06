/* Deterministic usage-aware secret adjudicator.
 *
 * Prevents heuristic secret rules (such as Gitleaks generic-api-key) from
 * raising credential rotation alarms on browser sessionStorage/localStorage
 * keys, UI preference identifiers, and analytics constants.
 *
 * The TypeScript AST declaration lookup is optional. Node callers inject the
 * `typescript` module; the browser uses a line-context fallback so this module
 * has no external imports and can run inside the bundled browser engine.
 */

const HIGH_CONF_RULE_RE = /(?:stripe|aws|github|gitlab|private[-_ ]key|slack|anthropic|openai|twilio|sendgrid|google[-_ ]api)/i;
const HIGH_CONF_LITERAL_RE = /(?:sk_(?:live|test)_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]+-----)/;

const BENIGN_CALL_RE = /\b(?:localStorage|sessionStorage|cookies?|cookieStore|indexedDB|searchParams|URLSearchParams)\.(?:getItem|setItem|removeItem|get|set|has|delete)|(?:^|\.)(?:getItem|setItem|removeItem|getAttribute|setAttribute|removeAttribute|track[A-Z]\w*|dispatchEvent|querySelector)\b/;
const CREDENTIAL_SINK_RE = /\b(?:authorization|bearer|x-api-key|x-auth-token|hmac|createHmac|createCipher|createSign|subtle\.sign|jwt\.|jsonwebtoken|authClient|apiKey|secretKey|privateKey|webhookSecret|signingSecret|password|tokenHeader)\b/i;
const STORAGE_CONST_NAME_RE = /(?:STORAGE|CACHE|COOKIE|DISMISSED|SEEN|ATTEMPTED|ONBOARDING|PREF|BANNER|TOOLTIP|TOUR|WALKTHROUGH|FLAG)_KEY$/i;
const JS_TS_RE = /\.(?:[cm]?[jt]sx?|astro)$/i;
const STORAGE_OBJECT_RE = /\b(localStorage|sessionStorage|cookies?|getAttribute|setAttribute|URLSearchParams)\b/;

function findDeclarationOnLine(sf, targetLine, ts) {
  let match = null;
  const visit = (node) => {
    if (match) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      if (targetLine >= start && targetLine <= end && ts.isStringLiteralLike(node.initializer)) {
        match = { identName: node.name.text, literalValue: node.initializer.text };
        return;
      }
    } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      if (targetLine >= start && targetLine <= end && ts.isStringLiteralLike(node.initializer)) {
        match = { identName: node.name.text, literalValue: node.initializer.text };
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return match;
}

function classifyIdentifierUsages(sf, identName, ts) {
  let usages = 0;
  let benignUsages = 0;
  let credentialSinks = 0;
  const evidenceNotes = new Set();

  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === identName) {
      const parent = node.parent;
      if (parent && ((ts.isVariableDeclaration(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node))) {
        return;
      }
      usages++;
      let ctxNode = parent;
      for (let i = 0; i < 3 && ctxNode && ctxNode.parent && !ts.isBlock(ctxNode.parent) && !ts.isSourceFile(ctxNode.parent); i++) {
        ctxNode = ctxNode.parent;
      }
      const ctxText = ctxNode ? ctxNode.getText(sf).slice(0, 220) : "";

      if (CREDENTIAL_SINK_RE.test(ctxText)) {
        credentialSinks++;
        evidenceNotes.add(`credential_sink:${ctxText.slice(0, 60)}`);
      } else if (
        BENIGN_CALL_RE.test(ctxText) ||
        (parent && (ts.isJsxExpression(parent) || ts.isJsxAttribute(parent) || ts.isPropertyAccessExpression(parent)))
      ) {
        benignUsages++;
        const m = ctxText.match(STORAGE_OBJECT_RE);
        evidenceNotes.add(m ? m[1] : "ui_property");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return { usages, benignUsages, credentialSinks, evidenceNotes: [...evidenceNotes] };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findDeclarationOnLineFallback(fileText, targetLine) {
  const line = String(fileText).split(/\r?\n/)[targetLine - 1] || "";
  const variable = line.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(['"`])([^'"`\n]+)\2/);
  if (variable && variable[3]) {
    return { identName: variable[1], literalValue: variable[3] };
  }
  const property = line.match(/^\s*([A-Za-z_$][\w$]*)\s*:\s*(['"`])([^'"`\n]+)\2/);
  if (property && property[3]) {
    return { identName: property[1], literalValue: property[3] };
  }
  return null;
}

function classifyIdentifierUsagesFallback(fileText, identName, startLine) {
  const lines = String(fileText).split(/\r?\n/);
  const identRe = new RegExp(`\\b${escapeRegExp(identName)}\\b`);
  let usages = 0;
  let benignUsages = 0;
  let credentialSinks = 0;
  const evidenceNotes = new Set();

  for (let i = 0; i < lines.length; i++) {
    if (i + 1 === startLine || !identRe.test(lines[i])) continue;
    const ctxText = lines[i].trim().slice(0, 220);
    usages++;
    if (CREDENTIAL_SINK_RE.test(ctxText)) {
      credentialSinks++;
      evidenceNotes.add(`credential_sink:${ctxText.slice(0, 60)}`);
    } else if (BENIGN_CALL_RE.test(ctxText)) {
      benignUsages++;
      const m = ctxText.match(STORAGE_OBJECT_RE);
      evidenceNotes.add(m ? m[1] : "ui_property");
    }
  }

  return { usages, benignUsages, credentialSinks, evidenceNotes: [...evidenceNotes] };
}

function decide({ startLine, decl, stats }) {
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

/**
 * Determine whether a generic heuristic secret match is provably a benign
 * browser storage, cache, or UI identifier rather than a credential.
 * Inject `ts` (the TypeScript module) to use the AST declaration lookup;
 * without it, a deterministic line-context fallback is used.
 */
export function adjudicateSecretFinding({ item, fileText, ts = null }) {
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

  if (ts && typeof ts.createSourceFile === "function") {
    const kind = item.path.endsWith(".tsx") || item.path.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    let sf;
    try {
      sf = ts.createSourceFile(item.path, fileText, ts.ScriptTarget.Latest, true, kind);
    } catch {
      return { downgrade: false };
    }
    const decl = findDeclarationOnLine(sf, startLine, ts);
    if (!decl) return { downgrade: false };
    return decide({ startLine, decl, stats: classifyIdentifierUsages(sf, decl.identName, ts) });
  }

  const decl = findDeclarationOnLineFallback(fileText, startLine);
  if (!decl) return { downgrade: false };
  return decide({
    startLine,
    decl,
    stats: classifyIdentifierUsagesFallback(fileText, decl.identName, startLine),
  });
}
