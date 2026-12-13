import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_FILES,
  analyse,
  gradeFor,
  parseRepo,
  pickFiles,
} from "../src/analysis.js";

const SOURCE = /\.[cm]?[jt]sx?$/;

function filesWith(paths, text = "const a = 1;\n") {
  return Object.fromEntries(paths.map((path) => [path, text]));
}

function ids(result) {
  return result.findings.map((finding) => finding.id);
}

/* parseRepo -------------------------------------------------------- */

test("parseRepo accepts owner/repo, URLs, .git suffixes and ssh form", () => {
  assert.deepEqual(parseRepo("Axion-AU/slopcheck"), { owner: "Axion-AU", repo: "slopcheck" });
  assert.deepEqual(parseRepo("https://github.com/Axion-AU/slopcheck"), {
    owner: "Axion-AU",
    repo: "slopcheck",
  });
  assert.deepEqual(parseRepo("github.com/Axion-AU/slopcheck.git"), {
    owner: "Axion-AU",
    repo: "slopcheck",
  });
  assert.deepEqual(parseRepo("git@github.com:Axion-AU/slopcheck.git"), {
    owner: "Axion-AU",
    repo: "slopcheck",
  });
  assert.deepEqual(parseRepo("  owner/repo?tab=readme  "), { owner: "owner", repo: "repo" });
});

test("parseRepo rejects empty, single-part and malformed input", () => {
  for (const input of ["", "   ", null, undefined, 42, "just-a-name", "own er/re po!", "../etc"]) {
    assert.equal(parseRepo(input), null, `should reject ${String(input)}`);
  }
});

/* pickFiles -------------------------------------------------------- */

test("pickFiles is deterministic and puts root config first", () => {
  const paths = ["src/b.ts", "src/a.ts", "package.json", "README.md", "tsconfig.json"];
  const first = pickFiles(paths);
  const second = pickFiles([...paths].reverse());
  assert.deepEqual(first, second);
  assert.deepEqual(first.slice(0, 3), ["package.json", "tsconfig.json", "README.md"]);
});

test("pickFiles never exceeds the cap and deduplicates", () => {
  const many = Array.from({ length: 120 }, (_, index) => `src/dir${index % 6}/file${index}.ts`);
  const chosen = pickFiles([...many, ...many]);
  assert.equal(chosen.length, MAX_FILES);
  assert.equal(new Set(chosen).size, chosen.length);
});

test("pickFiles honours the browser GitHub entitlement without changing the legacy default", () => {
  const paths = Array.from({ length: 300 }, (_, index) => `src/file-${index}.js`);
  assert.equal(pickFiles(paths).length, 40);
  assert.equal(pickFiles(paths, 250).length, 250);
});

