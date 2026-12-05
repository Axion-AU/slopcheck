/* Low-level PDF layout engine for Slopcheck reports.
 *
 * Manages page pagination, cover sheet, headers, footers, wrapped text blocks,
 * shaded callout panels and multi-page tables using PdfDocument.
 */

import { PdfDocument, textWidth, wrapText } from "../pdf/pdf.js";

export const M = 46;
export const PAGE_W = 595.28;
export const PAGE_H = 841.89;
export const CONTENT_W = PAGE_W - M * 2;
export const FOOTER_SPACE = 58;

export const INK = [0.031, 0.043, 0.063];
export const ACCENT = [0.369, 0.918, 0.831];
export const ACCENT_DARK = [0.09, 0.42, 0.38];
export const TEXT = [0.11, 0.13, 0.16];
export const BODY = [0.29, 0.33, 0.37];
export const MUTED = [0.46, 0.51, 0.56];
export const RULE = [0.85, 0.87, 0.89];
export const PANEL = [0.96, 0.972, 0.976];

export const SEVERITY_COLOUR = {
  high: [0.78, 0.16, 0.16],
  medium: [0.68, 0.46, 0.03],
  low: [0.22, 0.4, 0.72],
};

export function severityColour(level) {
  return SEVERITY_COLOUR[(level || "").toLowerCase()] || MUTED;
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export class PdfLayout {
  constructor(report) {
    this.report = report;
    this.doc = new PdfDocument({
      title: `Slopcheck report - ${report.meta.repository}`,
      author: "Axion Ventures",
      subject: `Repository assessment report for ${report.meta.repository}`,
    });
    this.y = M;
    this.started = false;
    this.anchors = [];
  }

  recordSection(id, title) {
    this.anchors.push({
      id,
      title,
      pageIndex: Math.max(0, this.doc.pages.length - 1),
      pageNumber: this.doc.pages.length,
      topY: Math.max(40, this.y - 4),
    });
  }

  linkPara(label, url, { size = 8.4, color = ACCENT_DARK, indent = 10, gap = 4 } = {}) {
    const width = CONTENT_W - indent;
    const lines = wrapText(label, { font: "mono", size, maxWidth: width });
    const lineHeight = size * 1.4;
    for (const line of lines) {
      this.ensure(lineHeight + 2);
      const x = M + indent;
      const topY = this.y;
      const w = this.doc.text(x, topY + size, line, { font: "mono", size, color });
      if (url && w > 0) {
        this.doc.addUriLink(x, topY, w, lineHeight, url);
      }
      this.y += lineHeight;
    }
    this.y += gap;
  }

  newContentPage() {
    this.doc.newPage();
    this.y = M;
    const { repository } = this.report.meta;
    this.doc.text(M, 34, repository, { font: "mono", size: 7.5, color: MUTED });
    const right = "Slopcheck report";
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

  heading(text, kicker, keepWith = 90) {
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
        const offset = col.align === "right" ? widths[i] - 4 - textWidth(label, "mono", 7) : 4;
        this.doc.text(x + offset, this.y + 12, label, { font: "mono", size: 7, color: headerColour });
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
          const offset = cell.align === "right" ? widths[i] - 4 - textWidth(line, cell.font, size) : 4;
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

  cover() {
    const { doc } = this;
    const r = this.report;
    doc.fillRect(0, 0, PAGE_W, PAGE_H, INK);
    doc.fillRect(0, 0, PAGE_W, 4, ACCENT);

    doc.text(M, 78, "SLOPCHECK", { font: "mono", size: 9, color: ACCENT });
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

    const boxY = y + 40;
    doc.fillRect(M, boxY, CONTENT_W, 116, [0.06, 0.08, 0.11]);
    doc.fillRect(M, boxY, 3, 116, ACCENT);
    if (r.adjudicated) {
      doc.text(M + 24, boxY + 28, "ASSESSMENT VERDICT", { font: "mono", size: 7.5, color: [0.55, 0.62, 0.7] });
      doc.text(M + 24, boxY + 60, r.adjudicated.verdictLabel || r.decisionPosture.label, {
        font: "bold",
        size: 24,
        color: ACCENT,
      });
      const vLines = wrapText(r.adjudicated.verdictSummary || r.decisionPosture.guidance, {
        font: "regular",
        size: 9,
        maxWidth: CONTENT_W - 48,
      });
      let vy = boxY + 80;
      for (const line of vLines.slice(0, 2)) {
        doc.text(M + 24, vy, line, { font: "regular", size: 9, color: [0.82, 0.87, 0.92] });
        vy += 13;
      }
    } else {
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
    }

    if (!r.adjudicated) {
      const headlineLines = wrapText(r.summary.headline, { font: "regular", size: 11.5, maxWidth: CONTENT_W });
      let hy = boxY + 148;
      for (const line of headlineLines.slice(0, 3)) {
        doc.text(M, hy, line, { font: "bold", size: 11.5, color: [0.86, 0.89, 0.93] });
        hy += 16;
      }

      const ticketCount = r.backlog && Array.isArray(r.backlog.tickets) ? r.backlog.tickets.length : r.summary.totals.findings;
      const totalHours = r.backlog && r.backlog.totalEffort
        ? `${r.backlog.totalEffort.min}-${r.backlog.totalEffort.max} h`
        : `${r.plan.total.min}-${r.plan.total.max} h`;
      const facts = [
        ["FINDINGS", String(r.summary.totals.findings)],
        ["TICKETS", String(ticketCount)],
        ["REMEDIATION", totalHours],
        ["FILES READ", String(r.coverage.analysedFiles)],
      ];
      let fx = M;
      const factY = hy + 26;
      for (const [label, value] of facts) {
        doc.text(fx, factY, label, { font: "mono", size: 7, color: [0.5, 0.58, 0.66] });
        doc.text(fx, factY + 20, value, { font: "bold", size: 15, color: [0.9, 0.93, 0.96] });
        fx += CONTENT_W / 4;
      }

      if (r.decisionPosture) {
        const postureY = factY + 56;
        doc.text(M, postureY, "ENGINEERING POSTURE", { font: "mono", size: 7, color: ACCENT });
        doc.text(M, postureY + 16, r.decisionPosture.label, { font: "bold", size: 12, color: [0.94, 0.96, 0.98] });
        const pLines = wrapText(r.decisionPosture.guidance, { font: "regular", size: 8.6, maxWidth: CONTENT_W });
        let py = postureY + 32;
        for (const line of pLines.slice(0, 3)) {
          doc.text(M, py, line, { font: "regular", size: 8.6, color: [0.7, 0.76, 0.82] });
          py += 12;
        }
      }
    } else {
      const totalHours = r.backlog && r.backlog.totalEffort
        ? `${r.backlog.totalEffort.min}-${r.backlog.totalEffort.max} h`
        : `${r.plan.total.min}-${r.plan.total.max} h`;
      const facts = [
        ["FIX NOW", String(r.adjudicated.counts.fixNow)],
        ["INVESTIGATE", String(r.adjudicated.counts.investigate)],
        ["EST. EFFORT", totalHours],
        ["FILES READ", String(r.coverage.analysedFiles)],
      ];
      let fx = M;
      const factY = boxY + 150;
      for (const [label, value] of facts) {
        doc.text(fx, factY, label, { font: "mono", size: 7, color: [0.5, 0.58, 0.66] });
        doc.text(fx, factY + 20, value, { font: "bold", size: 15, color: [0.9, 0.93, 0.96] });
        fx += CONTENT_W / 4;
      }
      if (r.adjudicated.nextAction) {
        const nextY = factY + 58;
        doc.text(M, nextY, "FIRST RECOMMENDED STEP", { font: "mono", size: 7, color: ACCENT });
        const titleLinesNext = wrapText(r.adjudicated.nextAction.title, {
          font: "bold",
          size: 11,
          maxWidth: CONTENT_W,
        }).slice(0, 2);
        let ty = nextY + 16;
        for (const tline of titleLinesNext) {
          doc.text(M, ty, tline, { font: "bold", size: 11, color: [0.94, 0.96, 0.98] });
          ty += 14;
        }
        const aLines = wrapText(r.adjudicated.nextAction.action, { font: "regular", size: 8.6, maxWidth: CONTENT_W });
        let ay = ty + 2;
        for (const line of aLines.slice(0, 3)) {
          doc.text(M, ay, line, { font: "regular", size: 8.6, color: [0.7, 0.76, 0.82] });
          ay += 12;
        }
      }
    }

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

  footers() {
    const total = this.doc.pages.length;
    this.doc.pages.forEach((page, index) => {
      if (index === 0) return;
      const y = PAGE_H - 30;
      this.doc.page = page;
      this.doc.line(M, y - 12, PAGE_W - M, y - 12, { color: RULE, lineWidth: 0.4 });
      this.doc.text(M, y, "Slopcheck · Axion Ventures · slopcheck.axionventures.com.au", {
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
