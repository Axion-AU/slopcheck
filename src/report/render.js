/* PDF layout for the paid report.
 *
 * Cover page is dark, interior pages are light so the document prints and
 * forwards cleanly. Everything is laid out with a single top-down cursor and
 * every block declares the height it needs before drawing, so a page break can
 * never orphan a heading at the bottom of a page.
 */

import { PdfDocument, textWidth, wrapText } from "../pdf/pdf.js";

const M = 46;
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const CONTENT_W = PAGE_W - M * 2;
const FOOTER_SPACE = 58;

const INK = [0.031, 0.043, 0.063];
const PAPER = [1, 1, 1];
const ACCENT = [0.369, 0.918, 0.831];
const ACCENT_DARK = [0.09, 0.42, 0.38];
const TEXT = [0.11, 0.13, 0.16];
const BODY = [0.29, 0.33, 0.37];
const MUTED = [0.46, 0.51, 0.56];
const RULE = [0.85, 0.87, 0.89];
const PANEL = [0.96, 0.972, 0.976];

const SEVERITY_COLOUR = {
  high: [0.78, 0.16, 0.16],
  medium: [0.68, 0.46, 0.03],
  low: [0.22, 0.4, 0.72],
};

function severity(c) {
  return SEVERITY_COLOUR[(c || "").toLowerCase()] || MUTED;
}

class Renderer {
  constructor(doc, report) {
    this.doc = doc;
    this.report = report;
    this.y = M;
    this.started = false;
    this.headings = [];
  }

  /* ---- page furniture ------------------------------------------------ */

  newContentPage() {
    this.doc.newPage();
    this.y = M;
    const { repository, orderId } = this.report.meta;
    this.doc.text(M, 34, repository, { font: "mono", size: 7.5, color: MUTED });
    const right = "Ship Readiness report";
    this.doc.text(PAGE_W - M - textWidth(right, "mono", 7.5), 34, right, {
      font: "mono",
      size: 7.5,
      color: MUTED,
    });
    this.doc.line(M, 44, PAGE_W - M, 44, { color: RULE });
    this.y = 62;
  }

  ensure(height) {
    if (this.y + height <= PAGE_H - FOOTER_SPACE) return false;
    this.newContentPage();
    return true;
  }

  /* ---- blocks -------------------------------------------------------- */

  heading(text, kicker, keepWith = 90) {
    // keepWith: space the heading and its first block need together, so a
    // section title never sits alone at the foot of a page.
    this.ensure(44 + keepWith);
    if (this.started) this.y += 6;
    if (kicker) {
      this.doc.text(M, this.y, kicker.toUpperCase(), { font: "mono", size: 7.5, color: ACCENT_DARK });
      this.y += 15;
    }
    this.doc.text(M, this.y + 11, text, { font: "bold", size: 15, color: TEXT });
    this.y += 19;
    this.doc.line(M, this.y, M + 42, this.y, { color: ACCENT_DARK, lineWidth: 1.5 });
    this.y += 16;
    this.started = true;
  }

  subheading(text) {
    this.ensure(34);
    this.y += 4;
    this.doc.text(M, this.y + 9, text, { font: "bold", size: 10.5, color: TEXT });
    this.y += 18;
  }

  para(text, { size = 9.6, color = BODY, font = "regular", leading = 1.45, indent = 0, gap = 8 } = {}) {
    const width = CONTENT_W - indent;
    const lines = wrapText(text, { font, size, maxWidth: width });
    const lineHeight = size * leading;
    for (const line of lines) {
      this.ensure(lineHeight + 2);
      this.doc.text(M + indent, this.y + size, line, { font, size, color });
      this.y += lineHeight;
    }
    this.y += gap;
  }