test("pickFiles skips generated and dependency directories", () => {
  const chosen = pickFiles([
    "node_modules/left-pad/index.js",
    "dist/bundle.js",
    ".next/server/page.js",
    "src/index.ts",
  ]);
  assert.ok(chosen.includes("src/index.ts"));
  for (const path of chosen) {
    assert.ok(!/^(node_modules|dist|\.next)\//.test(path), `unexpected ${path}`);
  }
});

/* analyse: individual findings ------------------------------------- */

test("no-tests fires on a source tree without tests", () => {
  const paths = ["package.json", "src/a.ts", "src/b.ts"];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(ids(result).includes("no-tests"));
  const finding = result.findings.find((item) => item.id === "no-tests");
  assert.equal(finding.severity, "high");
  assert.equal(finding.confidence, "high");
  assert.match(finding.checked, /test files/);
  assert.ok(finding.limitation.length > 0);
});

test("no-tests does not fire when a test file exists", () => {
  const paths = ["package.json", "src/a.ts", "test/a.test.js"];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(!ids(result).includes("no-tests"));
});

test("thin-tests fires with fewer than three tests against a large tree", () => {
  const paths = [
    "package.json",
    "test/one.test.js",
    ...Array.from({ length: 20 }, (_, index) => `src/file${index}.ts`),
  ];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(ids(result).includes("thin-tests"));
});

test("type-escapes counts suppression markers and as-any casts", () => {
  const paths = ["package.json", "src/a.ts", "test/a.test.js"];
  const files = filesWith(paths);
  files["src/a.ts"] =
    "// @ts-ignore\nconst a = b as any;\nconst c = d as any;\n// @ts-expect-error\n";
  const result = analyse({ paths, files });
  const finding = result.findings.find((item) => item.id === "type-escapes");
  assert.ok(finding);
  assert.match(finding.why, /2 suppression markers/);
  assert.match(finding.why, /2 `as any` casts/);
  assert.deepEqual(finding.evidence, ["src/a.ts"]);
});

test("strict-off fires when strict is absent or false, not when true", () => {
  const paths = ["package.json", "tsconfig.json", "test/a.test.js"];
  const off = analyse({
    paths,
    files: { ...filesWith(paths), "tsconfig.json": '{"compilerOptions":{"target":"ES2022"}}' },
  });
  assert.ok(ids(off).includes("strict-off"));

  const falseExplicit = analyse({
    paths,
    files: { ...filesWith(paths), "tsconfig.json": '{"compilerOptions":{"strict":false}}' },
  });
  assert.ok(ids(falseExplicit).includes("strict-off"));

  const on = analyse({
    paths,
    files: { ...filesWith(paths), "tsconfig.json": '{"compilerOptions":{"strict":true}}' },
  });
  assert.ok(!ids(on).includes("strict-off"));
});

test("committed-env ignores example files", () => {
  const paths = ["package.json", ".env", ".env.example", "test/a.test.js"];
  const result = analyse({ paths, files: filesWith(paths) });
  const finding = result.findings.find((item) => item.id === "committed-env");
  assert.ok(finding);
  assert.deepEqual(finding.evidence, [".env"]);
});

test("secret-pattern flags key-shaped values but not placeholders", () => {
  const paths = ["package.json", "src/config.js", "test/a.test.js"];
  const real = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/config.js": 'const apiKey = "sk-live-abcdefghijklmnopqrstuvwx";\n',
    },
  });
  assert.ok(ids(real).includes("secret-pattern"));

  const placeholder = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/config.js": 'const apiKey = "your-api-key-here-placeholder";\n',
    },
  });
  assert.ok(!ids(placeholder).includes("secret-pattern"));
});

test("committed-build fires on dependency and output directories", () => {
  const paths = ["package.json", "node_modules/x/index.js", "test/a.test.js"];
  const result = analyse({ paths, files: filesWith(paths) });
  const finding = result.findings.find((item) => item.id === "committed-build");
  assert.ok(finding);
  assert.equal(finding.evidence[0], "node_modules/x/index.js");
});

test("no-lockfile and mixed-lockfiles are mutually exclusive in practice", () => {
  const base = ["package.json", "test/a.test.js", "src/a.ts"];
  const none = analyse({ paths: base, files: filesWith(base) });
  assert.ok(ids(none).includes("no-lockfile"));

  const one = analyse({ paths: [...base, "package-lock.json"], files: filesWith(base) });
  assert.ok(!ids(one).includes("no-lockfile"));
  assert.ok(!ids(one).includes("mixed-lockfiles"));

  const two = analyse({
    paths: [...base, "package-lock.json", "yarn.lock"],
    files: filesWith(base),
  });
  assert.ok(!ids(two).includes("no-lockfile"));
  assert.ok(ids(two).includes("mixed-lockfiles"));
});

test("unsafe-html matches innerHTML assignment but not a method named eval", () => {
  const paths = ["package.json", "src/a.js", "test/a.test.js"];
  const unsafe = analyse({
    paths,
    files: { ...filesWith(paths), "src/a.js": "document.body.innerHTML = input;\n" },
  });
  assert.ok(ids(unsafe).includes("unsafe-html"));

  const safe = analyse({
    paths,
    files: { ...filesWith(paths), "src/a.js": "const value = model.evaluate(input);\n" },
  });
  assert.ok(!ids(safe).includes("unsafe-html"));
});

