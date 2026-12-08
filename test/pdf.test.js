import { test } from "node:test";
import assert from "node:assert/strict";

import { PdfDocument, textWidth, wrapText, toLatin1 } from "../src/pdf/pdf.js";
import { analyse } from "../src/analysis.js";
import { extractTarGz } from "../src/repo/tar.js";
import { buildReport } from "../src/report/report.js";
import { renderReportPdf } from "../src/report/render.js";
import { fixtureTarball } from "./helpers.js";

const latin1 = (bytes) => new TextDecoder("latin1").decode(bytes);

async function reportPdf() {
  const tree = await extractTarGz(fixtureTarball());
  const analysis = analyse({ meta: { truncated: tree.truncated }, paths: tree.paths, files: tree.files });
  const report = buildReport({
    repo: { owner: "example", repo: "messy-repo" },
    analysis,
    tree,
    orderId: "cs_pdf_test",
    generatedAt: new Date("2026-12-05T01:00:00.000Z"),
  });
  return { report, pdf: renderReportPdf(report) };
}

/** Walk the xref table and confirm every offset points at "<n> 0 obj". */
function checkStructure(pdf) {
  const text = latin1(pdf);
  assert.ok(text.startsWith("%PDF-1.4"), "PDF header");
  assert.ok(text.trimEnd().endsWith("%%EOF"), "PDF trailer");

  const startxrefIndex = text.lastIndexOf("startxref");
  assert.ok(startxrefIndex > 0, "startxref present");
  const startxref = Number.parseInt(text.slice(startxrefIndex + 9).trim(), 10);
  assert.ok(Number.isFinite(startxref) && startxref > 0 && startxref < pdf.length, "startxref is in range");

  assert.equal(text.slice(startxref, startxref + 4), "xref");

  const header = text.slice(startxref).match(/^xref\n0 (\d+)\n/);
  assert.ok(header, "xref header parses");
  const size = Number.parseInt(header[1], 10);

  const trailer = text.slice(text.lastIndexOf("trailer"));
  const sizeMatch = trailer.match(/\/Size (\d+)/);
  assert.equal(Number.parseInt(sizeMatch[1], 10), size, "trailer size matches xref");

  const entries = [];
  let cursor = startxref + header[0].length + 20; // skip the free entry line
  for (let i = 1; i < size; i++) {
    const entry = text.slice(cursor, cursor + 20);
    const match = entry.match(/^(\d{10}) (\d{5}) n \n$/);
    assert.ok(match, `xref entry ${i} is well formed: ${JSON.stringify(entry)}`);
    entries.push(Number.parseInt(match[1], 10));
    cursor += 20;
  }

  entries.forEach((offset, index) => {
    const objectNumber = index + 1;
    const head = text.slice(offset, offset + 24);
    assert.match(head, new RegExp(`^${objectNumber} 0 obj`), `object ${objectNumber} starts at its xref offset`);
  });

  return { text, entries };
}

test("the renderer produces a structurally valid PDF byte stream", async () => {
  const { pdf, report } = await reportPdf();
  const { text, entries } = checkStructure(pdf);

  assert.ok(pdf.length > 20_000, `a real document, got ${pdf.length} bytes`);
  assert.ok(entries.length > 10);

  const pageCount = (text.match(/\/Type \/Page[^s]/g) || []).length;
  assert.ok(pageCount >= 5, `expected at least 5 pages, found ${pageCount}`);
  assert.match(text, /\/MediaBox \[0 0 595\.28 841\.89\]/);
  assert.equal(report.version, "2.0.0");
});

