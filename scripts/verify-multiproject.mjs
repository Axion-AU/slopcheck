/* Offline proof that the paid multi-project path ships a real PDF.
 *
 * Drives the Worker exactly as production does — upload, checkout webhook,
 * runner claim, source fetch, assessment completion, scheduled delivery — with
 * mocked network and an in-memory bucket, then writes the delivered PDF to
 * .tmp/ so a person can open it. Exits non-zero if any step is wrong.
 */

import { mkdir, writeFile } from "node:fs/promises";

import { createApp, createScheduledHandler } from "../src/worker.js";
import { classifyRepository } from "../src/engine/classify.js";
import { DIMENSIONS, SCANNER_STATUS, CLASSIFICATIONS, makeEvidenceItem } from "../src/engine/schema.js";
import { triageAssessment } from "../src/engine/triage.js";
import { checkoutEvent, makeEnv, makeFetch, stripeHeader, webhookRequest, MemoryBucket } from "../test/helpers.js";
import { makeZip } from "../test/zip.test.js";

const NOW = new Date("2026-12-06T20:00:00.000Z");
const RUNNER = "verify_runner_token";

const sharedHelper = "export const money = (n) => n.toFixed(2);\n// shared helper ".padEnd(180, "x");

const archive = makeZip([
  { name: "violet-portal/package.json", data: '{"name":"violet-portal","private":true}' },
  { name: "violet-portal/tsconfig.json", data: '{"compilerOptions":{"strict":false}}' },
  { name: "violet-portal/src/App.tsx", data: "export const App = () => null;\n" },
  { name: "violet-portal/src/lib/money.ts", data: sharedHelper },
  { name: "violet-portal/src/lib/supabase.ts", data: "export const client = null;\n" },
  { name: "violet-dashboard/package.json", data: '{"name":"violet-dashboard","private":true}' },
  { name: "violet-dashboard/src/main.ts", data: "export const boot = () => null;\n" },
  { name: "violet-dashboard/src/lib/money.ts", data: sharedHelper },
  { name: "violet-dashboard/src/lib/supabase.ts", data: "export const client = null;\n" },
]);

const bucket = new MemoryBucket();
bucket.list = async ({ prefix = "" } = {}) => ({
  objects: [...bucket.objects.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })),
  truncated: false,
});
const env = makeEnv({
  ANALYSIS_MODE: "async",
  SLOPCHECK_PAYMENT_LINK_ID: "plink_sandbox",
  CHECKOUT_LIVEMODE: "false",
  RUNNER_AUTH_TOKEN: RUNNER,
  REPORT_BUCKET: bucket,
  DELIVERY_DELAY_MIN_MINUTES: "30",
  DELIVERY_DELAY_MAX_MINUTES: "90",
});

let now = NOW;
const quiet = { info() {}, warn() {}, error() {} };
const { fetch: fetchImpl } = makeFetch();
const app = createApp({ fetchImpl, now: () => now, logger: quiet });
const cron = createScheduledHandler({ fetchImpl, now: () => now, logger: quiet });

const upload = await app(
  new Request("https://slopcheck.test/upload", {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: archive,
  }),
  env
);
const uploaded = await upload.json();
if (upload.status !== 200) throw new Error(`upload failed: ${JSON.stringify(uploaded)}`);
console.log("upload:", upload.status, uploaded.projects.map((p) => `${p.name}(${p.readable}/${p.files})`).join(", "));

const event = checkoutEvent({ repo: `zip:${uploaded.uploadId}` });
delete event.data.object.custom_fields;
event.data.object.client_reference_id = `zip:${uploaded.uploadId}`;
const payload = JSON.stringify(event);
const header = await stripeHeader(payload, env.STRIPE_WEBHOOK_SECRET, Math.floor(NOW.getTime() / 1000));
const webhook = await app(webhookRequest(payload, header), env);
console.log("webhook:", webhook.status, JSON.stringify(await webhook.json()));

await app(
  new Request("https://slopcheck.test/internal/jobs/claim", {
    method: "POST",
    headers: { authorization: `Bearer ${RUNNER}`, "content-type": "application/json" },
    body: JSON.stringify({ workerId: "verify-1", supportedProfiles: ["standard-79"] }),
  }),
  env
);

const sourceRes = await app(
  new Request(`https://slopcheck.test/internal/source/${uploaded.uploadId}`, {
    headers: { authorization: `Bearer ${RUNNER}` },
  }),
  env
);
const fetched = new Uint8Array(await sourceRes.arrayBuffer());
console.log("source fetch:", sourceRes.status, `${fetched.byteLength} bytes`);