  bullet(text, { indent = 12, marker = "-" } = {}) {
    const size = 9.4;
    const lineHeight = size * 1.42;
    const lines = wrapText(text, { font: "regular", size, maxWidth: CONTENT_W - indent - 14 });
    lines.forEach((line, index) => {
      this.ensure(lineHeight + 2);
      if (index === 0) {
        this.doc.text(M + indent, this.y + size, marker, { font: "regular", size, color: ACCENT_DARK });
      }
      this.doc.text(M + indent + 13, this.y + size, line, { font: "regular", size, color: BODY });
      this.y += lineHeight;
    });
    this.y += 2;
  }

  /** Shaded callout with a label and body copy. */
  panel({ label, lines, size = 9.4, tone = "info" }) {
    const pad = 12;
    const innerWidth = CONTENT_W - pad * 2;
    const wrapped = lines.flatMap((line) => wrapText(line, { font: "regular", size, maxWidth: innerWidth }));
    const labelHeight = label ? 16 : 0;
    const height = pad * 2 + labelHeight + wrapped.length * size * 1.45;
    this.ensure(height + 6);
    this.doc.fillRect(M, this.y, CONTENT_W, height, tone === "warn" ? [0.995, 0.97, 0.94] : PANEL);
    this.doc.fillRect(M, this.y, 2.2, height, tone === "warn" ? SEVERITY_COLOUR.medium : ACCENT_DARK);
    let cursor = this.y + pad;
    if (label) {
      this.doc.text(M + pad, cursor + 8, label.toUpperCase(), { font: "mono", size: 7.2, color: MUTED });
      cursor += labelHeight;
    }
    for (const line of wrapped) {
      this.doc.text(M + pad, cursor + size, line, { font: "regular", size, color: BODY });
      cursor += size * 1.45;
    }
    this.y += height + 12;
  }

  /**
   * Table with wrapped cells.
   * columns: [{label, width, font?, align?}]; rows: array of arrays of strings.
   */
  table(columns, rows, { size = 8.6, rowPadding = 5, headerColour = MUTED } = {}) {
    const totalWidth = columns.reduce((sum, c) => sum + c.width, 0);
    const scale = CONTENT_W / totalWidth;
    const widths = columns.map((c) => c.width * scale);
    const lineHeight = size * 1.35;

    const drawHeader = () => {
      this.ensure(24);
      let x = M;
      this.doc.fillRect(M, this.y, CONTENT_W, 18, PANEL);
      columns.forEach((col, i) => {
        const label = String(col.label).toUpperCase();
        const offset =
          col.align === "right" ? widths[i] - 4 - textWidth(label, "mono", 7) : 4;
        this.doc.text(x + offset, this.y + 12, label, {
          font: "mono",
          size: 7,
          color: headerColour,
        });
        x += widths[i];
      });
      this.y += 18;
    };

    this.ensure(24);
    drawHeader();

    for (const row of rows) {
      const cells = row.map((cell, i) => {
        const col = columns[i] || {};
        return {
          lines: wrapText(String(cell ?? ""), {
            font: col.font || "regular",
            size,
            maxWidth: widths[i] - 8,
          }),
          font: col.font || "regular",
          align: col.align || "left",
        };
      });
      const rowHeight = Math.max(...cells.map((c) => c.lines.length)) * lineHeight + rowPadding * 2;

      if (this.y + rowHeight > PAGE_H - FOOTER_SPACE) {
        this.newContentPage();
        drawHeader();
      }

      let x = M;
      cells.forEach((cell, i) => {
        cell.lines.forEach((line, lineIndex) => {
          const offset =
            cell.align === "right" ? widths[i] - 4 - textWidth(line, cell.font, size) : 4;
          this.doc.text(x + offset, this.y + rowPadding + size + lineIndex * lineHeight, line, {
            font: cell.font,
            size,
            color: BODY,
          });
        });
        x += widths[i];
      });
      this.y += rowHeight;
      this.doc.line(M, this.y, PAGE_W - M, this.y, { color: RULE, lineWidth: 0.4 });
    }
    this.y += 12;
  }

  /* ---- cover --------------------------------------------------------- */