test("the PDF carries the client-ready content, in order", async () => {
  const { pdf, report } = await reportPdf();
  const text = checkStructure(pdf).text;

  // Text is written as hex strings; decode every Tj payload and join.
  const hexStrings = [...text.matchAll(/<([0-9A-F]+)> Tj/g)].map((match) =>
    Buffer.from(match[1], "hex").toString("latin1")
  );
  const content = hexStrings.join("\n");

  assert.match(content, /Repository risk report/);
  assert.match(content, /example\/messy-repo/);
  assert.ok(content.includes(`${report.score}`), "score is on the cover");
  assert.ok(content.includes("/ 100"), "score carries its scale");
  assert.match(content, /Summary/);
  assert.match(content, /What to fix first/);
  assert.match(content, /Scope and method/);
  assert.match(content, /Findings/);
  assert.match(content, /Remediation plan/);
  assert.match(content, /Dependencies and licences/);
  assert.match(content, /not a security audit/);

  // Findings appear in plan order: the first finding title precedes the third.
  const first = content.indexOf(report.plan.steps[0].title);
  const third = content.indexOf(report.plan.steps[2].title);
  assert.ok(first > 0, "first finding title is in the document");
  assert.ok(third > first, "findings appear in plan order");

  // No claim of security or safety anywhere in the rendered text.
  assert.doesNotMatch(content, /\bthe code is (?:secure|safe)\b/i);
});

test("every page has a footer with its page number", async () => {
  const { pdf } = await reportPdf();
  const text = latin1(pdf);
  const pageCount = (text.match(/\/Type \/Page[^s]/g) || []).length;
  const content = [...text.matchAll(/<([0-9A-F]+)> Tj/g)]
    .map((match) => Buffer.from(match[1], "hex").toString("latin1"))
    .join("\n");
  for (let page = 2; page <= pageCount; page++) {
    assert.ok(
      content.includes(`Page ${page} of ${pageCount}`),
      `page ${page} carries "Page ${page} of ${pageCount}"`
    );
  }
});

test("text wrapping breaks on words and respects the width", () => {
  const lines = wrapText("one two three four five six seven eight nine ten", {
    font: "regular",
    size: 10,
    maxWidth: 90,
  });
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.ok(textWidth(line, "regular", 10) <= 90, `"${line}" fits`);
    assert.doesNotMatch(line, /^\s|\s$/);
  }
  assert.equal(lines.join(" "), "one two three four five six seven eight nine ten");
});

test("a single word longer than the line is hard broken, not dropped", () => {
  const lines = wrapText("a".repeat(60), { font: "regular", size: 10, maxWidth: 40 });
  assert.ok(lines.length > 1);
  assert.equal(lines.join(""), "a".repeat(60));
});

test("typographic characters are mapped into latin-1 instead of corrupting", () => {
  assert.equal(latin1(toLatin1("a — b")), "a - b");
  assert.equal(latin1(toLatin1("it’s “quoted”")), "it's \"quoted\"");
  assert.equal(latin1(toLatin1("café")), "café");
});

test("an empty document still produces a valid file", () => {
  const doc = new PdfDocument({ title: "Empty" });
  const pdf = doc.toBytes();
  const text = latin1(pdf);
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.trimEnd().endsWith("%%EOF"));
  assert.match(text, /\/Count 1/);
});

test("PdfDocument emits clickable URI and internal page-destination link annotations cleanly", () => {
  const doc = new PdfDocument({ title: "Links" });
  doc.newPage();
  const page1 = doc.page;
  doc.newPage();
  doc.page = page1;
  doc.text(46, 100, "Go to section");
  doc.addInternalLink(46, 88, 120, 14, 1);
  doc.text(46, 130, "View source");
  doc.addUriLink(46, 118, 120, 14, "https://github.com/example/repo/blob/main/src/index.js#L10");
  const { text } = checkStructure(doc.toBytes());
  assert.match(text, /\/Subtype \/Link/);
  assert.match(text, /\/S \/URI/);
  assert.match(text, /https:\/\/github\.com\/example\/repo\/blob\/main\/src\/index\.js#L10/);
  assert.match(text, /\/Dest \[\d+ 0 R \/XYZ null /);
});

test("the document reports its page count as pages are added", () => {
  const doc = new PdfDocument();
  assert.equal(doc.pageCount, 1);
  doc.newPage();
  doc.newPage();
  assert.equal(doc.pageCount, 3);
});
