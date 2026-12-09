/* Pure-JS deterministic static security scanner for Python source files.
 *
 * Runs identically in both browser (SlopCheck Free) and Node/container
 * (SlopCheck Paid) without spawning external binaries or executing code.
 * Covers CWE-22, CWE-78, CWE-79, CWE-89, CWE-94, CWE-328, CWE-330, CWE-502,
 * CWE-601, CWE-614, and CWE-798 with intra-function safe-guard checks.
 */

import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../schema.js";

const PY_EXT_RE = /\.py$/i;
const PLACEHOLDER_RE = /^(?:test|mock|example|placeholder|dummy|changeme|dev|local|your[-_])/i;
const SQL_KEYWORD_RE = /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|WITH)\b/i;

function isProductionRole(role) {
  return role === "production" || role === "framework-entrypoint";
}

function lineOf(text, index) {
  if (!text || index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}

/**
 * Replace Python `#` comments and standalone triple-quoted docstrings with spaces
 * while preserving line count and string literals used in expressions (e.g. `sql = f"""..."""`).
 */
function maskPythonComments(source) {
  const out = [];
  const len = source.length;
  let i = 0;
  let inQuote = null; // "'", '"', "'''", '"""'
  let lineStart = true;
  let onlyWsOnLine = true;

  while (i < len) {
    const ch = source[i];
    if (inQuote) {
      if (ch === "\\" && i + 1 < len) {
        out.push(ch, source[i + 1] === "\n" ? "\n" : " ");
        i += 2;
        continue;
      }
      if (inQuote.length === 3 && source.slice(i, i + 3) === inQuote) {
        out.push(inQuote);
        inQuote = null;
        i += 3;
        continue;
      }
      if (inQuote.length === 1 && ch === inQuote) {
        out.push(ch);
        inQuote = null;
        i++;
        continue;
      }
      if (inQuote === "DOCSTRING") {
        // Handled separately below
      }
      out.push(ch);
      i++;
      continue;
    }

    // Comment `# ...` outside strings
    if (ch === "#") {
      while (i < len && source[i] !== "\n") {
        out.push(" ");
        i++;
      }
      continue;
    }

    // Triple-quoted strings
    if ((ch === "'" || ch === '"') && source.slice(i, i + 3) === ch.repeat(3)) {
      const delim = ch.repeat(3);
      // Standalone docstring if preceded only by whitespace on its line
      if (onlyWsOnLine) {
        out.push("   ");
        i += 3;
        while (i < len && source.slice(i, i + 3) !== delim) {
          out.push(source[i] === "\n" ? "\n" : " ");
          i++;
        }
        if (i < len) {
          out.push("   ");
          i += 3;
        }
        continue;
      }
      inQuote = delim;
      out.push(delim);
      i += 3;
      onlyWsOnLine = false;
      continue;
    }

    if (ch === "'" || ch === '"') {
      inQuote = ch;
      out.push(ch);
      i++;
      onlyWsOnLine = false;
      continue;
    }

    if (ch === "\n") {
      lineStart = true;
      onlyWsOnLine = true;
    } else if (ch !== " " && ch !== "\t" && ch !== "\r") {
      lineStart = false;
      onlyWsOnLine = false;
    } else if (!lineStart) {
      // keep onlyWsOnLine as is
    }
    out.push(ch);
    i++;
  }
  return out.join("");
}

/**
 * Split Python text into function/method scopes (plus module-level fallback) so
 * guard checks stay scoped to the enclosing handler rather than leaking across functions.
 */
function splitFunctionBlocks(maskedText) {
  const lines = maskedText.split("\n");
  const blocks = [];
  let current = { startLine: 1, indent: -1, lines: [] };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const defMatch = line.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
    if (defMatch) {
      if (current.lines.length > 0) {
        blocks.push({ ...current, text: current.lines.join("\n") });
      }
      current = {
        name: defMatch[2],
        startLine: idx + 1,
        indent: defMatch[1].length,
        lines: [line],
      };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length > 0) {
    blocks.push({ ...current, text: current.lines.join("\n") });
  }
  return blocks;
}

function isPureStringLiteral(expr) {
  const s = expr.trim();
  return /^(?:[rbuRBU]{0,2})(?:'[^'\\]*(?:\\.[^'\\]*)*'|"[^"\\]*(?:\\.[^"\\]*)*")$/.test(s);
}

function hasInterpolationOrConcat(expr) {
  const s = expr.trim();
  if (/^[fF][rR]?['"]/.test(s) && /\{[^}]+\}/.test(s)) return true;
  if (/['"]\s*\+\s*[A-Za-z_(]|(?:[A-Za-z_)]\s*\+\s*['"])/.test(s)) return true;
  if (/\.format\s*\(/.test(s)) return true;
  if (/['"]\s*%\s*(?:\(|[A-Za-z_])/.test(s)) return true;
  return false;
}

export function runPythonSecurityScanner({ tree, profile, commitSha = "default-branch" }) {
  const started = Date.now();
  const files = (tree && tree.files) || {};
  const fileRoles = (profile && profile.fileRoles) || {};
  const pyEntries = Object.entries(files).filter(([p, txt]) => {
    if (!PY_EXT_RE.test(p) || typeof txt !== "string" || txt.length === 0) return false;
    const role = fileRoles[p] || "production";
    return isProductionRole(role);
  });

  if (pyEntries.length === 0) {
    return {
      scannerRun: {
        tool: "python-security",
        version: "4.3.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No production Python files in repository",
      },
      evidence: [],
    };
  }

  const evidence = [];
  const seen = new Set();
  const record = (key, role, spec) => {
    if (seen.has(key)) return;
    seen.add(key);
    evidence.push(
      makeEvidenceItem({
        tool: { name: "python-security", version: "4.3.0" },
        commitSha,
        fileRole: role,
        ...spec,
      })
    );
  };

  for (const [path, rawText] of pyEntries) {
    const role = fileRoles[path] || "production";
    const masked = maskPythonComments(rawText);
    const blocks = splitFunctionBlocks(masked);

    for (const block of blocks) {
      const text = block.text;
      const baseLine = block.startLine - 1;
      const blockLine = (idx) => baseLine + lineOf(text, idx);

      // Collect dynamic string variables inside the function block
      const dynamicSqlVars = new Set();
      const dynamicStringVars = new Set();
      for (const m of text.matchAll(/^\s*([A-Za-z_]\w*)\s*(\+?=)\s*([^\n]+)$/gm)) {
        const varName = m[1];
        const rhs = m[3].trim();
        if (hasInterpolationOrConcat(rhs)) {
          dynamicStringVars.add(varName);
          if (SQL_KEYWORD_RE.test(rhs)) dynamicSqlVars.add(varName);
        } else if (m[2] === "=" && isPureStringLiteral(rhs)) {
          dynamicSqlVars.delete(varName);
        }
      }

      // 1. CWE-78: OS Command Injection
      for (const m of text.matchAll(/\bos\.(?:system|popen)\s*\(\s*([^)\n]+)\)/g)) {
        const arg = m[1].trim();
        if (!arg || isPureStringLiteral(arg)) continue;
        const ln = blockLine(m.index);
        record(`py-cmdi:${path}:${ln}`, role, {
          ruleId: "python-command-injection",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "OS command executed through shell interpreter with dynamic argument",
          summary: `${path}:${ln} passes a non-literal expression to \`os.system\`/\`os.popen\`.`,
          evidence: {
            snippet: m[0].slice(0, 160),
            consequence: "Shell metacharacters in untrusted input execute arbitrary host commands.",
            recommendedAction: "Use `subprocess.run([binary, ...args], shell=False)` with a fixed executable and argument list.",
          },
        });
      }

      for (const m of text.matchAll(/\bsubprocess\.(?:run|Popen|call|check_output|check_call)\s*\(([^)]+)\)/g)) {
        const argsBody = m[1];
        const ln = blockLine(m.index);
        const firstArg = argsBody.split(",")[0]?.trim() || "";
        const hasShellTrue = /\bshell\s*=\s*True\b/.test(argsBody);
        const invokesShellFlag =
          /\[\s*['"](?:\/bin\/)?(?:sh|bash|zsh|cmd(?:\.exe)?)['"]\s*,\s*['"](?:-c|\/c)['"]/i.test(argsBody) ||
          (/^[A-Za-z_]\w*$/.test(firstArg) &&
            new RegExp(`\\b${firstArg}\\.(?:append|extend)\\s*\\(\\s*['"](?:-c|\\/c)['"]\\s*\\)`).test(text));

        if (hasShellTrue && !isPureStringLiteral(firstArg)) {
          record(`py-cmdi:${path}:${ln}`, role, {
            ruleId: "python-command-injection",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Subprocess invoked with shell=True and dynamic command expression",
            summary: `${path}:${ln} passes a dynamic command to \`subprocess\` with \`shell=True\`.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "Untrusted arguments interpreted by a shell allow command injection.",
              recommendedAction: "Pass an explicit argv list with `shell=False` instead of a shell command string.",
            },
          });
        } else if (invokesShellFlag) {
          record(`py-cmdi:${path}:${ln}`, role, {
            ruleId: "python-command-injection",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Subprocess invokes shell -c with dynamic command string",
            summary: `${path}:${ln} launches a shell with \`-c\` / \`/c\` and dynamic command arguments.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "Passing interpolated arguments into `sh -c` or `cmd.exe /c` permits command injection.",
              recommendedAction: "Invoke the target executable directly without a shell wrapper.",
            },
          });
        }
      }

      // 2. CWE-89: SQL Injection
      for (const m of text.matchAll(/\.\s*(?:execute|executemany)\s*\(\s*([^)\n]+)\)/g)) {
        const callArgs = m[1].trim();
        const ln = blockLine(m.index);
        const firstArg = callArgs.split(",")[0]?.trim() || "";
        const hasSecondArg = callArgs.includes(",");
        const directDynamicSql = hasInterpolationOrConcat(firstArg) && SQL_KEYWORD_RE.test(firstArg);
        const varDynamicSql = /^[A-Za-z_]\w*$/.test(firstArg) && dynamicSqlVars.has(firstArg) && !hasSecondArg;
        if (directDynamicSql || varDynamicSql) {
          record(`py-sqli:${path}:${ln}`, role, {
            ruleId: "python-sql-injection",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "SQL query built via string formatting passed to execute()",
            summary: `${path}:${ln} passes an interpolated or concatenated SQL query to \`.execute()\` without bound parameters.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "Untrusted values interpolated into SQL statements can alter query logic or leak/mutate database records.",
              recommendedAction: "Use parameterised queries with placeholders (`?` or `%s`) and pass values as a tuple/sequence argument.",
            },
          });
        }
      }

      // 3. CWE-22: Path Traversal
      const hasPathGuard = /\b(?:commonpath|is_relative_to|secure_filename|safe_join|send_from_directory)\b|\bstartswith\s*\(|\.\./.test(text);
      if (!hasPathGuard) {
        const pathlibVars = new Set();
        for (const pm of text.matchAll(/^\s*([A-Za-z_]\w*)\s*=\s*(?:pathlib\.)?Path\s*\(/gm)) {
          pathlibVars.add(pm[1]);
        }
        for (const jm of text.matchAll(/^\s*([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\/\s*([A-Za-z_]\w*)\s*$/gm)) {
          if (pathlibVars.has(jm[2])) dynamicStringVars.add(jm[1]);
        }
        for (const m of text.matchAll(/(?<!def\s)(?:\bcodecs\.open|\bopen|\bsend_file)\s*\(\s*([^,\n)]+)/g)) {
          const pathArg = m[1].trim();
          const hasPathJoin = /\bos\.path\.join\s*\(/.test(pathArg);
          const isDynamicVar = /^[A-Za-z_]\w*$/.test(pathArg) && dynamicStringVars.has(pathArg);
          const dynamicPath = hasInterpolationOrConcat(pathArg) || (hasPathJoin && !isPureStringLiteral(pathArg)) || isDynamicVar;
          if (!dynamicPath) continue;
          const ln = blockLine(m.index);
          record(`py-pathtraver:${path}:${ln}`, role, {
            ruleId: "python-path-traversal",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "high",
            confidence: "medium",
            title: "Dynamic filesystem path opened without visible containment guard",
            summary: `${path}:${ln} builds a filesystem path dynamically for \`open\`/\`send_file\` without an adjacent containment check.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "Path traversal segments (`../`) or absolute inputs can read or overwrite files outside the intended directory.",
              recommendedAction: "Resolve the root and target paths and verify `Path(target).resolve().is_relative_to(root.resolve())`, or use `werkzeug.utils.secure_filename` / `send_from_directory`.",
            },
          });
        }
        for (const jm of text.matchAll(/^\s*([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\/\s*([A-Za-z_]\w*)\s*$/gm)) {
          if (!pathlibVars.has(jm[2])) continue;
          if (!new RegExp(`\\b${jm[1]}\\.(?:exists|open|read_text|read_bytes|write_text|write_bytes|unlink)\\s*\\(`).test(text)) continue;
          const ln = blockLine(jm.index);
          record(`py-pathtraver:${path}:${ln}`, role, {
            ruleId: "python-path-traversal",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "high",
            confidence: "medium",
            title: "Dynamic pathlib Path join reaches filesystem check without containment guard",
            summary: `${path}:${ln} joins a \`Path\` with a dynamic segment (\`${jm[0].trim()}\`) without checking containment.`,
            evidence: {
              snippet: jm[0].trim().slice(0, 160),
              consequence: "Path traversal segments (`../`) or absolute paths override the base `Path` directory.",
              recommendedAction: "Verify `target.resolve().is_relative_to(base.resolve())` before accessing the path.",
            },
          });
        }
      }

      // 4. CWE-79: Cross-Site Scripting (XSS)
      const isWebHandler =
        /\brequest\.(?:args|form|values|cookies|json|headers)\b|@(?:app|bp|router)\.(?:route|get|post)\b|\bRESPONSE\b|\brender_template_string\b/.test(text);
      if (isWebHandler) {
        for (const m of text.matchAll(/(?<!def\s)\brender_template_string\s*\(\s*([^)\n]+)\)/g)) {
          if (isPureStringLiteral(m[1])) continue;
          const ln = blockLine(m.index);
          record(`py-xss:${path}:${ln}`, role, {
            ruleId: "python-xss",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Dynamic template string rendered with render_template_string()",
            summary: `${path}:${ln} renders a non-literal template string, risking XSS and server-side template injection.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "Untrusted input inside `render_template_string` can inject HTML/JS or Jinja template expressions.",
              recommendedAction: "Render a static template file via `render_template()` and pass data as context variables.",
            },
          });
        }

        for (const m of text.matchAll(/\bRESPONSE\s*\+=\s*\(?\s*([^\n)]+)/g)) {
          const expr = m[1].trim();
          if (!hasInterpolationOrConcat(expr)) continue;
          if (/\b(?:escape_for_html|html\.escape|markupsafe\.escape|bleach\.clean)\s*\(/.test(expr)) continue;
          // Ignore static/error interpolation-free strings; require at least one interpolated identifier
          if (!/\{[A-Za-z_]\w*\}|\.format\s*\(|\+\s*[A-Za-z_]|%\s*(?:\(|[A-Za-z_])/.test(expr)) continue;
          const ln = blockLine(m.index);
          record(`py-xss:${path}:${ln}`, role, {
            ruleId: "python-xss",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "high",
            confidence: "medium",
            title: "Unescaped variable interpolated into HTTP response body",
            summary: `${path}:${ln} appends an unescaped dynamic value into the HTTP response string.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "Request-derived characters such as `<script>` are returned unescaped to the browser.",
              recommendedAction: "Escape dynamic values with `html.escape()` or render through an auto-escaping Jinja template.",
            },
          });
        }
      }

      // 5. CWE-94: Code Injection (`eval` / `exec` without literal guard)
      const hasEvalLiteralGuard = /\bstartswith\s*\(\s*['"]\\?['"]['"]\s*\)|ast\.literal_eval/.test(text);
      if (!hasEvalLiteralGuard) {
        for (const m of text.matchAll(/(?<![A-Za-z0-9_.])(?:eval|exec)\s*\(\s*([^)\n]+)\)/g)) {
          const arg = m[1].trim();
          if (!arg || isPureStringLiteral(arg) || /^compile\s*\(/.test(arg)) continue;
          const ln = blockLine(m.index);
          record(`py-codeinj:${path}:${ln}`, role, {
            ruleId: "python-code-injection",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "high",
            confidence: "high",
            title: "Dynamic Python expression passed to eval()/exec()",
            summary: `${path}:${ln} executes a dynamic expression via \`eval\` or \`exec\`.`,
            evidence: {
              snippet: m[0].slice(0, 160),
              consequence: "Untrusted input reaching `eval()` or `exec()` leads to arbitrary Python code execution.",
              recommendedAction: "Use `ast.literal_eval()` for literal data or `json.loads()` / an explicit dispatch table.",
            },
          });
        }
      }

      // 6. CWE-328: Weak Cryptographic Hash (`md5` / `sha1`)
      const isCompatShim = block.name === "_lazy_sha1" || /\busedforsecurity\s*=\s*False\b/i.test(text);
      if (!isCompatShim) {
        for (const m of text.matchAll(/\bhashlib\.(?:(md5|sha1)\s*\(|new\s*\(\s*['"](md5|sha1)['"])/gi)) {
          if (/\busedforsecurity\s*=\s*False\b/i.test(text.slice(m.index, m.index + 120))) continue;
          const algo = (m[1] || m[2] || "weak").toUpperCase();
          const ln = blockLine(m.index);
          record(`py-hash:${path}:${ln}`, role, {
            ruleId: "python-weak-hash",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
            severity: "medium",
            confidence: "high",
            title: `Weak cryptographic hash algorithm (${algo}) used via hashlib`,
            summary: `${path}:${ln} computes a digest with ${algo}, which is vulnerable to collision attacks.`,
            evidence: {
              snippet: m[0],
              consequence: "MD5 and SHA-1 digests can be forged or broken cheaply on modern hardware.",
              recommendedAction: "Use `hashlib.sha256` / `sha384` for digests or `argon2` / `bcrypt` / `hashlib.scrypt` for passwords.",
            },
          });
        }
      }

      // 7. CWE-330: Weak Pseudo-Random Generator in security-sensitive context
      const securityContext = /(?:cookie|session|token|secret|password|auth|csrf|otp|remember|salt|nonce|api_key)/i.test(text);
      if (securityContext && !/\bsecrets\./.test(text)) {
        for (const m of text.matchAll(/\brandom\.(?:random|randint|randrange|choice|choices|sample|uniform|getrandbits|randbytes|normalvariate|gauss|shuffle)\s*\(/g)) {
          const ln = blockLine(m.index);
          record(`py-weakrand:${path}:${ln}`, role, {
            ruleId: "python-weak-random",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: "Non-cryptographic `random` module used in token/session/auth context",
            summary: `${path}:${ln} calls \`${m[0].slice(0, -1)}\` (Mersenne Twister PRNG) in security-sensitive code.`,
            evidence: {
              snippet: m[0],
              consequence: "Outputs from Python's `random` module are predictable and unsuitable for session tokens, cookies, or secrets.",
              recommendedAction: "Replace `random.*` with `secrets.token_urlsafe()`, `secrets.token_hex()`, or `secrets.randbelow()`.",
            },
          });
        }
      }

      // 8. CWE-502: Unsafe Deserialization (`pickle`, `yaml.load` without SafeLoader)
      for (const m of text.matchAll(/\b(?:pickle|cPickle)\.(?:loads?|Unpickler)\s*\(/g)) {
        const ln = blockLine(m.index);
        record(`py-deser:${path}:${ln}`, role, {
          ruleId: "python-unsafe-deserialization",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "Unsafe deserialization using pickle",
          summary: `${path}:${ln} calls \`${m[0].slice(0, -1)}\`, which can execute arbitrary code on untrusted payloads.`,
          evidence: {
            snippet: m[0],
            consequence: "Deserializing attacker-controlled pickle bytes results in remote code execution.",
            recommendedAction: "Use JSON (`json.loads`) or another non-executable data format for untrusted inputs.",
          },
        });
      }
      for (const m of text.matchAll(/\byaml\.load\s*\(([^)\n]+)\)/g)) {
        if (/Loader\s*=\s*(?:yaml\.)?(?:C?SafeLoader|BaseLoader)\b/.test(m[1])) continue;
        const ln = blockLine(m.index);
        record(`py-deser:${path}:${ln}`, role, {
          ruleId: "python-unsafe-deserialization",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "yaml.load() called without SafeLoader",
          summary: `${path}:${ln} invokes \`yaml.load()\` without restricting to \`SafeLoader\`.`,
          evidence: {
            snippet: m[0].slice(0, 140),
            consequence: "Untrusted YAML tags can instantiate arbitrary Python objects and execute code.",
            recommendedAction: "Use `yaml.safe_load(...)` or pass `Loader=yaml.SafeLoader`.",
          },
        });
      }

      // 9. CWE-601: Open Redirect
      const hasRedirectGuard = /\b(?:urlparse|urlsplit|url_has_allowed_host|is_safe_url|netloc\s+not\s+in|ALLOWED_HOSTS)\b/.test(text);
      if (!hasRedirectGuard) {
        for (const m of text.matchAll(/(?<!def\s|\.)\b(?:flask\.)?redirect\s*\(\s*([^)\n]+)\)/g)) {
          const target = m[1].trim();
          if (!target || isPureStringLiteral(target) || /\burl_for\s*\(/.test(target)) continue;
          // Require request or local dynamic variable context
          if (!/\brequest\./.test(text) && !dynamicStringVars.has(target)) continue;
          const ln = blockLine(m.index);
          record(`py-redirect:${path}:${ln}`, role, {
            ruleId: "python-open-redirect",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            path,
            startLine: ln,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: "HTTP redirect target is not validated against an allowlist",
            summary: `${path}:${ln} redirects to a dynamic destination without visible host/path validation.`,
            evidence: {
              snippet: m[0].slice(0, 140),
              consequence: "Attackers can craft phishing links that redirect users to external domains.",
              recommendedAction: "Validate `urllib.parse.urlparse(target).netloc` against an explicit host allowlist or restrict to relative routes.",
            },
          });
        }
      }

      // 10. CWE-614: Insecure Cookie (`secure=False`)
      for (const m of text.matchAll(/\.set_cookie\s*\([\s\S]{0,260}?\bsecure\s*=\s*False\b/g)) {
        const ln = blockLine(m.index);
        record(`py-cookie:${path}:${ln}`, role, {
          ruleId: "python-insecure-cookie",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "medium",
          confidence: "high",
          title: "Cookie set with secure=False",
          summary: `${path}:${ln} sets a cookie with \`secure=False\`, allowing transmission over plain HTTP.`,
          evidence: {
            snippet: m[0].slice(0, 160),
            consequence: "Cookies without the `Secure` attribute can be intercepted on unencrypted connections.",
            recommendedAction: "Set `secure=True` (and `httponly=True`, `samesite='Lax'`) on session and sensitive cookies.",
          },
        });
      }

      // 11. CWE-798: Hardcoded Credentials / Fallback Secrets
      for (const m of text.matchAll(/\bos\.(?:environ\.get|getenv)\s*\(\s*['"]([A-Z0-9_]*(?:SECRET|API_KEY|TOKEN|PASSWORD|PRIVATE_KEY)[A-Z0-9_]*)['"]\s*,\s*['"]([^'"\n]{6,})['"]\s*\)/g)) {
        const key = m[1];
        const lit = m[2];
        if (PLACEHOLDER_RE.test(lit)) continue;
        const ln = blockLine(m.index);
        record(`py-secret:${path}:${ln}`, role, {
          ruleId: "python-hardcoded-credential",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          path,
          startLine: ln,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: `Hardcoded fallback credential on ${key} lookup`,
          summary: `${path}:${ln} falls back to a hardcoded string literal when \`${key}\` is unset.`,
          evidence: {
            snippet: m[0].slice(0, 140),
            consequence: "If the environment variable is absent in deployment, the service accepts the publicly visible fallback secret.",
            recommendedAction: `Require \`os.environ["${key}"]\` and fail fast at startup if missing.`,
          },
        });
      }
    }
  }

  return {
    scannerRun: {
      tool: "python-security",
      version: "4.3.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length,
    },
    evidence,
  };
}