  cover() {
    const { doc } = this;
    const r = this.report;
    doc.fillRect(0, 0, PAGE_W, PAGE_H, INK);
    doc.fillRect(0, 0, PAGE_W, 4, ACCENT);

    doc.text(M, 78, "SHIP READINESS", { font: "mono", size: 9, color: ACCENT });
    doc.text(M, 94, "Repository risk report", { font: "mono", size: 9, color: [0.6, 0.68, 0.75] });

    const titleLines = wrapText(r.meta.repository, { font: "bold", size: 30, maxWidth: CONTENT_W });
    let y = 178;
    for (const line of titleLines) {
      doc.text(M, y, line, { font: "bold", size: 30, color: [0.94, 0.96, 0.98] });
      y += 38;
    }
    doc.text(M, y + 6, `Ref: ${r.meta.ref}  ·  Generated ${r.meta.generatedAtLabel}`, {
      font: "mono",
      size: 8.5,
      color: [0.55, 0.62, 0.7],
    });

    // Score block
    const boxY = y + 40;
    doc.fillRect(M, boxY, CONTENT_W, 116, [0.06, 0.08, 0.11]);
    doc.fillRect(M, boxY, 3, 116, ACCENT);
    doc.text(M + 24, boxY + 30, "RISK SCORE", { font: "mono", size: 7.5, color: [0.55, 0.62, 0.7] });
    doc.text(M + 24, boxY + 76, `${r.score}`, { font: "bold", size: 44, color: [0.94, 0.96, 0.98] });
    const scoreW = textWidth(`${r.score}`, "bold", 44);
    doc.text(M + 30 + scoreW, boxY + 76, "/ 100", { font: "mono", size: 12, color: [0.55, 0.62, 0.7] });

    const gradeX = M + 220;
    doc.text(gradeX, boxY + 30, "GRADE", { font: "mono", size: 7.5, color: [0.55, 0.62, 0.7] });
    doc.text(gradeX, boxY + 54, r.grade.label, { font: "bold", size: 15, color: ACCENT });
    const gradeLines = wrapText(r.grade.line, { font: "regular", size: 8.2, maxWidth: CONTENT_W - 250 });
    let gy = boxY + 70;
    for (const line of gradeLines.slice(0, 3)) {
      doc.text(gradeX, gy, line, { font: "regular", size: 8.2, color: [0.7, 0.76, 0.82] });
      gy += 11.5;
    }

    // Headline
    const headlineLines = wrapText(r.summary.headline, { font: "regular", size: 12, maxWidth: CONTENT_W });
    let hy = boxY + 150;
    for (const line of headlineLines) {
      doc.text(M, hy, line, { font: "bold", size: 12, color: [0.86, 0.89, 0.93] });
      hy += 17;
    }

    // Facts row
    const facts = [
      ["FINDINGS", String(r.summary.totals.findings)],
      ["HIGH SEVERITY", String(r.summary.totals.high)],
      ["REMEDIATION", `${r.plan.total.min}-${r.plan.total.max} h`],
      ["FILES READ", String(r.coverage.analysedFiles)],
    ];
    let fx = M;
    const factY = hy + 26;
    for (const [label, value] of facts) {
      doc.text(fx, factY, label, { font: "mono", size: 7, color: [0.5, 0.58, 0.66] });
      doc.text(fx, factY + 20, value, { font: "bold", size: 15, color: [0.9, 0.93, 0.96] });
      fx += CONTENT_W / 4;
    }

    // Footer band
    const footY = PAGE_H - 148;
    doc.line(M, footY, PAGE_W - M, footY, { color: [0.18, 0.22, 0.28] });
    const boundaryLines = wrapText(
      "A heuristic review of source text, not a security audit or professional advice. Every finding states what it can and cannot establish.",
      { font: "regular", size: 8, maxWidth: CONTENT_W }
    );
    let by = footY + 18;
    for (const line of boundaryLines) {
      doc.text(M, by, line, { font: "regular", size: 8, color: [0.6, 0.67, 0.74] });
      by += 11;
    }
    doc.text(M, PAGE_H - 48, "Prepared by Axion Ventures · ABN 31 279 957 127", {
      font: "mono",
      size: 7.5,
      color: [0.5, 0.58, 0.66],
    });
    doc.text(M, PAGE_H - 34, `Order ${r.meta.orderId}`, {
      font: "mono",
      size: 7.5,
      color: [0.5, 0.58, 0.66],
    });

    this.newContentPage();
  }

