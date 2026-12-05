import { test } from "node:test";
import assert from "node:assert/strict";

import { PdfDocument } from "../src/pdf/pdf.js";
import { PdfLayout } from "../src/report/pdf-renderer.js";
import {
  renderApplicationOverviewDiagram,
  renderArchitectureDiagram,
  renderAssessmentSummaryVisual,
  renderCopyComparisonVisual,
  renderInterfacePatternVisual,
  renderUserJourneyDiagram,
} from "../src/report/diagrams.js";

test("PdfDocument vector primitives emit valid curved paths, circles, arrows, and badges", () => {
  const doc = new PdfDocument();
  doc.roundRect(46, 80, 200, 44, 5, { fill: [0.95, 0.97, 0.98], stroke: [0.2, 0.4, 0.5] });
  doc.circle(300, 102, 12, { fill: [0.1, 0.5, 0.4] });
  doc.arrow(246, 102, 286, 102, { color: [0.2, 0.3, 0.4] });
  doc.badge(46, 140, "Simplify", { bg: [0.92, 0.96, 0.99], fg: [0.11, 0.34, 0.58] });
  doc.textCentered(146, 104, "Overview");

  const bytes = doc.toBytes();
  const text = new TextDecoder("latin1").decode(bytes);
  assert.match(text, /%PDF-1\.4/);
  assert.match(text, / c /);
  assert.match(text, /%%EOF/);
});

test("diagram components follow deletion-test guards and render cleanly when evidence exists", () => {
  const emptyReport = {
    meta: { repository: "ex/empty", orderId: "1", ref: "HEAD", generatedAtLabel: "5 Dec 2026" },
    triaged: { areas: [], items: [] },
    productModel: { responsibilities: { nodes: [], edges: [] }, journeyGraph: { nodes: [], edges: [] } },
    architecture: { summary: { analysedSourceFiles: 1 } },
  };
  const pdfEmpty = new PdfLayout(emptyReport);
  assert.equal(renderApplicationOverviewDiagram(pdfEmpty, emptyReport).rendered, false);
  assert.equal(renderUserJourneyDiagram(pdfEmpty, emptyReport).rendered, false);
  assert.equal(renderCopyComparisonVisual(pdfEmpty, emptyReport).rendered, false);
  assert.equal(renderInterfacePatternVisual(pdfEmpty, emptyReport).rendered, false);
  assert.equal(renderArchitectureDiagram(pdfEmpty, emptyReport).rendered, false);

  const richReport = {
    meta: { repository: "ex/rich", orderId: "2", ref: "HEAD", generatedAtLabel: "5 Dec 2026" },
    triaged: {
      areas: [
        { id: "engineering", label: "Engineering quality", applicable: true, status: "Working well", confirmedCount: 0, simplificationCount: 0, inferredCount: 0, optionalCount: 0, gapCount: 0 },
        { id: "design", label: "Interface design", applicable: true, status: "Simplify", confirmedCount: 0, simplificationCount: 2, inferredCount: 0, optionalCount: 0, gapCount: 0 },
        { id: "copywriting", label: "Copywriting", applicable: true, status: "Simplify", confirmedCount: 0, simplificationCount: 1, inferredCount: 0, optionalCount: 0, gapCount: 0 },
        { id: "product", label: "Product simplicity", applicable: true, status: "Simplify", confirmedCount: 0, simplificationCount: 1, inferredCount: 0, optionalCount: 0, gapCount: 0 },
      ],
      items: [
        {
          dimension: "copywriting",
          title: "Empty claim",
          classification: "recommended_simplification",
          triage: { status: "active" },
          evidence: {
            copy: {
              originalWording: "Revolutionary platform",
              location: "src/index.html:12",
              suggestedChange: "Track team invoices in one sheet.",
              mustPreserve: "Keep the team invoice feature name.",
            },
          },
        },
        { ruleId: "ui-nested-cards", dimension: "interface_design", title: "Nested cards", classification: "recommended_simplification", path: "a.html", triage: { status: "active" } },
        { ruleId: "ui-eyebrow-kicker", dimension: "interface_design", title: "Eyebrow labels", classification: "recommended_simplification", path: "b.html", triage: { status: "active" } },
      ],
    },
    productModel: {
      responsibilities: {
        nodes: [
          { id: "ui", label: "Screens & Pages", detail: "4 interface files" },
          { id: "api", label: "Server & API", detail: "2 handlers" },
          { id: "data", label: "Data Storage", detail: "1 store" },
        ],
        edges: [["ui", "api"], ["api", "data"]],
      },
      journeyGraph: {
        nodes: [
          { id: "/", label: "Home", isFlagged: false, isSafeguard: false },
          { id: "/welcome", label: "Welcome", isFlagged: true, isSafeguard: false },
          { id: "/checkout", label: "Checkout", isFlagged: false, isSafeguard: true },
        ],
        edges: [{ from: "/", to: "/welcome" }, { from: "/welcome", to: "/checkout" }],
        existingVsProposed: { current: ["/", "/welcome", "/checkout"], proposed: ["/", "/checkout"] },
      },
    },
    architecture: {
      summary: { analysedSourceFiles: 5 },
      cycles: [],
      hotspots: [{ path: "src/lib/db.ts", importedByCount: 4 }],
      shallowModules: [{ path: "src/wrappers/a.ts" }],
    },
  };

  const pdfRich = new PdfLayout(richReport);
  assert.equal(renderAssessmentSummaryVisual(pdfRich, richReport).rendered, true);
  assert.equal(renderApplicationOverviewDiagram(pdfRich, richReport).rendered, true);
  assert.equal(renderUserJourneyDiagram(pdfRich, richReport).rendered, true);
  assert.equal(renderCopyComparisonVisual(pdfRich, richReport).rendered, true);
  assert.equal(renderInterfacePatternVisual(pdfRich, richReport).rendered, true);
  assert.equal(renderArchitectureDiagram(pdfRich, richReport).rendered, true);
  assert.ok(pdfRich.doc.toBytes().length > 2000);
});
