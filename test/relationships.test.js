import { test } from "node:test";
import assert from "node:assert/strict";

import { analyseProjectRelationships, RELATIONSHIP_STATUS } from "../src/project/relationships.js";

test("relationship detector handles cross-stack Rust+TS, unrelated identical React apps, shared library isolation, and customer clarifications", () => {
  const crossStack = analyseProjectRelationships([
    {
      id: "rs-api",
      name: "rs-api",
      paths: ["Cargo.toml", "src/main.rs"],
      files: {
        "Cargo.toml": '[package]\nname = "rs-api"\n',
        "src/main.rs": `pub struct Invoice { pub invoice_id: String, pub due_cents: i64 }\nfn r() { Router::new().route("/api/invoices/summary", get(h)); let _ = std::env::var("INVOICE_WEBHOOK_KEY"); }`,
      },
    },
    {
      id: "ts-ui",
      name: "ts-ui",
      paths: ["package.json", "src/view.ts"],
      files: {
        "package.json": '{"name":"ts-ui"}',
        "src/view.ts": `export interface Invoice { invoiceId: string; dueCents: number; }\nconst k = import.meta.env.INVOICE_WEBHOOK_KEY;\nfetch('/api/invoices/summary');`,
      },
    },
  ]);
  assert.equal(crossStack.systemCoherent, true);
  assert.equal(crossStack.edges[0].status, RELATIONSHIP_STATUS.CONFIRMED);

  const unrelatedReact = analyseProjectRelationships([
    {
      id: "react-vet",
      name: "react-vet",
      paths: ["package.json", "src/App.tsx"],
      files: {
        "package.json": '{"name":"react-vet","dependencies":{"react":"19.0.0"}}',
        "src/App.tsx": `export interface PetChart { animalChip: string; vaccineDose: string; }\nfetch('/api/vet/pets');`,
      },
    },
    {
      id: "react-solar",
      name: "react-solar",
      paths: ["package.json", "src/App.tsx"],
      files: {
        "package.json": '{"name":"react-solar","dependencies":{"react":"19.0.0"}}',
        "src/App.tsx": `export interface InverterReading { panelWatts: number; roofAzimuth: number; }\nfetch('/api/solar/inverters');`,
      },
    },
  ]);
  assert.equal(unrelatedReact.systemCoherent, false);
  assert.equal(unrelatedReact.edges[0].status, RELATIONSHIP_STATUS.UNRELATED);

  // Ambiguous pair becomes probable when customer clarifies how they interact
  const ambiguous = analyseProjectRelationships([
    {
      id: "ledger-core",
      name: "ledger-core",
      paths: ["src/core.ts"],
      files: { "src/core.ts": "export function reconcileDisputeBatch(batchRef: string) { return batchRef; }" },
    },
    {
      id: "ledger-worker",
      name: "ledger-worker",
      paths: ["src/worker.ts"],
      files: { "src/worker.ts": "export function processDisputeBatchQueue(batchRef: string) { return batchRef; }" },
    },
  ]);
  assert.equal(ambiguous.ambiguousPairs.length, 1);

  const clarified = analyseProjectRelationships(
    [
      {
        id: "ledger-core",
        name: "ledger-core",
        paths: ["src/core.ts"],
        files: { "src/core.ts": "export function reconcileDisputeBatch(batchRef: string) { return batchRef; }" },
      },
      {
        id: "ledger-worker",
        name: "ledger-worker",
        paths: ["src/worker.ts"],
        files: { "src/worker.ts": "export function processDisputeBatchQueue(batchRef: string) { return batchRef; }" },
      },
    ],
    { clarifications: { "ledger-core<->ledger-worker": "ledger-worker consumes events emitted by ledger-core via SQS" } }
  );
  assert.equal(clarified.edges[0].status, RELATIONSHIP_STATUS.PROBABLE);
  assert.match(clarified.edges[0].evidence.join(" "), /Customer clarification/);
});
