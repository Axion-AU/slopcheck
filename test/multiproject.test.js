import { test } from "node:test";
import assert from "node:assert/strict";

import { createApp, createScheduledHandler } from "../src/worker.js";
import { classifyRepository } from "../src/engine/classify.js";
import { DIMENSIONS, SCANNER_STATUS, CLASSIFICATIONS, makeEvidenceItem } from "../src/engine/schema.js";
import { triageAssessment } from "../src/engine/triage.js";
import { checkoutEvent, makeEnv, makeFetch, stripeHeader, webhookRequest } from "./helpers.js";
import { MemoryBucket } from "./helpers.js";
import { makeZip } from "./zip.test.js";

const SECRET = "whsec_test_secret";
const NOW = new Date("2026-12-06T20:00:00.000Z");
const RUNNER = "runner_token_multi";

function twoProjectZip() {
  return makeZip([
    { name: "frontend/package.json", data: '{"name":"violet-frontend","private":true}' },
    { name: "frontend/tsconfig.json", data: '{"compilerOptions":{"strict":false}}' },
    { name: "frontend/src/App.tsx", data: "export const App = () => null;\n" },
    { name: "frontend/src/shared/money.ts", data: "export const money = (n) => n.toFixed(2);\n// pad ".padEnd(150, "x") },
    { name: "backend/package.json", data: '{"name":"violet-backend","private":true}' },
    { name: "backend/src/server.ts", data: "export const start = () => null;\n" },
    { name: "backend/src/shared/money.ts", data: "export const money = (n) => n.toFixed(2);\n// pad ".padEnd(150, "x") },
    { name: "../evil.txt", data: "should never be read" },
  ]);
}

function multiprojectEnv() {
  const bucket = new MemoryBucket();
  bucket.list = async ({ prefix = "" } = {}) => ({
    objects: [...bucket.objects.keys()]
      .filter((k) => k.startsWith(prefix))
      .sort()
      .map((key) => ({ key })),
    truncated: false,
  });
  return makeEnv({
    ANALYSIS_MODE: "async",
    SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
    CHECKOUT_LIVEMODE: "false",
    RUNNER_AUTH_TOKEN: RUNNER,
    REPORT_BUCKET: bucket,
    DELIVERY_DELAY_MIN_MINUTES: "30",
    DELIVERY_DELAY_MAX_MINUTES: "90",
  });
}

function assessmentFor(tree) {
  const profile = classifyRepository(tree);
  const scannerRuns = [{ tool: "gitleaks", version: "8.30.1", status: SCANNER_STATUS.OK, findingsCount: 0 }];
  const ev = makeEvidenceItem({
    tool: { name: "engineering-audit", version: "4.0.0" },
    ruleId: "duplicated-client-helper",
    dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
    path: "frontend/src/shared/money.ts",
    startLine: 1,
    classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
    severity: "medium",
    title: "The same money formatting helper exists in both projects",
    summary: "frontend/src/shared/money.ts and backend/src/shared/money.ts have identical contents.",
  });
  const triaged = triageAssessment({ profile, scannerRuns, rawEvidence: [ev] });
  return { version: "4.0.0", commitSha: "c".repeat(64), profile, scannerRuns, triaged };
}

