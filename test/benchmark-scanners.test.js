import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

import { classifyRepository } from "../src/engine/classify.js";
import { DIMENSIONS } from "../src/engine/schema.js";
import { runBrowserAssessment } from "../src/engine/browser-assessment.js";
import { runPythonSecurityScanner } from "../src/engine/scanners/python-security.js";
import { runDeepPatternsScanner } from "../src/engine/scanners/deep-patterns.js";
import { runJsTsSemanticScanner } from "../src/engine/semantic/js-ts-ast.js";
import { standardsForRule } from "../src/engine/security-standards.js";

test("python-security scanner detects target CWEs while avoiding false positives on safe patterns", () => {
  const vulnTree = {
    paths: ["app.py"],
    files: {
      "app.py": [
        "import hashlib, os, pickle, random, sqlite3, subprocess, yaml",
        "from flask import Flask, request, redirect, make_response, render_template_string",
        "SECRET = os.environ.get('API_SECRET', 'hardcoded-prod-fallback-99')",
        "def run_cmd(host):",
        "    subprocess.run(f'ping -c 1 {host}', shell=True)",
        "def find_user(conn, email):",
        "    q = f\"SELECT * FROM users WHERE email = '{email}'\"",
        "    return conn.cursor().execute(q).fetchall()",
        "def read_upload(name):",
        "    return open(f'/var/uploads/{name}', 'r').read()",
        "def render_bio(bio):",
        "    return render_template_string(bio)",
        "def weak_crypto(pw):",
        "    return hashlib.md5(pw.encode()).hexdigest()",
        "def weak_cookie():",
        "    return str(random.randint(1000, 9999))",
        "def load_blob(raw, yraw):",
        "    return pickle.loads(raw), yaml.load(yraw)",
        "def go_next():",
        "    return redirect(request.args.get('next'))",
        "def set_auth_cookie(resp, val):",
        "    resp.set_cookie('sid', val, secure=False)",
        "def run_expr(expr):",
        "    return eval(expr)",
      ].join("\n"),
    },
  };
  const vulnRes = runPythonSecurityScanner({ tree: vulnTree, profile: classifyRepository(vulnTree) });
  const cwes = new Set(vulnRes.evidence.map((e) => standardsForRule(e.ruleId, "python-security")?.cwe));
  for (const expected of ["CWE-22", "CWE-78", "CWE-79", "CWE-89", "CWE-94", "CWE-328", "CWE-330", "CWE-502", "CWE-601", "CWE-614", "CWE-798"]) {
    assert.ok(cwes.has(expected), `Expected ${expected}, got ${[...cwes].join(", ")}`);
  }

  const safeTree = {
    paths: ["safe_app.py"],
    files: {
      "safe_app.py": [
        "import hashlib, os, secrets, sqlite3, subprocess, yaml",
        "from pathlib import Path",
        "from urllib.parse import urlparse",
        "from flask import redirect, url_for, make_response",
        "SECRET = os.environ['API_SECRET']",
        "def ping(host):",
        "    subprocess.run(['ping', '-c', '1', host], shell=False)",
        "def find_user(conn, email):",
        "    return conn.cursor().execute('SELECT * FROM users WHERE email = ?', (email,)).fetchall()",
        "def read_upload(base, name):",
        "    p = (Path(base) / name).resolve()",
        "    if not p.is_relative_to(Path(base).resolve()): raise ValueError('bad')",
        "    return open(p, 'r').read()",
        "def strong_crypto(pw):",
        "    return hashlib.sha256(pw.encode()).hexdigest()",
        "def strong_token():",
        "    return secrets.token_urlsafe(32)",
        "def load_yaml(raw):",
        "    return yaml.safe_load(raw)",
        "def safe_redirect(target):",
        "    if urlparse(target).netloc not in ['example.com']: return redirect(url_for('home'))",
        "    return redirect(target)",
        "def set_auth_cookie(resp, val):",
        "    resp.set_cookie('sid', val, secure=True, httponly=True)",
      ].join("\n"),
    },
  };
  const safeRes = runPythonSecurityScanner({ tree: safeTree, profile: classifyRepository(safeTree) });
  assert.equal(safeRes.evidence.length, 0, `Expected 0 findings on safe Python code, got ${safeRes.evidence.map((e) => e.ruleId).join(", ")}`);
});

test("JS/TS AST and deep-patterns cover SQLi, weak hash, open redirect, SSRF, path traversal, and code injection without FP on safe guards", async () => {
  const safeTree = {
    paths: ["package.json", "src/safe.ts"],
    files: {
      "package.json": '{"name":"safe","type":"module"}',
      "src/safe.ts": [
        "import crypto from 'node:crypto';",
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        "export async function run(db: any, req: any, res: any) {",
        "  const rows = await db.query('SELECT id FROM users WHERE email = $1', [req.body.email]);",
        "  const digest = crypto.createHash('sha256').update('ok').digest('hex');",
        "  const target = path.resolve('/srv/data', req.query.file);",
        "  if (path.relative('/srv/data', target).startsWith('..')) return res.status(403).end();",
        "  const data = fs.readFileSync(target, 'utf8');",
        "  const id = encodeURIComponent(req.params.id);",
        "  res.redirect('/user/' + id);",
        "  const parsed = new URL(req.body.hook);",
        "  if (!new Set(['hooks.example.com']).has(parsed.hostname)) throw new Error('bad');",
        "  await fetch(parsed.toString());",
        "  return { rows, digest, data };",
        "}",
      ].join("\n"),
    },
  };
  const prof = classifyRepository(safeTree);
  const ast = runJsTsSemanticScanner({ tree: safeTree, profile: prof });
  const deep = runDeepPatternsScanner({ tree: safeTree, profile: prof, manifestOnly: false });
  assert.equal(ast.evidence.length, 0, `AST safe FP: ${ast.evidence.map((e) => e.ruleId).join(", ")}`);
  assert.equal(deep.evidence.length, 0, `Deep safe FP: ${deep.evidence.map((e) => e.ruleId).join(", ")}`);

  const browserRes = await runBrowserAssessment({ repoName: "safe/app", paths: safeTree.paths, files: safeTree.files });
  assert.equal(
    browserRes.assessment.triaged.confirmedDefects.filter((d) => d.dimension === DIMENSIONS.SECRETS_SECURITY).length,
    0
  );
});

test("benchmark manifests and held-out split hashes are internally consistent and offline-valid", async () => {
  const [heldOutRaw, jsRaw, qualityRaw] = await Promise.all([
    readFile("benchmarks/held-out.json", "utf8"),
    readFile("benchmarks/js-ts-security/manifest.json", "utf8"),
    readFile("benchmarks/quality-held-out/manifest.json", "utf8"),
  ]);
  const heldOut = JSON.parse(heldOutRaw);
  const jsManifest = JSON.parse(jsRaw);
  const qualityManifest = JSON.parse(qualityRaw);

  const hash = createHash("sha256")
    .update(JSON.stringify([...heldOut.benchmarkPythonSplit.heldOutTestNames].sort()))
    .digest("hex");
  assert.equal(hash, heldOut.benchmarkPythonSplit.heldListSha256);
  assert.equal(heldOut.benchmarkPythonSplit.heldOutCount, 369);
  assert.equal(jsManifest.cases.length, 44);
  assert.equal(jsManifest.cases.filter((c) => c.split === "calibration").length, 26);
  assert.equal(jsManifest.cases.filter((c) => c.split === "held-out").length, 18);
  assert.equal(qualityManifest.fixtures.length, 8);
});