test("huge-file fires above 900 lines only", () => {
  const paths = ["package.json", "src/big.ts", "test/a.test.js"];
  const big = analyse({
    paths,
    files: { ...filesWith(paths), "src/big.ts": "x\n".repeat(901) },
  });
  assert.ok(ids(big).includes("huge-file"));

  const normal = analyse({
    paths,
    files: { ...filesWith(paths), "src/big.ts": "x\n".repeat(899) },
  });
  assert.ok(!ids(normal).includes("huge-file"));
});

test("removed v1 checks never appear", () => {
  const paths = ["package.json", "src/a.ts", "test/a.test.js"];
  const result = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/a.ts": "// TODO: implement\nconsole.log('x');\nlorem ipsum\n// placeholder\n",
    },
  });
  for (const banned of [
    "placeholder-content",
    "todo-density",
    "debug-logging",
    "readme",
    "no-ci",
  ]) {
    assert.ok(!ids(result).includes(banned), `removed check ${banned} appeared`);
  }
});

/* Contract and aggregation ----------------------------------------- */

test("every finding carries the five required prose fields", () => {
  const paths = [
    "package.json",
    "src/a.ts",
    "src/big.ts",
    ".env",
    "node_modules/x/index.js",
  ];
  const result = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/a.ts": "const x = y as any; document.body.innerHTML = x;\n",
      "src/big.ts": "x\n".repeat(901),
      ".env": "TOKEN=abc\n",
    },
  });
  assert.ok(result.findings.length > 3);
  for (const finding of result.findings) {
    assert.ok(finding.id, "id");
    assert.ok(["high", "medium", "low"].includes(finding.severity), "severity");
    assert.ok(finding.points > 0, "points");
    assert.ok(finding.title.length > 5, "title");
    assert.ok(finding.checked.length > 10, "checked");
    assert.ok(finding.why.length > 10, "why");
    assert.ok(["high", "medium", "low"].includes(finding.confidence), "confidence");
    assert.ok(finding.limitation.length > 10, "limitation");
    assert.ok(Array.isArray(finding.evidence), "evidence");
  }
});

test("findings are sorted by weight, and the score is capped at 100", () => {
  const paths = ["package.json", "src/a.ts", ".env", "node_modules/x/index.js"];
  const result = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/a.ts": 'const apiKey = "sk-live-abcdefghijklmnopqrstuvwx";\n',
      ".env": "TOKEN=abc\n",
    },
  });
  const points = result.findings.map((finding) => finding.points);
  assert.deepEqual(points, [...points].sort((a, b) => b - a));
  assert.ok(result.score <= 100);
});

test("coverage reports what was read", () => {
  const paths = ["package.json", "src/a.ts", "test/a.test.js"];
  const result = analyse({
    meta: { truncated: true },
    paths,
    files: filesWith(paths),
  });
  assert.equal(result.coverage.sampledFiles, 3);
  assert.equal(result.coverage.treeFiles, 3);
  assert.equal(result.coverage.sourceFiles, 1);
  assert.equal(result.coverage.testFiles, 1);
  assert.equal(result.coverage.truncated, true);
});

test("gradeFor uses the documented bands", () => {
  assert.equal(gradeFor(0).label, "Clean enough");
  assert.equal(gradeFor(14.9).label, "Clean enough");
  assert.equal(gradeFor(15).label, "Ship with fixes");
  assert.equal(gradeFor(30).label, "Fix before customers");
  assert.equal(gradeFor(50).label, "Risky");
  assert.equal(gradeFor(70).label, "Do not ship this yet");
  assert.equal(gradeFor(100).label, "Do not ship this yet");
});

test("gradeFor floors tone at medium on any high-severity finding (Dot defect 5 residual)", () => {
  assert.equal(gradeFor(26).tone, "ok");
  assert.equal(gradeFor(26, []).tone, "ok");
  assert.equal(gradeFor(26, [{ severity: "low" }]).tone, "ok");
  assert.equal(gradeFor(26, [{ severity: "high" }]).tone, "medium");
  assert.equal(gradeFor(0, [{ severity: "high" }]).tone, "medium");
  // Non-ok bands unchanged by the floor.
  assert.equal(gradeFor(30, [{ severity: "high" }]).tone, "medium");
});