test("a ZIP with two projects is uploaded, assessed as one report, and the source is deleted", async () => {
  const env = multiprojectEnv();
  const bucket = env.REPORT_BUCKET;
  const { fetch: fetchImpl, calls } = makeFetch();
  let now = NOW;
  const app = createApp({ fetchImpl, now: () => now, logger: { info() {}, warn() {}, error() {} } });
  const cron = createScheduledHandler({ fetchImpl, now: () => now, logger: { info() {}, warn() {}, error() {} } });

  // 1. Upload the archive the way the page would.
  const upload = await app(
    new Request("https://slopcheck.test/upload", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: twoProjectZip(),
    }),
    env
  );
  assert.equal(upload.status, 200);
  const uploaded = await upload.json();
  assert.equal(uploaded.projects.length, 2);
  assert.deepEqual(uploaded.projects.map((p) => p.name), ["backend", "frontend"]);
  assert.ok(uploaded.uploadId);
  assert.ok(bucket.objects.has(`uploads/${uploaded.uploadId}.zip`), "archive is held only until the runner reads it");

  // 2. Checkout references the upload instead of a repository URL.
  const event = checkoutEvent({ repo: `zip:${uploaded.uploadId}` });
  delete event.data.object.custom_fields;
  event.data.object.client_reference_id = `zip:${uploaded.uploadId}`;
  const payload = JSON.stringify(event);
  const ts = Math.floor(NOW.getTime() / 1000);
  const header = await stripeHeader(payload, SECRET, ts);

  const webhook = await app(webhookRequest(payload, header), env);
  assert.equal(webhook.status, 200);
  const order = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(order.status, "queued");
  assert.deepEqual(order.source, { kind: "zip", uploadId: uploaded.uploadId });

  // 3. Runner claims the job and reads the archive from the Worker.
  const claim = await app(
    new Request("https://slopcheck.test/internal/jobs/claim", {
      method: "POST",
      headers: { authorization: `Bearer ${RUNNER}`, "content-type": "application/json" },
      body: JSON.stringify({ workerId: "w1", supportedProfiles: ["standard-79"] }),
    }),
    env
  );
  const claimed = await claim.json();
  assert.equal(claimed.job.source.kind, "zip");

  const sourceRes = await app(
    new Request(`https://slopcheck.test/internal/source/${uploaded.uploadId}`, {
      headers: { authorization: `Bearer ${RUNNER}` },
    }),
    env
  );
  assert.equal(sourceRes.status, 200);
  assert.equal(sourceRes.headers.get("content-type"), "application/zip");
  assert.ok((await sourceRes.arrayBuffer()).byteLength > 100);

  // An unauthenticated read is refused.
  const denied = await app(new Request(`https://slopcheck.test/internal/source/${uploaded.uploadId}`), env);
  assert.equal(denied.status, 401);

  // 4. The runner posts the combined assessment back with project provenance.
  const composedTree = {
    paths: [
      "backend/package.json",
      "backend/src/server.ts",
      "backend/src/shared/money.ts",
      "frontend/package.json",
      "frontend/src/App.tsx",
      "frontend/src/shared/money.ts",
      "frontend/tsconfig.json",
    ],
    files: {
      "backend/package.json": '{"name":"violet-backend","private":true}',
      "backend/src/server.ts": "export const start = () => null;\n",
      "backend/src/shared/money.ts": "export const money = (n) => n.toFixed(2);\n",
      "frontend/package.json": '{"name":"violet-frontend","private":true}',
      "frontend/src/App.tsx": "export const App = () => null;\n",
      "frontend/src/shared/money.ts": "export const money = (n) => n.toFixed(2);\n",
      "frontend/tsconfig.json": '{"compilerOptions":{"strict":false}}',
    },
  };
  const assessment = assessmentFor(composedTree);
  const projects = [
    { name: "backend", declaredName: "violet-backend", analysedFiles: 3, sourceFiles: 2 },
    { name: "frontend", declaredName: "violet-frontend", analysedFiles: 4, sourceFiles: 2 },
  ];
  const duplicates = [
    {
      projects: ["backend", "frontend"],
      copies: [
        { project: "backend", path: "src/shared/money.ts" },
        { project: "frontend", path: "src/shared/money.ts" },
      ],
    },
  ];

  const complete = await app(
    new Request("https://slopcheck.test/internal/jobs/cs_test_1/complete", {
      method: "POST",
      headers: { authorization: `Bearer ${RUNNER}`, "content-type": "application/json" },
      body: JSON.stringify({
        workerId: "w1",
        assessment,
        projects,
        duplicates,
        tree: { paths: composedTree.paths, treeFiles: 7, analysedFiles: 7, snapshot: { kind: "uploaded ZIP", sha256: "c".repeat(64) } },
      }),
    }),
    env
  );
  assert.equal(complete.status, 200);

  const afterComplete = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(afterComplete.status, "ready_for_delivery");

  // 5. Source retention: the archive is deleted once the runner is done.
  const consume = await app(
    new Request(`https://slopcheck.test/internal/source/${uploaded.uploadId}/consumed`, {
      method: "POST",
      headers: { authorization: `Bearer ${RUNNER}`, "content-type": "application/json" },
      body: JSON.stringify({ workerId: "w1" }),
    }),
    env
  );
  assert.equal(consume.status, 200);
  assert.equal(bucket.objects.has(`uploads/${uploaded.uploadId}.zip`), false, "no source snapshot is retained");

  // 6. Delivery lands on schedule with the combined report attached.
  now = new Date(Date.parse(afterComplete.scheduledDeliveryAt) + 1000);
  await cron({}, env);
  const delivered = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
  assert.equal(delivered.status, "delivered");

  const email = calls.filter((c) => c.url === "https://api.resend.com/emails" && /assessment/i.test(c.json?.subject || "")).pop();
  assert.ok(email, "the report email was sent");

  const pdf = new Uint8Array(await (await bucket.get("reports/cs_test_1.pdf")).arrayBuffer());
  assert.equal(new TextDecoder("latin1").decode(pdf.subarray(0, 8)), "%PDF-1.4");

  const evidence = JSON.parse(await (await bucket.get("evidence/cs_test_1.json")).text());
  assert.equal(evidence.meta.projectCount, 2);
  assert.deepEqual(evidence.meta.projects.map((p) => p.name), ["backend", "frontend"]);
  assert.equal(evidence.crossProject.duplicates.length, 1);
  assert.match(evidence.crossProject.summary.notes.join(" "), /competing sources of truth|identical contents/);
});

test("an unreadable ZIP is refused at upload with a clear message and stores nothing", async () => {
  const env = multiprojectEnv();
  const { fetch: fetchImpl } = makeFetch();
  const app = createApp({ fetchImpl, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });

  const res = await app(
    new Request("https://slopcheck.test/upload", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: new Uint8Array([1, 2, 3, 4, 5]),
    }),
    env
  );
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not a ZIP archive/);
  assert.equal([...env.REPORT_BUCKET.objects.keys()].filter((k) => k.startsWith("uploads/")).length, 0);
});

test("a non-ZIP content type is refused before the body is read", async () => {
  const env = multiprojectEnv();
  const { fetch: fetchImpl } = makeFetch();
  const app = createApp({ fetchImpl, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });
  const res = await app(
    new Request("https://slopcheck.test/upload", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hello",
    }),
    env
  );
  assert.equal(res.status, 415);
});
