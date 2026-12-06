import test from "node:test";
import assert from "node:assert/strict";
import {
  composeProjectTree,
  findCrossProjectDuplicates,
  parseSourceRequest,
  sanitiseProjectName,
  splitZipProjects,
} from "../src/repo/sources.js";

const treeFor = (files) => ({
  paths: Object.keys(files),
  files,
  treeFiles: Object.keys(files).length,
  bytesRead: Object.values(files).join("").length,
});

test("parseSourceRequest reads one repository, several repositories, and an upload", () => {
  assert.deepEqual(parseSourceRequest("https://github.com/Axion-AU/slopcheck"), {
    kind: "repositories",
    repos: [{ owner: "Axion-AU", repo: "slopcheck" }],
  });
  const two = parseSourceRequest("https://github.com/org/one,\nhttps://github.com/org/two");
  assert.equal(two.kind, "repositories");
  assert.deepEqual(two.repos, [
    { owner: "org", repo: "one" },
    { owner: "org", repo: "two" },
  ]);
  assert.deepEqual(parseSourceRequest("zip:AbCdEf123456789a"), { kind: "zip", uploadId: "AbCdEf123456789a" });
  assert.equal(parseSourceRequest(""), null);
  assert.equal(parseSourceRequest("not a repo"), null);
});

test("parseSourceRequest de-duplicates and reports the invalid entry", () => {
  const dupes = parseSourceRequest("org/one, org/one");
  assert.equal(dupes.repos.length, 1);
  const mixed = parseSourceRequest("org/one, nonsense value");
  assert.equal(mixed.kind, "invalid");
  assert.match(mixed.reason, /nonsense value/);
});

test("splitZipProjects separates top-level folders and keeps loose files", () => {
  const projects = splitZipProjects(
    treeFor({
      "frontend/package.json": '{"name":"frontend"}',
      "frontend/src/app.tsx": "export default 1;",
      "backend/package.json": '{"name":"backend"}',
      "backend/src/server.ts": "export default 2;",
      "README.md": "# both",
    })
  );
  assert.deepEqual(projects.map((p) => p.name), ["backend", "frontend"]);
  assert.deepEqual(Object.keys(projects[0].tree.files).sort(), ["package.json", "src/server.ts"]);
  assert.ok(projects.some((p) => p.tree.files["README.md"] === "# both"));
});

test("composeProjectTree namespaces every path so findings keep their project", () => {
  const frontend = treeFor({
    "package.json": '{"name":"frontend-app"}',
    "src/app.tsx": "export const a = 1;\nexport const b = 2;",
  });
  const backend = treeFor({
    "package.json": '{"name":"backend-api"}',
    "src/server.ts": "export const c = 3;\nexport const d = 4;",
  });

  const composed = composeProjectTree([
    { name: "frontend", tree: frontend },
    { name: "backend", tree: backend },
  ]);

  assert.ok(composed.tree.paths.includes("frontend/src/app.tsx"));
  assert.ok(composed.tree.paths.includes("backend/src/server.ts"));
  assert.equal(composed.tree.multiProject, true);
  assert.equal(composed.projects.length, 2);
  assert.equal(composed.projects.find((p) => p.name === "frontend").declaredName, "frontend-app");
});

test("composeProjectTree does not strip a shared source directory", () => {
  const a = treeFor({ "src/a.ts": "export const a = 1;" });
  const b = treeFor({ "src/b.ts": "export const b = 2;" });
  const composed = composeProjectTree([
    { name: "one", tree: a },
    { name: "two", tree: b },
  ]);
  assert.ok(composed.tree.paths.includes("one/src/a.ts"));
  assert.ok(composed.tree.paths.includes("two/src/b.ts"));
});

test("findCrossProjectDuplicates reports the same file content in both projects", () => {
  const shared = "export const money = (n) => n.toFixed(2);\n// shared helper ".padEnd(160, "x");
  const a = treeFor({ "src/money.ts": shared, "src/a.ts": "export const a = 1;" });
  const b = treeFor({ "src/money.ts": shared, "src/b.ts": "export const b = 2;" });
  const composed = composeProjectTree([
    { name: "one", tree: a },
    { name: "two", tree: b },
  ]);
  assert.equal(composed.duplicates.length, 1);
  assert.deepEqual(composed.duplicates[0].projects, ["one", "two"]);
  assert.ok(composed.duplicates[0].copies.some((c) => c.path === "src/money.ts"));
});

test("composeProjectTree makes duplicate project names unique", () => {
  const t = treeFor({ "a.ts": "export {};" });
  const composed = composeProjectTree([
    { name: "app", tree: t },
    { name: "app", tree: t },
  ]);
  assert.deepEqual(composed.projects.map((p) => p.name), ["app", "app-2"]);
});

test("sanitiseProjectName keeps a safe, short label", () => {
  assert.equal(sanitiseProjectName("My App (v2).zip"), "My-App-v2");
  assert.equal(sanitiseProjectName(""), "project");
});
