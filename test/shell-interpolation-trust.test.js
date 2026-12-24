import { test } from "node:test";
import assert from "node:assert/strict";

import { classifyRepository } from "../src/engine/classify.js";
import { CLASSIFICATIONS } from "../src/engine/schema.js";
import { runDeepPatternsScanner } from "../src/engine/scanners/deep-patterns.js";
import { extractTemplateExpressions, hasNumericGuard } from "../src/engine/scanners/shell-interpolation.js";
import { runJsTsSemanticScanner } from "../src/engine/semantic/js-ts-ast.js";

function makeTree(files) {
  return { paths: Object.keys(files), files };
}

function runBoth(tree) {
  const profile = classifyRepository(tree);
  const ast = runJsTsSemanticScanner({ tree, profile });
  const deep = runDeepPatternsScanner({ tree, profile, manifestOnly: false });
  return { ast, deep };
}

const safeFixture = `
import { execSync } from "child_process";
import * as crypto from "crypto";
import { tmpdir } from "os";

const commandLabel = "ping";

function getConnectionInfo(projectDir: string): { type: string; path: string } {
  const resolvedPath = projectDir;
  const hash = crypto.createHash("md5").update(resolvedPath).digest("hex").substring(0, 8);
  return { type: "unix", path: \`\${tmpdir()}/tldr-\${hash}.sock\` };
}

function getPpid(pid: number): number | null {
  if (!Number.isInteger(pid) || pid < 1) return null;
  const result = execSync(\`ps -o ppid= -p \${pid}\`, { encoding: "utf-8" });
  return parseInt(result.trim(), 10);
}

export function ping(projectDir: string, pid: number) {
  const connInfo = getConnectionInfo(projectDir);
  execSync(\`nc -U "\${connInfo.path}"\`, { encoding: "utf-8" });
  execSync(\`echo \${commandLabel}\`, { encoding: "utf-8" });
  return getPpid(pid);
}
`;

const unsafeFixture = `
import { execSync } from "child_process";

export function cloneRepository(repoUrl: string, dest: string) {
  return execSync(\`git clone --depth 1 \${repoUrl} \${dest}\`, { encoding: "utf8" });
}

export function run(request: any) {
  const branch = request.query.branch;
  return execSync(\`git fetch origin \${branch}\`, { encoding: "utf8" });
}

export function fromArgv() {
  return execSync(\`echo \${process.argv[2]}\`, { encoding: "utf8" });
}
`;

test("shell interpolation backed only by literals, constants, hash digests and numeric guards is inferred risk, not a confirmed defect", () => {
  const tree = makeTree({ "package.json": '{"name":"safe-shell","type":"module"}', "src/daemon.ts": safeFixture });
  const { ast, deep } = runBoth(tree);

  const astFindings = ast.evidence.filter((e) => e.ruleId === "shell-command-injection");
  assert.ok(astFindings.length >= 2, `expected AST shell findings, got ${astFindings.length}`);
  for (const finding of astFindings) {
    assert.equal(finding.classification, CLASSIFICATIONS.INFERRED_RISK, `AST finding should be inferred risk: ${finding.summary}`);
    assert.notEqual(finding.severity, "high", "program-derived interpolation must not be high severity");
    assert.match(finding.summary, /hash-derived|numeric-validated|literal|constant/);
  }

  const deepFindings = deep.evidence.filter((e) => e.ruleId === "shell-command-injection");
  assert.ok(deepFindings.length >= 1, `expected deep-patterns shell findings, got ${deepFindings.length}`);
  for (const finding of deepFindings) {
    assert.equal(finding.classification, CLASSIFICATIONS.INFERRED_RISK, `deep-patterns finding should be inferred risk: ${finding.summary}`);
    assert.notEqual(finding.severity, "high", "program-derived interpolation must not be high severity");
    assert.match(finding.summary, /hash-derived|numeric-validated|literal|constant/);
  }
});

