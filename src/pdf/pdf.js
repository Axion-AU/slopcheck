/* Minimal PDF writer.
 *
 * Pure, dependency-free ES module. Runs in a Worker and under node --test.
 * No external service, no font files: base-14 fonts only (Helvetica,
 * Helvetica-Bold, Helvetica-Oblique, Courier, Courier-Bold).
 *
 * Coordinates are given top-down (y = 0 at the top of the page) and converted
 * to PDF's bottom-left origin internally, because every layout calculation a
 * human writes is easier top-down.
 *
 * Text is written as hex strings in WinAnsi (latin-1) so no escaping rules and
 * no encoding surprises. Content streams are left uncompressed: a 10 page
 * report is well under 200 KB either way, and an uncompressed stream can be
 * asserted on directly in tests.
 */

const PAGE_SIZES = {
  a4: { width: 595.28, height: 841.89 },
};

/* Base-14 advance widths, units of 1/1000 em. ASCII 32..126. Values outside
 * this range fall back to 556 (the Helvetica digit width), which is a safe
 * approximation for the few typographic characters we map anyway. */
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

const HELVETICA_BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** Characters that appear in our own copy but not in latin-1. */
const LATIN1_MAP = new Map([
  [0x2014, 0x2d], // em dash
  [0x2013, 0x2d], // en dash
  [0x2018, 0x27], // left single quote
  [0x2019, 0x27], // right single quote
  [0x201c, 0x22], // left double quote
  [0x201d, 0x22], // right double quote
  [0x2026, 0x2e], // ellipsis
  [0x00a0, 0x20], // non-breaking space
  [0x00b7, 0x2e], // middle dot
  [0x2192, 0x3e], // right arrow
  [0x2265, 0x3e], // greater-or-equal
  [0x2264, 0x3c], // less-or-equal
  [0x2713, 0x76], // check mark
]);

export const FONTS = {
  regular: { name: "F1", family: "Helvetica", widths: HELVETICA_WIDTHS },
  bold: { name: "F2", family: "Helvetica-Bold", widths: HELVETICA_BOLD_WIDTHS },
  italic: { name: "F3", family: "Helvetica-Oblique", widths: HELVETICA_WIDTHS },
  mono: { name: "F4", family: "Courier", widths: null },
  monoBold: { name: "F5", family: "Courier-Bold", widths: null },
};

function widthTableFor(font) {
  return FONTS[font] || FONTS.regular;
}

function charWidth(code, font) {
  const entry = widthTableFor(font);
  if (!entry.widths) return 600;
  if (code >= 32 && code <= 126) return entry.widths[code - 32];
  return 556;
}

/** Advance width of a string in points at a given size. */
export function textWidth(text, font = "regular", size = 10) {
  let total = 0;
  for (const char of String(text)) {
    total += charWidth(char.codePointAt(0), font);
  }
  return (total * size) / 1000;
}

/** Convert a JS string to latin-1 bytes, mapping typographic characters. */
export function toLatin1(text) {
  const source = String(text);
  const out = new Uint8Array(source.length);
  let n = 0;
  for (const char of source) {
    let code = char.codePointAt(0);
    if (code > 0xff) code = LATIN1_MAP.get(code) ?? 0x3f; // '?'
    out[n++] = code;
  }
  return out.subarray(0, n);
}

function hex(bytes) {
  let s = "";
  for (const byte of bytes) s += byte.toString(16).padStart(2, "0").toUpperCase();
  return s;
}

function num(value) {
  if (!Number.isFinite(value)) return "0";
  return String(Math.round(value * 1000) / 1000);
}