test("analyse tolerates missing or hostile input", () => {
  for (const input of [undefined, null, {}, { paths: null, files: null }]) {
    const result = analyse(input);
    assert.ok(Array.isArray(result.findings));
    assert.equal(result.score, 0);
  }
});

/* Regressions from independent review ------------------------------- */

test("pytest test_*.py naming counts as tests", () => {
  const paths = ["pyproject.toml", "app/main.py", "test_app.py"];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(!ids(result).includes("no-tests"));
  assert.equal(result.coverage.testFiles, 1);
  assert.equal(result.coverage.sourceFiles, 1);

  const nested = analyse({
    paths: ["app/main.py", "app/test_views.py"],
    files: filesWith(["app/main.py", "app/test_views.py"]),
  });
  assert.ok(!ids(nested).includes("no-tests"));
});

test("committed dependencies do not inflate the source count", () => {
  const paths = [
    "package.json",
    "src/a.ts",
    "test/one.test.js",
    "test/two.test.js",
    ...Array.from({ length: 30 }, (_, index) => `node_modules/pkg${index}/index.js`),
  ];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.equal(result.coverage.sourceFiles, 1);
  assert.ok(!ids(result).includes("thin-tests"));
});

test("Go vendor directories are not treated as committed build output", () => {
  const paths = ["go.mod", "main.go", "vendor/github.com/x/y.go"];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(!ids(result).includes("committed-build"));
});

test("two Bun lockfile formats count as one package manager", () => {
  const paths = ["package.json", "bun.lockb", "bun.lock"];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(!ids(result).includes("mixed-lockfiles"));
});

test("a high-severity finding cannot render an ok tone", () => {
  const paths = ["package.json", "package-lock.json", "src/config.js", "test/a.test.js"];
  const result = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/config.js": 'const apiKey = "sk-live-abcdefghijklmnopqrstuvwx";\n',
    },
  });
  assert.equal(result.grade.label, "Ship with fixes");
  assert.equal(result.grade.tone, "medium");
});

test("as any in comments, strings and JavaScript is not a TypeScript escape", () => {
  const paths = ["package.json", "test/a.test.js", "src/a.ts", "src/b.js"];
  const result = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/a.ts": '// treat it as any value\nconst s = "as any";\n',
      "src/b.js": "const x = y as any;\n",
    },
  });
  assert.ok(!ids(result).includes("type-escapes"));
});

test("a truncated tree lowers the confidence of the absence of tests", () => {
  const paths = ["package.json", "src/a.ts"];
  const result = analyse({
    meta: { truncated: true },
    paths,
    files: filesWith(paths),
  });
  const finding = result.findings.find((item) => item.id === "no-tests");
  assert.ok(finding);
  assert.equal(finding.confidence, "low");
  assert.match(finding.limitation, /truncated/i);
});

test("fixture .env files are not high-severity committed credentials", () => {
  const paths = ["package.json", "test/fixtures/.env", "test/a.test.js"];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(!ids(result).includes("committed-env"));
});

test("huge-file counts logical lines regardless of trailing newline", () => {
  const paths = ["package.json", "src/big.ts", "test/a.test.js"];
  const exact = analyse({
    paths,
    files: { ...filesWith(paths), "src/big.ts": "x\n".repeat(900) },
  });
  assert.ok(!ids(exact).includes("huge-file"));

  const over = analyse({
    paths,
    files: { ...filesWith(paths), "src/big.ts": "x\n".repeat(901) },
  });
  assert.ok(ids(over).includes("huge-file"));
});

test("parseRepo rejects owners or repos starting with a dash or dot", () => {
  assert.equal(parseRepo("-bad/repo"), null);
  assert.equal(parseRepo("owner/.hidden"), null);
});