  /* ---- sections ------------------------------------------------------ */

  summarySection() {
    const r = this.report;
    this.heading("Summary", "Read this page first");
    this.para(r.summary.headline, { font: "bold", size: 11.5, color: TEXT, leading: 1.5, gap: 10 });
    this.para(r.summary.lead, { gap: 4 });

    if (r.summary.topActions.length) {
      this.subheading("What to fix first");
      r.summary.topActions.forEach((action) => {
        const body = `${action.title}. ${action.fix}`;
        const size = 9.4;
        const lines = wrapText(body, { font: "regular", size, maxWidth: CONTENT_W - 30 });
        const blockHeight = 16 + lines.length * size * 1.42 + 8;
        this.ensure(blockHeight);
        this.doc.text(M, this.y + 10, `${action.order}.`, { font: "bold", size: 10, color: ACCENT_DARK });
        this.doc.text(M + 16, this.y + 10, action.title, { font: "bold", size: 9.6, color: TEXT });
        const effort = `${action.effort.min}-${action.effort.max} h`;
        this.doc.text(PAGE_W - M - textWidth(effort, "mono", 8), this.y + 10, effort, {
          font: "mono",
          size: 8,
          color: MUTED,
        });
        let cy = this.y + 24;
        for (const line of lines) {
          this.doc.text(M + 16, cy, line, { font: "regular", size, color: BODY });
          cy += size * 1.42;
        }
        this.y = cy + 8;
      });
      this.y += 2;
    }

    this.subheading("Effort and scope at a glance");
    this.para(r.plan.band, { gap: 4 });
    this.para(r.summary.inventoryLine, { gap: 12 });

    this.panel({
      label: "Boundary",
      lines: [r.boundary[0], r.boundary[2]],
      tone: "warn",
    });
  }

  scopeSection() {
    const r = this.report;
    this.heading("Scope and method", "What was read", 150);
    this.para(
      `This report was produced from the ${r.meta.ref} of ${r.meta.repository}. Unlike the free browser scan, which reads a capped sample of forty files, the paid report downloads the repository source and reads every text file in the tree.`,
      { gap: 10 }
    );

    this.table(
      [
        { label: "Measure", width: 190 },
        { label: "Value", width: 120, font: "mono", align: "right" },
      ],
      [
        ["Files in the repository tree", String(r.coverage.treeFiles)],
        ["Files read and analysed", String(r.coverage.analysedFiles)],
        ["Source files (excluding tests and build output)", String(r.coverage.sourceFiles)],
        ["Test files", String(r.coverage.testFiles)],
        ["Source bytes read", formatBytes(r.coverage.bytesRead)],
        ["Analysis capped by size limits", r.coverage.truncated ? "Yes, see limits" : "No"],
      ]
    );

    this.subheading("Method");
    for (const line of r.method) this.bullet(line);
    this.y += 4;

    this.subheading("Limits of this report");
    for (const line of r.boundary) this.bullet(line);
    this.y += 2;
  }

  findingsSection() {
    const r = this.report;
    this.heading(
      "Findings",
      `${r.findings.length} finding${r.findings.length === 1 ? "" : "s"}, with evidence`,
      130
    );

    r.plan.steps.forEach((step) => {
      this.findingBlock(step);
    });
  }