test("shell interpolation reachable from request input, function parameters or process.argv stays a confirmed high-severity defect", () => {
  const tree = makeTree({ "package.json": '{"name":"unsafe-shell","type":"module"}', "src/clone.ts": unsafeFixture });
  const profile = classifyRepository(tree);
  const ast = runJsTsSemanticScanner({ tree, profile });
  const astFindings = ast.evidence.filter((e) => e.ruleId === "shell-command-injection");
  assert.equal(astFindings.length, 3, `expected one AST finding per unsafe call, got ${astFindings.length}`);
  for (const finding of astFindings) {
    assert.equal(finding.classification, CLASSIFICATIONS.CONFIRMED_DEFECT, `expected confirmed defect: ${finding.summary}`);
    assert.equal(finding.severity, "high");
  }

  // The regex deep-patterns scanner records at most one finding per file; it must stay confirmed.
  const deep = runDeepPatternsScanner({ tree, profile, manifestOnly: false });
  const deepFindings = deep.evidence.filter((e) => e.ruleId === "shell-command-injection");
  assert.equal(deepFindings.length, 1);
  assert.equal(deepFindings[0].classification, CLASSIFICATIONS.CONFIRMED_DEFECT);
  assert.equal(deepFindings[0].severity, "high");
});

test("shadowed parameters, nested helpers, multiline concatenation and bare isNaN guards stay confirmed", () => {
  const fixture = `
import { execSync } from "child_process";
const branch = "main";
const value = "main";
function destructured({ branch }: { branch: string }) {
  return execSync(\`git fetch origin \${branch}\`);
}
class Runner {
  run(value: string) {
    return execSync(\`echo \${value}\`);
  }
}
function nested(req: any) {
  const target = req.query.target;
  function helper() { const target = "safe"; return target; }
  execSync(\`echo \${target}\`);
  return helper();
}
function multiline(req: any) {
  const suffix = "a"
    + req.query.suffix;
  return execSync(\`echo \${suffix}\`);
}
function numeric(req: any) {
  const page = req.query.page;
  if (isNaN(page)) return;
  return execSync(\`echo \${page}\`);
}
`;
  const tree = makeTree({ "package.json": '{"name":"shadowed-shell","type":"module"}', "src/shadow.ts": fixture });
  const profile = classifyRepository(tree);
  const ast = runJsTsSemanticScanner({ tree, profile });
  const deep = runDeepPatternsScanner({ tree, profile, manifestOnly: false });
  for (const result of [ast, deep]) {
    const findings = result.evidence.filter((e) => e.ruleId === "shell-command-injection");
    assert.ok(findings.length >= 1);
    for (const finding of findings) {
      assert.equal(finding.classification, CLASSIFICATIONS.CONFIRMED_DEFECT, `expected confirmed defect: ${finding.summary}`);
      assert.equal(finding.severity, "high");
    }
  }
});

test("repeated safe interpolation stays inferred and nested-brace expressions are not dropped", () => {
  const repeated = `
import { execSync } from "child_process";
import crypto from "crypto";
function run() {
  const hash = crypto.createHash("md5").update("x").digest("hex");
  return execSync(\`echo \${hash} \${hash}\`);
}
`;
  const repeatedTree = makeTree({ "package.json": '{"name":"repeated-shell","type":"module"}', "src/run.ts": repeated });
  const repeatedResult = runBoth(repeatedTree);
  for (const result of [repeatedResult.ast, repeatedResult.deep]) {
    const findings = result.evidence.filter((e) => e.ruleId === "shell-command-injection");
    assert.ok(findings.length >= 1);
    for (const finding of findings) {
      assert.equal(finding.classification, CLASSIFICATIONS.INFERRED_RISK, finding.summary);
      assert.notEqual(finding.severity, "high");
    }
  }

  const nestedBraces = `
import { execSync } from "child_process";
import crypto from "crypto";
function run() {
  const hash = crypto.createHash("md5").update("x").digest("hex");
  return execSync(\`echo \${hash} \${JSON.stringify({ a: 1 })}\`);
}
`;
  const nestedTree = makeTree({ "package.json": '{"name":"nested-shell","type":"module"}', "src/run.ts": nestedBraces });
  const nestedResult = runBoth(nestedTree);
  for (const result of [nestedResult.ast, nestedResult.deep]) {
    const findings = result.evidence.filter((e) => e.ruleId === "shell-command-injection");
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((finding) => finding.classification === CLASSIFICATIONS.CONFIRMED_DEFECT && finding.severity === "high"));
  }
});