test("type-escapes includes files with only @ts-ignore or @ts-expect-error in evidence", () => {
  const paths = ["package.json", "test/a.test.js", "src/ignore-only.ts", "src/expect-only.ts"];
  const result = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/ignore-only.ts": "// @ts-ignore\nconst a = 1;\n",
      "src/expect-only.ts": "// @ts-expect-error\nconst b = 2;\n",
    },
  });
  const finding = result.findings.find((item) => item.id === "type-escapes");
  assert.ok(finding);
  assert.deepEqual(finding.evidence, ["src/ignore-only.ts", "src/expect-only.ts"]);
});

test("strict-off parses JSONC tsconfig.json with comments and trailing commas", () => {
  const paths = ["package.json", "tsconfig.json", "test/a.test.js"];
  const off = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "tsconfig.json": `{
        // comment with https://example.com
        "compilerOptions": {
          /* block comment */
          "target": "ES2022",
          "strict": false,
        },
      }`,
    },
  });
  assert.ok(ids(off).includes("strict-off"));

  const on = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "tsconfig.json": `{
        // strict enabled
        "compilerOptions": {
          "strict": true,
        },
      }`,
    },
  });
  assert.ok(!ids(on).includes("strict-off"));
});

test("unsafe-html ignores comments and string literals", () => {
  const paths = ["package.json", "src/a.js", "test/a.test.js"];
  const safe = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/a.js": `
        // Never use eval(userInput) or el.innerHTML = userInput
        /* Also avoid dangerouslySetInnerHTML */
        const doc = "document.write('x') and new Function('a')";
        const ok = 1;
      `,
    },
  });
  assert.ok(!ids(safe).includes("unsafe-html"));
});

test("secret-pattern fullTree mode does not describe files as sampled", () => {
  const paths = ["package.json", "src/config.js", "test/a.test.js"];
  const result = analyse({
    meta: { fullTree: true },
    paths,
    files: {
      ...filesWith(paths),
      "src/config.js": 'const apiKey = "sk-live-abcdefghijklmnopqrstuvwx";\n',
    },
  });
  const finding = result.findings.find((item) => item.id === "secret-pattern");
  assert.ok(finding);
  assert.doesNotMatch(finding.checked, /\bsampled\b/i);
  assert.doesNotMatch(finding.limitation, /\bsampled\b/i);
});

test("unsafe-html ignores regex literals containing eval or innerHTML", () => {
  const paths = ["package.json", "src/scanner.js", "test/a.test.js"];
  const scannerSafe = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/scanner.js": "const p = /\\.(?:inner|outer)HTML\\s*=|\\beval\\(/g;\nexport const hit = (s) => p.test(s);\n",
    },
  });
  assert.ok(!ids(scannerSafe).includes("unsafe-html"));

  const withSink = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "src/scanner.js": "const p = /\\beval\\(/g;\nif (p.test(x)) document.body.innerHTML = x;\n",
    },
  });
  assert.ok(ids(withSink).includes("unsafe-html"));
});

test("committed-build flags platform output directories and excludes them from sourceCount", () => {
  const paths = [
    "package.json",
    "src/a.js",
    "test/a.test.js",
    ".cloudflare/output/v1/workers/default/assets/analysis.js",
  ];
  const result = analyse({ paths, files: filesWith(paths) });
  assert.ok(ids(result).includes("committed-build"));
  assert.equal(result.coverage.sourceFiles, 1);
});

test("secret-pattern ignores fixture paths and synthetic test/mock secret assignments in test files", () => {
  const paths = [
    "package.json",
    "src/a.js",
    "test/webhook.test.js",
    "test/fixtures/messy-repo/config.js",
  ];
  const result = analyse({
    paths,
    files: {
      ...filesWith(paths),
      "test/webhook.test.js": 'const SECRET = "whsec_test_secret";\nconst TOKEN = "dummy-token-value-1234";\n',
      "test/fixtures/messy-repo/config.js": 'export const KEY = "sk-live-abcdefghijklmnopqrstuvwx";\n',
    },
  });
  assert.ok(!ids(result).includes("secret-pattern"));
});