  findingBlock(step) {
    const size = 9.4;
    const titleLines = wrapText(step.title, { font: "bold", size: 11, maxWidth: CONTENT_W - 90 });
    const evidenceText = step.evidence.length
      ? `Evidence: ${step.evidence.join(", ")}`
      : "Evidence: file tree observations";
    const bodyParts = [step.why, step.fix, evidenceText];
    const bodyLines = bodyParts.map((part) =>
      wrapText(part, { font: "regular", size, maxWidth: CONTENT_W - 6 })
    );
    const height = 26 + titleLines.length * 14 + bodyLines.reduce((sum, l) => sum + l.length * size * 1.4 + 6, 0);
    this.ensure(Math.min(height, PAGE_H - FOOTER_SPACE - M));

    // Severity stripe and title
    const colour = severity(step.severity);
    this.doc.fillRect(M, this.y + 2, 2.4, 10 + titleLines.length * 13, colour);
    this.doc.text(M + 10, this.y + 11, `${step.order}. ${titleLines[0]}`, {
      font: "bold",
      size: 11,
      color: TEXT,
    });
    let cy = this.y + 13;
    for (const line of titleLines.slice(1)) {
      this.doc.text(M + 10, cy + 11, line, { font: "bold", size: 11, color: TEXT });
      cy += 14;
    }
    const meta = `${step.severity.toUpperCase()}  ·  +${step.points} pts  ·  ${step.effort.min}-${step.effort.max} h`;
    this.doc.text(PAGE_W - M - textWidth(meta, "mono", 7.6), this.y + 11, meta, {
      font: "mono",
      size: 7.6,
      color: MUTED,
    });
    this.y = cy + 20;

    const blocks = [
      { text: step.why, colour: BODY },
      { text: `How to fix: ${step.fix}`, colour: BODY },
      { text: evidenceText, colour: MUTED, font: "mono", size: 8 },
    ];
    for (const block of blocks) {
      const lines = wrapText(block.text, {
        font: block.font || "regular",
        size: block.size || size,
        maxWidth: CONTENT_W - 10,
      });
      for (const line of lines) {
        this.ensure((block.size || size) * 1.4 + 2);
        this.doc.text(M + 10, this.y + (block.size || size), line, {
          font: block.font || "regular",
          size: block.size || size,
          color: block.colour,
        });
        this.y += (block.size || size) * 1.4;
      }
      this.y += 5;
    }

    this.doc.line(M, this.y, PAGE_W - M, this.y, { color: RULE, lineWidth: 0.4 });
    this.y += 16;
  }

  planSection() {
    const r = this.report;
    this.heading("Remediation plan", "In the order to do it", 170);
    this.para(
      "Ordered by severity, then by effort, so the cheapest high-impact work lands first. Effort is hours for one developer who knows this stack, assuming the code is left otherwise as it is.",
      { gap: 10 }
    );

    this.table(
      [
        { label: "#", width: 26, font: "mono" },
        { label: "Work", width: 210 },
        { label: "Severity", width: 64, font: "mono" },
        { label: "Effort", width: 56, font: "mono", align: "right" },
        { label: "Assumption behind the range", width: 150 },
      ],
      r.plan.steps.map((step) => [
        String(step.order),
        step.title,
        step.severity.toUpperCase(),
        `${step.effort.min}-${step.effort.max} h`,
        step.effort.assumption,
      ])
    );

    this.panel({
      label: "Total effort",
      lines: [r.plan.band],
    });
  }