const tree = {
  paths: [
    "violet-dashboard/package.json",
    "violet-dashboard/src/lib/money.ts",
    "violet-dashboard/src/lib/supabase.ts",
    "violet-dashboard/src/main.ts",
    "violet-portal/package.json",
    "violet-portal/src/App.tsx",
    "violet-portal/src/lib/money.ts",
    "violet-portal/src/lib/supabase.ts",
    "violet-portal/tsconfig.json",
  ],
  files: {
    "violet-dashboard/package.json": '{"name":"violet-dashboard","private":true}',
    "violet-dashboard/src/lib/money.ts": sharedHelper,
    "violet-dashboard/src/lib/supabase.ts": "export const client = null;\n",
    "violet-dashboard/src/main.ts": "export const boot = () => null;\n",
    "violet-portal/package.json": '{"name":"violet-portal","private":true}',
    "violet-portal/src/App.tsx": "export const App = () => null;\n",
    "violet-portal/src/lib/money.ts": sharedHelper,
    "violet-portal/src/lib/supabase.ts": "export const client = null;\n",
    "violet-portal/tsconfig.json": '{"compilerOptions":{"strict":false}}',
  },
};

const profile = classifyRepository(tree);
const evidence = makeEvidenceItem({
  tool: { name: "engineering-audit", version: "4.0.0" },
  ruleId: "duplicated-supabase-client",
  dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
  path: "violet-portal/src/lib/supabase.ts",
  startLine: 1,
  classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
  severity: "medium",
  title: "Two projects each declare their own Supabase client",
  summary: "violet-portal/src/lib/supabase.ts and violet-dashboard/src/lib/supabase.ts define the same client independently.",
});
const assessment = {
  version: "4.0.0",
  commitSha: "d".repeat(64),
  profile,
  scannerRuns: [{ tool: "gitleaks", version: "8.30.1", status: SCANNER_STATUS.OK, findingsCount: 0 }],
  triaged: triageAssessment({ profile, scannerRuns: [ { tool: "gitleaks", version: "8.30.1", status: SCANNER_STATUS.OK, findingsCount: 0 } ], rawEvidence: [evidence] }),
};

const complete = await app(
  new Request("https://slopcheck.test/internal/jobs/cs_test_1/complete", {
    method: "POST",
    headers: { authorization: `Bearer ${RUNNER}`, "content-type": "application/json" },
    body: JSON.stringify({
      workerId: "verify-1",
      assessment,
      projects: [
        { name: "violet-dashboard", declaredName: "violet-dashboard", analysedFiles: 4, sourceFiles: 2 },
        { name: "violet-portal", declaredName: "violet-portal", analysedFiles: 5, sourceFiles: 2 },
      ],
      duplicates: [
        {
          projects: ["violet-dashboard", "violet-portal"],
          copies: [
            { project: "violet-dashboard", path: "src/lib/money.ts" },
            { project: "violet-portal", path: "src/lib/money.ts" },
          ],
        },
      ],
      tree: { paths: tree.paths, treeFiles: 9, analysedFiles: 9, snapshot: { kind: "uploaded ZIP", sha256: "d".repeat(64) } },
    }),
  }),
  env
);
console.log("complete:", complete.status);

const order = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());
now = new Date(Date.parse(order.scheduledDeliveryAt) + 1000);
await cron({}, env);
const delivered = JSON.parse(await (await bucket.get("orders/cs_test_1.json")).text());

const pdf = new Uint8Array(await (await bucket.get("reports/cs_test_1.pdf")).arrayBuffer());
await mkdir(".tmp", { recursive: true });
await writeFile(".tmp/multiproject-report.pdf", pdf);
await writeFile(".tmp/multiproject-evidence.json", await (await bucket.get("evidence/cs_test_1.json")).text());

// Text is drawn as <hex> Tj in latin1, and content streams are uncompressed,
// so the words are recoverable without a font CMap.
const text = new TextDecoder("latin1").decode(pdf);
const body = [...text.matchAll(/<([0-9a-fA-F]+)>\s*Tj/g)]
  .map((match) => Buffer.from(match[1], "hex").toString("latin1"))
  .join(" ");
const checks = {
  delivered: delivered.status === "delivered",
  sourceDeleted: !bucket.objects.has(`uploads/${uploaded.uploadId}.zip`),
  pdfValid: text.slice(0, 8) === "%PDF-1.4",
  pdfMentionsProjects: /Projects in this assessment/.test(body),
  pdfMentionsSharing: /What the projects share/.test(body),
  pdfMentionsBoundary: /not a security audit|heuristic review/.test(body),
  pdfBytes: pdf.length,
};
console.log(JSON.stringify(checks, null, 2));
const failed = Object.entries(checks).filter(([key, value]) => key !== "pdfBytes" && value !== true);
if (failed.length) {
  console.error("FAILED:", failed.map(([key]) => key).join(", "));
  process.exit(1);
}
console.log("OK — .tmp/multiproject-report.pdf");
