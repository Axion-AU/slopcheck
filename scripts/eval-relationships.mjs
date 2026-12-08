#!/usr/bin/env node
/* Benchmark inference-free semantic & structural relationship detection across
 * the five required repository-system archetypes.
 */

import assert from "node:assert/strict";
import { analyseProjectRelationships, RELATIONSHIP_STATUS } from "../src/project/relationships.js";

const SCENARIOS = [
  {
    name: "1. Same-stack split application (TypeScript frontend + TypeScript API)",
    repos: [
      {
        id: "violet-web",
        name: "violet-web",
        paths: ["package.json", "src/pages/Settlements.tsx"],
        files: {
          "package.json": JSON.stringify({ name: "violet-web", dependencies: { react: "^19.0.0" } }),
          "src/pages/Settlements.tsx": `
            export interface SettlementBatch { batchId: string; merchantCode: string; settlementCents: number; }
            export async function loadSettlements() {
              const r = await fetch('/api/settlements/batches');
              return r.json();
            }
          `,
        },
      },
      {
        id: "violet-api",
        name: "violet-api",
        paths: ["package.json", "src/routes/settlements.ts", "wrangler.toml"],
        files: {
          "package.json": JSON.stringify({ name: "violet-api", dependencies: { hono: "^4.0.0" } }),
          "src/routes/settlements.ts": `
            export interface SettlementBatch { batchId: string; merchantCode: string; settlementCents: number; }
            app.get('/api/settlements/batches', (c) => c.json({ ok: true }));
          `,
          "wrangler.toml": `name = "violet-settlement-engine"\n[vars]\nVIOLET_LEDGER_SIGNING_SALT = "example"\n`,
        },
      },
    ],
    verify: (res) => {
      assert.equal(res.systemCoherent, true);
      assert.equal(res.edges[0].status, RELATIONSHIP_STATUS.CONFIRMED);
    },
  },
  {
    name: "2. Cross-stack application (Rust Axum backend + TypeScript React frontend)",
    repos: [
      {
        id: "rust-clearing-engine",
        name: "rust-clearing-engine",
        paths: ["Cargo.toml", "src/main.rs"],
        files: {
          "Cargo.toml": `[package]\nname = "rust-clearing-engine"\n[dependencies]\naxum = "0.7"\ntokio = "1"\n`,
          "src/main.rs": `
            pub struct ClearingInstruction { pub instruction_id: String, pub bsb_code: String, pub clearing_cents: i64 }
            fn router() {
              let _ = Router::new().route("/api/clearing/instructions", get(list_instructions));
              let _ = std::env::var("CLEARING_GATEWAY_REGION");
            }
          `,
        },
      },
      {
        id: "clearing-portal",
        name: "clearing-portal",
        paths: ["package.json", "src/clearing.ts"],
        files: {
          "package.json": JSON.stringify({ name: "clearing-portal", dependencies: { react: "^19.0.0" } }),
          "src/clearing.ts": `
            export interface ClearingInstruction { instructionId: string; bsbCode: string; clearingCents: number; }
            export const portalRegion = import.meta.env.CLEARING_GATEWAY_REGION;
            export async function fetchInstructions() {
              return fetch('/api/clearing/instructions');
            }
          `,
        },
      },
    ],
    verify: (res) => {
      assert.equal(res.systemCoherent, true);
      assert.ok(
        res.edges[0].status === RELATIONSHIP_STATUS.CONFIRMED || res.edges[0].status === RELATIONSHIP_STATUS.PROBABLE,
        `expected confirmed/probable cross-stack link, got ${res.edges[0].status}`
      );
    },
  },
  {
    name: "3. Two unrelated applications using identical React + Tailwind framework",
    repos: [
      {
        id: "bakery-pos",
        name: "bakery-pos",
        paths: ["package.json", "src/App.tsx"],
        files: {
          "package.json": JSON.stringify({ name: "bakery-pos", dependencies: { react: "^19.0.0", tailwindcss: "^4.0.0" } }),
          "src/App.tsx": `
            export interface SourdoughLoaf { loafId: string; crustWeight: number; ovenTemp: number; }
            export function App() {
              const handleOrder = () => fetch('/api/bakery/loaves');
              return <div className="flex gap-4 bg-white">Sourdough</div>;
            }
          `,
        },
      },
      {
        id: "drone-telemetry",
        name: "drone-telemetry",
        paths: ["package.json", "src/App.tsx"],
        files: {
          "package.json": JSON.stringify({ name: "drone-telemetry", dependencies: { react: "^19.0.0", tailwindcss: "^4.0.0" } }),
          "src/App.tsx": `
            export interface FlightTelemetry { airframeId: string; altitudeMetres: number; batteryVoltage: number; }
            export function App() {
              const load = () => fetch('/api/telemetry/flights');
              return <div className="flex gap-4 bg-white">Telemetry</div>;
            }
          `,
        },
      },
    ],
    verify: (res) => {
      assert.equal(res.edges[0].status, RELATIONSHIP_STATUS.UNRELATED);
      assert.equal(res.systemCoherent, false);
    },
  },
  {
    name: "4. Two independent apps sharing a reusable utility library",
    repos: [
      {
        id: "acme-currency-lib",
        name: "acme-currency-lib",
        paths: ["package.json", "src/lib.ts"],
        files: {
          "package.json": JSON.stringify({ name: "@acme/currency-lib", main: "dist/index.js", exports: { ".": "./dist/index.js" } }),
          "src/lib.ts": `export function formatMoney(cents: number) { return (cents / 100).toFixed(2); }`,
        },
      },
      {
        id: "hotel-booking-app",
        name: "hotel-booking-app",
        paths: ["package.json", "src/server.ts"],
        files: {
          "package.json": JSON.stringify({ name: "hotel-booking-app", scripts: { start: "node src/server.ts" }, dependencies: { "@acme/currency-lib": "^1.0.0" } }),
          "src/server.ts": `export interface RoomReservation { roomNumber: string; checkInDate: string; nightlyRate: number; }\napp.get('/api/rooms/availability', () => {});`,
        },
      },
      {
        id: "freight-customs-app",
        name: "freight-customs-app",
        paths: ["package.json", "src/server.ts"],
        files: {
          "package.json": JSON.stringify({ name: "freight-customs-app", scripts: { start: "node src/server.ts" }, dependencies: { "@acme/currency-lib": "^1.0.0" } }),
          "src/server.ts": `export interface ManifestDeclaration { vesselImo: string; containerSeal: string; tariffCode: string; }\napp.get('/api/customs/manifests', () => {});`,
        },
      },
    ],
    verify: (res) => {
      assert.equal(res.systemCoherent, false, "independent apps sharing a utility lib must not merge into one coherent app");
      const appPair = res.edges.find((e) => e.pairKey === "freight-customs-app<->hotel-booking-app");
      assert.equal(appPair.status, RELATIONSHIP_STATUS.UNRELATED);
    },
  },
  {
    name: "5. Deliberately mixed submission (2 related repos + 1 unrelated repo)",
    repos: [
      {
        id: "crm-web",
        name: "crm-web",
        paths: ["package.json", "src/contacts.ts"],
        files: {
          "package.json": '{"name":"crm-web"}',
          "src/contacts.ts": `export interface PipelineDeal { dealId: string; stageCode: string; ownerEmail: string; }\nfetch('/api/pipeline/deals');`,
        },
      },
      {
        id: "crm-api",
        name: "crm-api",
        paths: ["package.json", "src/routes.ts"],
        files: {
          "package.json": '{"name":"crm-api"}',
          "src/routes.ts": `export interface PipelineDeal { dealId: string; stageCode: string; ownerEmail: string; }\napp.get('/api/pipeline/deals', () => {});`,
        },
      },
      {
        id: "guitar-tuner-cli",
        name: "guitar-tuner-cli",
        paths: ["Cargo.toml", "src/main.rs"],
        files: {
          "Cargo.toml": '[package]\nname = "guitar-tuner-cli"\n',
          "src/main.rs": `pub struct PitchSample { pub hertz: f64, pub string_index: u8 }\nfn main() { println!("tune"); }`,
        },
      },
    ],
    verify: (res) => {
      assert.equal(res.systemCoherent, false);
      assert.ok(res.unrelatedRepos.includes("guitar-tuner-cli"));
    },
  },
];

for (const sc of SCENARIOS) {
  const res = analyseProjectRelationships(sc.repos);
  sc.verify(res);
  console.log(`\nPASS: ${sc.name}`);
  console.log(`  coherent=${res.systemCoherent} clusters=${JSON.stringify(res.clusters.map((c) => c.members))}`);
  for (const e of res.edges) {
    console.log(`  - ${e.source} <-> ${e.target}: ${e.status} (combined=${e.score}, stat=${e.statistical.score}, struct=${e.structuralScore}) | ${e.evidence[0] || "no overlap"}`);
  }
}