/** Greedy word wrap. Words longer than the line are hard-broken. */
export function wrapText(text, { font = "regular", size = 10, maxWidth = 500 } = {}) {
  const paragraphs = String(text ?? "").split("\n");
  const lines = [];
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (textWidth(candidate, font, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      if (textWidth(word, font, size) <= maxWidth) {
        line = word;
      } else {
        let chunk = "";
        for (const char of word) {
          if (textWidth(chunk + char, font, size) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = char;
          } else {
            chunk += char;
          }
        }
        line = chunk;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

export class PdfDocument {
  constructor({ size = "a4", width, height, title = "", author = "", subject = "" } = {}) {
    const dims = PAGE_SIZES[size] || PAGE_SIZES.a4;
    this.width = width || dims.width;
    this.height = height || dims.height;
    this.title = title;
    this.author = author;
    this.subject = subject;
    this.pages = [];
    this.page = null;
    this.newPage();
  }

  newPage() {
    this.page = { ops: [], annots: [] };
    this.pages.push(this.page);
    return this.pages.length;
  }

  get pageCount() {
    return this.pages.length;
  }

  /** Attach an external URI clickable link over top-down box (x, y, w, h). */
  addUriLink(x, y, w, h, uri) {
    if (!this.page || !uri) return;
    const x1 = num(x);
    const y1 = num(this.height - y - h);
    const x2 = num(x + w);
    const y2 = num(this.height - y);
    const safeUri = String(uri).replace(/[()\\]/g, "\\$&");
    this.page.annots.push({ kind: "uri", rect: `[${x1} ${y1} ${x2} ${y2}]`, uri: safeUri });
  }

  /** Attach an internal /GoTo page link over top-down box (x, y, w, h). */
  addInternalLink(x, y, w, h, targetPageIndex, targetTopY = 50) {
    if (!this.page || !Number.isInteger(targetPageIndex) || targetPageIndex < 0) return;
    const x1 = num(x);
    const y1 = num(this.height - y - h);
    const x2 = num(x + w);
    const y2 = num(this.height - y);
    this.page.annots.push({
      kind: "goto",
      rect: `[${x1} ${y1} ${x2} ${y2}]`,
      targetPageIndex,
      targetBottomY: num(this.height - targetTopY),
    });
  }

  /** Draw text with the baseline at `y` points from the top. */
  text(x, y, value, { font = "regular", size = 10, color = [0.1, 0.1, 0.1] } = {}) {
    const str = String(value ?? "");
    if (!str) return 0;
    const def = widthTableFor(font);
    const stream = this.page.ops;
    stream.push(
      `BT /${def.name} ${num(size)} Tf ${num(color[0])} ${num(color[1])} ${num(color[2])} rg ` +
        `${num(x)} ${num(this.height - y)} Td <${hex(toLatin1(str))}> Tj ET`
    );
    return textWidth(str, font, size);
  }

  /** Fill a rectangle with the top-left corner at (x, y). */
  fillRect(x, y, w, h, color) {
    this.page.ops.push(
      `${num(color[0])} ${num(color[1])} ${num(color[2])} rg ` +
        `${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re f`
    );
  }

  strokeRect(x, y, w, h, { color = [0.8, 0.8, 0.8], lineWidth = 0.5 } = {}) {
    this.page.ops.push(
      `${num(color[0])} ${num(color[1])} ${num(color[2])} RG ${num(lineWidth)} w ` +
        `${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re S`
    );
  }

  line(x1, y1, x2, y2, { color = [0.85, 0.85, 0.85], lineWidth = 0.5, dashed = false } = {}) {
    const dash = dashed ? "[3 2] 0 d " : "[] 0 d ";
    this.page.ops.push(
      `${dash}${num(color[0])} ${num(color[1])} ${num(color[2])} RG ${num(lineWidth)} w ` +
        `${num(x1)} ${num(this.height - y1)} m ${num(x2)} ${num(this.height - y2)} l S` +
        (dashed ? " [] 0 d" : "")
    );
  }

  /** Draw a rounded rectangle with top-left corner at (x, y). */
  roundRect(x, y, w, h, r = 4, { fill = null, stroke = null, lineWidth = 0.7 } = {}) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    const k = rad * 0.5522847498;
    const x0 = x;
    const x1 = x + w;
    const yTop = this.height - y;
    const yBot = this.height - (y + h);
    const path = [
      `${num(x0 + rad)} ${num(yTop)} m`,
      `${num(x1 - rad)} ${num(yTop)} l`,
      `${num(x1 - rad + k)} ${num(yTop)} ${num(x1)} ${num(yTop - rad + k)} ${num(x1)} ${num(yTop - rad)} c`,
      `${num(x1)} ${num(yBot + rad)} l`,
      `${num(x1)} ${num(yBot + rad - k)} ${num(x1 - rad + k)} ${num(yBot)} ${num(x1 - rad)} ${num(yBot)} c`,
      `${num(x0 + rad)} ${num(yBot)} l`,
      `${num(x0 + rad - k)} ${num(yBot)} ${num(x0)} ${num(yBot + rad - k)} ${num(x0)} ${num(yBot + rad)} c`,
      `${num(x0)} ${num(yTop - rad)} l`,
      `${num(x0)} ${num(yTop - rad + k)} ${num(x0 + rad - k)} ${num(yTop)} ${num(x0 + rad)} ${num(yTop)} c`,
    ].join(" ");
    const ops = [];
    if (fill && stroke) {
      ops.push(`${num(fill[0])} ${num(fill[1])} ${num(fill[2])} rg ${num(stroke[0])} ${num(stroke[1])} ${num(stroke[2])} RG ${num(lineWidth)} w ${path} B`);
    } else if (fill) {
      ops.push(`${num(fill[0])} ${num(fill[1])} ${num(fill[2])} rg ${path} f`);
    } else if (stroke) {
      ops.push(`${num(stroke[0])} ${num(stroke[1])} ${num(stroke[2])} RG ${num(lineWidth)} w ${path} S`);
    }
    if (ops.length) this.page.ops.push(ops.join(" "));
  }

  /** Draw a circle centred at top-down (cx, cy). */
  circle(cx, cy, r, { fill = null, stroke = null, lineWidth = 0.7 } = {}) {
    const k = r * 0.5522847498;
    const cyPdf = this.height - cy;
    const path = [
      `${num(cx)} ${num(cyPdf + r)} m`,
      `${num(cx + k)} ${num(cyPdf + r)} ${num(cx + r)} ${num(cyPdf + k)} ${num(cx + r)} ${num(cyPdf)} c`,
      `${num(cx + r)} ${num(cyPdf - k)} ${num(cx + k)} ${num(cyPdf - r)} ${num(cx)} ${num(cyPdf - r)} c`,
      `${num(cx - k)} ${num(cyPdf - r)} ${num(cx - r)} ${num(cyPdf - k)} ${num(cx - r)} ${num(cyPdf)} c`,
      `${num(cx - r)} ${num(cyPdf + k)} ${num(cx - k)} ${num(cyPdf + r)} ${num(cx)} ${num(cyPdf + r)} c`,
    ].join(" ");
    if (fill && stroke) {
      this.page.ops.push(`${num(fill[0])} ${num(fill[1])} ${num(fill[2])} rg ${num(stroke[0])} ${num(stroke[1])} ${num(stroke[2])} RG ${num(lineWidth)} w ${path} B`);
    } else if (fill) {
      this.page.ops.push(`${num(fill[0])} ${num(fill[1])} ${num(fill[2])} rg ${path} f`);
    } else if (stroke) {
      this.page.ops.push(`${num(stroke[0])} ${num(stroke[1])} ${num(stroke[2])} RG ${num(lineWidth)} w ${path} S`);
    }
  }

  /** Draw a vector arrow from (x1, y1) to (x2, y2) in top-down coordinates. */
  arrow(x1, y1, x2, y2, { color = [0.35, 0.42, 0.48], lineWidth = 1.0, dashed = false, headSize = 5 } = {}) {
    this.line(x1, y1, x2, y2, { color, lineWidth, dashed });
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ux = dx / len;
    const uy = dy / len;
    const bx = x2 - ux * headSize;
    const by = y2 - uy * headSize;
    const px = -uy * (headSize * 0.55);
    const py = ux * (headSize * 0.55);
    const p1x = bx + px;
    const p1y = by + py;
    const p2x = bx - px;
    const p2y = by - py;
    this.page.ops.push(
      `${num(color[0])} ${num(color[1])} ${num(color[2])} rg ` +
        `${num(x2)} ${num(this.height - y2)} m ${num(p1x)} ${num(this.height - p1y)} l ${num(p2x)} ${num(this.height - p2y)} l f`
    );
  }

  /** Draw centred text at horizontal midpoint cx and baseline y. */
  textCentered(cx, y, value, opts = {}) {
    const font = opts.font || "regular";
    const size = opts.size || 10;
    const w = textWidth(String(value ?? ""), font, size);
    return this.text(cx - w / 2, y, value, opts);
  }

  /** Draw a compact status pill/badge at top-left (x, y). Returns badge width. */
  badge(x, y, label, { bg = [0.92, 0.94, 0.96], fg = [0.18, 0.22, 0.28], font = "monoBold", size = 7.2, padX = 6, padY = 3 } = {}) {
    const str = String(label || "");
    const w = textWidth(str, font, size) + padX * 2;
    const h = size + padY * 2;
    this.roundRect(x, y, w, h, 3, { fill: bg });
    this.text(x + padX, y + padY + size - 0.8, str, { font, size, color: fg });
    return w;
  }

  /** Serialise to bytes. */
  toBytes() {
    const stringChunks = [];
    let offset = 0;
    const push = (value) => {
      const bytes = typeof value === "string" ? toLatin1(value) : value;
      stringChunks.push(bytes);
      offset += bytes.length;
    };

    const fontEntries = Object.entries(FONTS);
    const fontId = (index) => 3 + index;
    const contentId = (pageIndex) => 3 + fontEntries.length + pageIndex * 2;
    const pageId = (pageIndex) => contentId(pageIndex) + 1;
    const baseObjectCount = 2 + fontEntries.length + this.pages.length * 2;

    const allAnnots = [];
    const pageAnnotIds = this.pages.map((page) =>
      (page.annots || []).map((a) => {
        const id = baseObjectCount + allAnnots.length + 1;
        allAnnots.push(a);
        return id;
      })
    );

    const objectCount = baseObjectCount + allAnnots.length;
    const infoId = objectCount + 1;

    const objects = new Array(objectCount);
    objects[0] =
      "<< /Type /Catalog /Pages 2 0 R >>";
    objects[1] =
      `<< /Type /Pages /Count ${this.pages.length} /Kids [${this.pages
        .map((_, i) => `${pageId(i)} 0 R`)
        .join(" ")}] >>`;

    const fontResource = fontEntries
      .map(([, def], index) => `/${def.name} ${fontId(index)} 0 R`)
      .join(" ");
    for (let i = 0; i < fontEntries.length; i++) {
      const def = fontEntries[i][1];
      objects[fontId(i) - 1] =
        `<< /Type /Font /Subtype /Type1 /BaseFont /${def.family} /Encoding /WinAnsiEncoding >>`;
    }

    this.pages.forEach((page, index) => {
      const content = page.ops.join("\n");
      const contentBytes = toLatin1(content);
      objects[contentId(index) - 1] = {
        head: `<< /Length ${contentBytes.length} >>\nstream\n`,
        body: contentBytes,
        tail: "\nendstream",
      };
      const annotsList = pageAnnotIds[index];
      const annotsEntry = annotsList.length > 0 ? ` /Annots [${annotsList.map((id) => `${id} 0 R`).join(" ")}]` : "";
      objects[pageId(index) - 1] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] ` +
        `/Resources << /Font << ${fontResource} >> >>${annotsEntry} /Contents ${contentId(index)} 0 R >>`;
    });

    allAnnots.forEach((a, idx) => {
      const targetObj = baseObjectCount + idx;
      if (a.kind === "uri") {
        objects[targetObj] =
          `<< /Type /Annot /Subtype /Link /Rect ${a.rect} /Border [0 0 0] /A << /S /URI /URI (${a.uri}) >> >>`;
      } else {
        const destPage = Math.min(this.pages.length - 1, Math.max(0, a.targetPageIndex));
        objects[targetObj] =
          `<< /Type /Annot /Subtype /Link /Rect ${a.rect} /Border [0 0 0] /Dest [${pageId(destPage)} 0 R /XYZ null ${a.targetBottomY} null] >>`;
      }
    });

    const infoParts = [];
    if (this.title) infoParts.push(`/Title <${hex(toLatin1(this.title))}>`);
    if (this.author) infoParts.push(`/Author <${hex(toLatin1(this.author))}>`);
    if (this.subject) infoParts.push(`/Subject <${hex(toLatin1(this.subject))}>`);
    const totalObjects = objectCount + (infoParts.length ? 1 : 0);
    if (infoParts.length) objects[objectCount] = `<< ${infoParts.join(" ")} >>`;

    push("%PDF-1.4\n");
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // binary marker

    const offsets = [];
    for (let i = 0; i < totalObjects; i++) {
      offsets.push(offset);
      push(`${i + 1} 0 obj\n`);
      const body = objects[i];
      if (body && typeof body === "object") {
        push(body.head);
        push(body.body);
        push(body.tail);
      } else {
        push(body ?? "");
      }
      push("\nendobj\n");
    }

    const startxref = offset;
    push(`xref\n0 ${totalObjects + 1}\n`);
    push("0000000000 65535 f \n");
    for (const entry of offsets) {
      push(`${String(entry).padStart(10, "0")} 00000 n \n`);
    }
    push(
      `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R` +
        (infoParts.length ? ` /Info ${infoId} 0 R` : "") +
        ` >>\nstartxref\n${startxref}\n%%EOF\n`
    );

    const total = stringChunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of stringChunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}