  inventorySection() {
    const r = this.report;
    const inv = r.inventory;
    this.heading("Dependencies and licences", "What the project is built on", 170);

    this.para(
      `Manifest: ${inv.manifestPath || "not found"}. Lockfile: ${inv.lockfilePath || "not present"}. ` +
        `Package manager: ${inv.manager}.`,
      { gap: 8 }
    );
    this.para(inv.limits, { size: 8.8, color: MUTED, gap: 10 });

    if (inv.licences.length) {
      this.table(
        [
          { label: "Licence", width: 200 },
          { label: "Obligation", width: 140 },
          { label: "Packages", width: 70, font: "mono", align: "right" },
        ],
        inv.licences.map((row) => [row.licence, row.kind, String(row.count)])
      );
    } else {
      this.para("No dependencies were declared, so there is no licence inventory to report.", { gap: 10 });
    }

    if (inv.flags.length) {
      this.subheading("Flagged for review");
      for (const flag of inv.flags.slice(0, 12)) {
        const label = `${flag.name}${flag.version ? ` ${flag.version}` : ""}${flag.licence ? ` (${flag.licence})` : ""}`;
        this.ensure(30);
        this.doc.fillRect(M, this.y + 3, 2.2, 9, severity(flag.severity));
        this.doc.text(M + 10, this.y + 10, label, { font: "mono", size: 8.4, color: TEXT });
        this.y += 16;
        this.para(flag.reason, { size: 8.8, indent: 10, gap: 6 });
      }
      if (inv.flags.length > 12) {
        this.para(`Plus ${inv.flags.length - 12} further flags in the same categories.`, {
          size: 8.8,
          color: MUTED,
        });
      }
    } else {
      this.para("No dependency licence issues were flagged: no strong copyleft in production, no undeclared project licence, no wildcard version ranges.", { gap: 10 });
    }
  }

  closingSection() {
    const r = this.report;
    this.heading("About this report", "How to use it", 120);
    this.para(
      "Forward the summary page to whoever decides what gets fixed. It states what was checked, what was found, and what the work costs, without this document's caveats in the way.",
      { gap: 6 }
    );
    this.para(
      "Findings are ordered so the work can be scheduled as listed. If two developers are available, the first two high-severity items can run in parallel; everything else assumes one.",
      { gap: 6 }
    );
    this.para(
      "The report describes the repository at the commit and date on the cover. Re-run the scan after the remediation work to confirm each finding has closed.",
      { gap: 12 }
    );
    this.panel({
      label: "Order",
      lines: [
        `Order ${r.meta.orderId} · ${r.meta.repository} · generated ${r.meta.generatedAtLabel} · report version ${r.version}.`,
        "The report was produced automatically from the repository content. No source code is retained after the report is built.",
      ],
    });
    this.para(
      "Questions about a specific finding can be sent to reports@axionventures.com.au and are answered within two business days.",
      { size: 8.8, color: MUTED, gap: 0 }
    );
  }

  footers() {
    const total = this.doc.pages.length;
    this.doc.pages.forEach((page, index) => {
      if (index === 0) return; // cover has its own footer band
      const y = PAGE_H - 30;
      this.doc.page = page;
      this.doc.line(M, y - 12, PAGE_W - M, y - 12, { color: RULE, lineWidth: 0.4 });
      this.doc.text(M, y, "Ship Readiness · Axion Ventures · shipreadiness.axionventures.com.au", {
        font: "mono",
        size: 7,
        color: MUTED,
      });
      const label = `Page ${index + 1} of ${total}`;
      this.doc.text(PAGE_W - M - textWidth(label, "mono", 7), y, label, {
        font: "mono",
        size: 7,
        color: MUTED,
      });
    });
    this.doc.page = this.doc.pages[this.doc.pages.length - 1];
  }
}

function formatBytes(bytes) {
  if (!bytes || bytes < 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Render a report model to PDF bytes.
 * @param {object} report from buildReport()
 * @returns {Uint8Array}
 */
export function renderReportPdf(report) {
  const doc = new PdfDocument({
    title: `Ship Readiness report — ${report.meta.repository}`,
    author: "Axion Ventures",
    subject: `Repository risk report for ${report.meta.repository}`,
  });

  const renderer = new Renderer(doc, report);
  renderer.cover();
  renderer.summarySection();
  renderer.scopeSection();
  renderer.findingsSection();
  renderer.planSection();
  renderer.inventorySection();
  renderer.closingSection();
  renderer.footers();

  return doc.toBytes();
}