test("guards must dominate the command and adversarial shadowing, destructuring, generics, comments and mutation stay confirmed", () => {
  const fixture = `
import { execSync } from "child_process";
import crypto from "crypto";
export function guardAfter(pid: number) {
  execSync(\`ps -p \${pid}\`);
  if (!Number.isInteger(pid)) return;
}
export function guardAnd(cond: boolean, pid: number) {
  if (cond && !Number.isInteger(pid)) return;
  execSync(\`ps -p \${pid}\`);
}
export function destructuredLocal(req: any) {
  const { branch } = req.query;
  execSync(\`git fetch \${branch}\`);
}
export class Runner {
  constructor(private branch: string) {
    execSync(\`git fetch \${branch}\`);
  }
}
export function generic<T>(value: T) {
  execSync(\`echo \${value}\`);
}
export function shadowHash(req: any) {
  function sha256(input: string) { return input; }
  const digest = sha256(req.query.x);
  execSync(\`echo \${digest}\`);
}
export function shadowTmp() {
  function tmpdir() { return "/; id"; }
  execSync(\`echo \${tmpdir()}\`);
}
export function shadowParse(req: any) {
  function parseInt(input: string) { return input; }
  const n = parseInt(req.query.x);
  execSync(\`echo \${n}\`);
}
export function commentTemplate(req: any) {
  const hash = crypto.createHash("md5").update("x").digest("hex");
  const branch = req.query.branch;
  execSync(\`echo \${hash /* } */ + branch}\`);
}
export function mutated(req: any) {
  const local = { path: "safe" };
  local.path = req.query.path;
  execSync(\`echo \${local.path}\`);
}
`;
  const tree = makeTree({ "package.json": '{"name":"adversarial-shell","type":"module"}', "src/adversarial.ts": fixture });
  const profile = classifyRepository(tree);
  const ast = runJsTsSemanticScanner({ tree, profile });
  const deep = runDeepPatternsScanner({ tree, profile, manifestOnly: false });
  for (const result of [ast, deep]) {
    const findings = result.evidence.filter((e) => e.ruleId === "shell-command-injection");
    assert.ok(findings.length >= 1);
    for (const finding of findings) {
      assert.equal(finding.classification, CLASSIFICATIONS.CONFIRMED_DEFECT, `expected confirmed defect: ${finding.summary}`);
      assert.equal(finding.severity, "high");
    }
  }
});

test("template extraction keeps balanced nested-brace expressions and unencoded digests are not hash-trusted", () => {
  const nested = extractTemplateExpressions("echo ${JSON.stringify({ a: 1 })} ${hash}");
  assert.deepEqual(nested, ["JSON.stringify({ a: 1 })", "hash"]);
  assert.deepEqual(extractTemplateExpressions("echo ${hash /* } */ + branch}"), ["hash /* } */ + branch"]);

  assert.equal(hasNumericGuard("pid", "if (!Number.isInteger(pid)) return;"), true);
  assert.equal(hasNumericGuard("pid", "if (cond && !Number.isInteger(pid)) return;"), false);
  const guardAfterSource = "execSync(`${pid}`); if (!Number.isInteger(pid)) return;";
  assert.equal(hasNumericGuard("pid", guardAfterSource, guardAfterSource.indexOf("execSync")), false);
  assert.equal(hasNumericGuard("pid", guardAfterSource), true);

  const unencoded = `
import { execSync } from "child_process";
import crypto from "crypto";
function run(x: string) {
  const hash = crypto.createHash("md5").update(x).digest();
  return execSync(\`echo \${hash}\`);
}
`;
  const tree = makeTree({ "package.json": '{"name":"buffer-shell","type":"module"}', "src/run.ts": unencoded });
  const { ast, deep } = runBoth(tree);
  for (const result of [ast, deep]) {
    const findings = result.evidence.filter((e) => e.ruleId === "shell-command-injection");
    assert.ok(findings.length >= 1);
    for (const finding of findings) {
      assert.equal(finding.classification, CLASSIFICATIONS.CONFIRMED_DEFECT, finding.summary);
      assert.equal(finding.severity, "high");
    }
  }
});

test("one untrusted interpolation in a mixed command keeps the command confirmed", () => {
  const fixture = `
import { execSync } from "child_process";
function build(repoUrl: string) {
  const hash = "abc12345";
  execSync(\`echo \${hash}\`, { encoding: "utf8" });
  return execSync(\`git clone \${repoUrl} /tmp/\${hash}\`, { encoding: "utf8" });
}
`;
  const tree = makeTree({ "package.json": '{"name":"mixed-shell","type":"module"}', "src/build.ts": fixture });
  const { ast, deep } = runBoth(tree);
  for (const result of [ast, deep]) {
    const findings = result.evidence.filter((e) => e.ruleId === "shell-command-injection");
    assert.ok(findings.length >= 1);
    assert.ok(
      findings.some((finding) => finding.classification === CLASSIFICATIONS.CONFIRMED_DEFECT && finding.severity === "high"),
      "the untrusted interpolation must be reported as a confirmed high-severity defect"
    );
  }
});
