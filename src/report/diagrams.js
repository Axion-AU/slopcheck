/* Reusable deterministic vector visualisations for SlopCheck PDF reports.
 *
 * Every visualisation derives from the canonical report model, checks a
 * deletion-test guard (omitting itself when data would not clarify anything
 * beyond plain text), ensures sufficient vertical room before drawing so it
 * never splits across a page boundary, and uses WCAG AA accessible contrast.
 */

import { textWidth, wrapText } from "../pdf/pdf.js";
import { ACCENT_DARK, BODY, CONTENT_W, M, MUTED, PANEL, RULE, TEXT } from "./pdf-renderer.js";

const TONE = {
  "Fix now": { bg: [0.99, 0.92, 0.92], fg: [0.65, 0.12, 0.12], border: [0.85, 0.25, 0.25] },
  Investigate: { bg: [0.99, 0.95, 0.87], fg: [0.55, 0.33, 0.02], border: [0.82, 0.56, 0.12] },
  Simplify: { bg: [0.92, 0.96, 0.99], fg: [0.11, 0.34, 0.58], border: [0.28, 0.52, 0.78] },
  "Improve later": { bg: [0.93, 0.95, 0.97], fg: [0.24, 0.3, 0.37], border: [0.65, 0.7, 0.76] },
  "Working well": { bg: [0.89, 0.97, 0.95], fg: [0.06, 0.38, 0.34], border: [0.12, 0.55, 0.48] },
  "Partial coverage": { bg: [0.99, 0.95, 0.87], fg: [0.55, 0.33, 0.02], border: [0.82, 0.56, 0.12] },
  "Not applicable": { bg: [0.94, 0.95, 0.96], fg: [0.42, 0.46, 0.52], border: [0.78, 0.81, 0.85] },
};

function toneForStatus(status) {
  return TONE[status] || TONE["Improve later"];
}

function truncateLabel(str, maxWidth, font = "bold", size = 8.4) {
  const clean = String(str || "").trim();
  if (textWidth(clean, font, size) <= maxWidth) return clean;
  let out = clean;
  while (out.length > 3 && textWidth(`${out}...`, font, size) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}...`;
}

/**
 * 1. Four-area assessment summary strip (Engineering, Design, Copywriting, Product).
 */
export function renderAssessmentSummaryVisual(pdf, report) {
  const areas = report?.triaged?.areas;
  if (!Array.isArray(areas) || areas.length === 0) {
    return { id: "assessment-summary", rendered: false, reason: "No area summary available." };
  }

  const gap = 8;
  const cols = 2;
  const cardW = (CONTENT_W - gap) / cols;
  const cardH = 54;
  const rows = Math.ceil(areas.length / cols);
  const totalH = rows * cardH + (rows - 1) * gap + 10;

  pdf.ensure(totalH);
  const startY = pdf.y;

  areas.forEach((area, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = M + col * (cardW + gap);
    const y = startY + row * (cardH + gap);
    const tone = toneForStatus(area.status);

    pdf.doc.roundRect(x, y, cardW, cardH, 4, { fill: [0.988, 0.992, 0.994], stroke: RULE, lineWidth: 0.65 });

    pdf.doc.text(x + 10, y + 17, truncateLabel(area.label, cardW - 95, "bold", 9.2), {
      font: "bold",
      size: 9.2,
      color: TEXT,
    });

    const badgeW = textWidth(area.status, "monoBold", 7) + 12;
    pdf.doc.badge(x + cardW - badgeW - 8, y + 7, area.status, {
      bg: tone.bg,
      fg: tone.fg,
      size: 7,
      padX: 6,
      padY: 3,
    });

    const areaTickets = Array.isArray(report?.backlog?.tickets)
      ? report.backlog.tickets.filter((t) => (t.area || "engineering") === area.id)
      : [];
    let detailLine;
    if (!area.applicable) {
      detailLine = "Not applicable to this type of software.";
    } else if (area.confirmedCount === 0 && area.simplificationCount === 0 && area.inferredCount === 0) {
      detailLine = area.gapCount > 0 ? "Check incomplete coverage details." : "No urgent fixes or simplifications flagged.";
    } else {
      const parts = [];
      if (area.confirmedCount > 0) parts.push(`${area.confirmedCount} fix now`);
      if (area.inferredCount > 0) parts.push(`${area.inferredCount} to check`);
      if (area.simplificationCount > 0) parts.push(`${area.simplificationCount} to simplify`);
      if (areaTickets.length > 0) {
        // The prefix counts tickets, so the breakdown must count the same tickets.
        const countKind = (kind) => areaTickets.filter((t) => t.kind === kind).length;
        const fixTickets = countKind("remediation");
        const checkTickets = countKind("investigation");
        const simplifyTickets = countKind("simplification");
        const otherTickets = areaTickets.length - fixTickets - checkTickets - simplifyTickets;
        const ticketParts = [];
        if (fixTickets > 0) ticketParts.push(`${fixTickets} fix now`);
        if (checkTickets > 0) ticketParts.push(`${checkTickets} to check`);
        if (simplifyTickets > 0) ticketParts.push(`${simplifyTickets} to simplify`);
        if (otherTickets > 0) ticketParts.push(`${otherTickets} other`);
        detailLine = `${areaTickets.length} ticket${areaTickets.length === 1 ? "" : "s"} (${ticketParts.join(", ")})`;
      } else {
        detailLine = parts.join("  |  ");
      }
    }
    const wrapped = wrapText(detailLine, { font: "regular", size: 8.2, maxWidth: cardW - 20 });
    wrapped.slice(0, 2).forEach((ln, idx) => {
      pdf.doc.text(x + 10, y + 32 + idx * 11, ln, { font: "regular", size: 8.2, color: BODY });
    });
  });

  pdf.y = startY + rows * cardH + (rows - 1) * gap + 10;
  return { id: "assessment-summary", rendered: true, reason: "Shows status across all four assessment areas." };
}

/**
 * 2. Application overview diagram showing main responsibilities and how they connect.
 */
export function renderApplicationOverviewDiagram(pdf, report) {
  const resp = report?.productModel?.responsibilities;
  if (!resp || !Array.isArray(resp.nodes) || resp.nodes.length < 2) {
    return { id: "application-overview", rendered: false, reason: "Fewer than 2 responsibility groups identified." };
  }

  const nodes = resp.nodes.slice(0, 6);
  const cols = Math.min(3, nodes.length);
  const rows = Math.ceil(nodes.length / cols);
  const hGap = 18;
  const vGap = 20;
  const boxW = (CONTENT_W - (cols - 1) * hGap) / cols;
  const boxH = 42;
  const headerH = 22;
  const totalH = headerH + rows * boxH + (rows - 1) * vGap + 12;

  pdf.ensure(totalH + 8);
  const topY = pdf.y;

  pdf.doc.line(M, topY, M + CONTENT_W, topY, { color: RULE, lineWidth: 0.6 });
  pdf.doc.text(M, topY + 13, "HOW THE MAIN PARTS OF YOUR APP CONNECT", {
    font: "monoBold",
    size: 7.4,
    color: ACCENT_DARK,
  });

  const positions = new Map();
  nodes.forEach((n, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = M + col * (boxW + hGap);
    const y = topY + headerH + row * (boxH + vGap);
    positions.set(n.id, { x, y, cx: x + boxW / 2, cy: y + boxH / 2 });
  });

  // Draw edges underneath boxes
  for (const [fromId, toId] of resp.edges || []) {
    const a = positions.get(fromId);
    const b = positions.get(toId);
    if (!a || !b) continue;
    if (Math.abs(a.y - b.y) < 5) {
      const left = a.x < b.x;
      pdf.doc.arrow(left ? a.x + boxW : a.x, a.cy, left ? b.x - 2 : b.x + boxW + 2, b.cy, {
        color: [0.4, 0.48, 0.55],
        lineWidth: 0.9,
      });
    } else {
      const upper = a.y < b.y;
      pdf.doc.arrow(a.cx, upper ? a.y + boxH : a.y, b.cx, upper ? b.y - 2 : b.y + boxH + 2, {
        color: [0.4, 0.48, 0.55],
        lineWidth: 0.9,
      });
    }
  }

  for (const n of nodes) {
    const pos = positions.get(n.id);
    pdf.doc.roundRect(pos.x, pos.y, boxW, boxH, 4, {
      fill: [1, 1, 1],
      stroke: [0.68, 0.75, 0.8],
      lineWidth: 0.8,
    });
    pdf.doc.textCentered(pos.cx, pos.y + 17, truncateLabel(n.label, boxW - 14, "bold", 8.8), {
      font: "bold",
      size: 8.8,
      color: TEXT,
    });
    pdf.doc.textCentered(pos.cx, pos.y + 31, truncateLabel(n.detail, boxW - 14, "regular", 7.6), {
      font: "regular",
      size: 7.6,
      color: MUTED,
    });
  }

  pdf.doc.line(M, topY + totalH - 2, M + CONTENT_W, topY + totalH - 2, { color: RULE, lineWidth: 0.5 });
  pdf.y = topY + totalH + 8;
  return { id: "application-overview", rendered: true, reason: "Clarifies main application responsibilities and connections." };
}

/**
 * 3. User journey flow diagram (or Current vs Proposed comparison when simplification exists).
 */
export function renderUserJourneyDiagram(pdf, report) {
  const jg = report?.productModel?.journeyGraph;
  if (!jg || !Array.isArray(jg.nodes) || jg.nodes.length < 2 || !Array.isArray(jg.edges) || jg.edges.length === 0) {
    return { id: "user-journey", rendered: false, reason: "Insufficient static route connections to draw a meaningful journey." };
  }

  const nodeMap = new Map(jg.nodes.map((n) => [n.id, n]));
  const comp = jg.existingVsProposed;

  if (comp && Array.isArray(comp.current) && comp.current.length >= 3) {
    const rowH = 52;
    const totalH = 24 + rowH * 2 + 12;
    pdf.ensure(totalH + 8);
    const topY = pdf.y;

    pdf.doc.line(M, topY, M + CONTENT_W, topY, { color: RULE, lineWidth: 0.6 });
    pdf.doc.text(M, topY + 13, "USER JOURNEY: CURRENT PATH VS SIMPLIFICATION PROPOSAL", {
      font: "monoBold",
      size: 7.4,
      color: ACCENT_DARK,
    });

    const drawFlowRow = (routeList, y, rowLabel, isProposed) => {
      pdf.doc.text(M, y + 10, rowLabel, {
        font: "bold",
        size: 8.2,
        color: isProposed ? ACCENT_DARK : BODY,
      });
      const steps = routeList.slice(0, 5);
      const arrowGap = 16;
      const boxW = (CONTENT_W - (steps.length - 1) * arrowGap) / steps.length;
      const boxY = y + 16;
      const boxH = 34;

      steps.forEach((route, idx) => {
        const node = nodeMap.get(route) || { label: route, isFlagged: false, isSafeguard: false };
        const x = M + idx * (boxW + arrowGap);
        const flagged = !isProposed && node.isFlagged;
        const fill = flagged ? [0.99, 0.95, 0.87] : isProposed ? [0.92, 0.98, 0.96] : [1, 1, 1];
        const stroke = flagged ? [0.82, 0.56, 0.12] : isProposed ? ACCENT_DARK : [0.72, 0.77, 0.82];
        pdf.doc.roundRect(x, boxY, boxW, boxH, 4, { fill, stroke, lineWidth: 0.8 });
        const title = node.isSafeguard ? `${node.label} [keep]` : flagged ? `${node.label} *` : node.label;
        pdf.doc.textCentered(x + boxW / 2, boxY + 15, truncateLabel(title, boxW - 10, "bold", 8), {
          font: "bold",
          size: 8,
          color: TEXT,
        });
        pdf.doc.textCentered(x + boxW / 2, boxY + 26, truncateLabel(route, boxW - 10, "mono", 7), {
          font: "mono",
          size: 7,
          color: MUTED,
        });
        if (idx < steps.length - 1) {
          pdf.doc.arrow(x + boxW + 2, boxY + boxH / 2, x + boxW + arrowGap - 2, boxY + boxH / 2, {
            color: isProposed ? ACCENT_DARK : [0.45, 0.5, 0.56],
            lineWidth: 0.9,
          });
        }
      });
    };

    drawFlowRow(comp.current, topY + 22, "Current journey (observed in source routes)", false);
    drawFlowRow(comp.proposed, topY + 22 + rowH + 6, "Proposed simplification (recommendation only; preserves safeguards)", true);

    pdf.doc.line(M, topY + totalH - 2, M + CONTENT_W, topY + totalH - 2, { color: RULE, lineWidth: 0.5 });
    pdf.y = topY + totalH + 8;
    return { id: "user-journey", rendered: true, reason: "Compares current mapped journey with proposed simplification." };
  }

  // Otherwise walk a real connected directed path over jg.edges (up to 5 steps)
  const edges = jg.edges.filter((e) => e && e.from && e.to && e.from !== e.to);
  let bestPath = [];
  const candidates = [];
  const rootEdge = edges.find((e) => e.from === "/");
  if (rootEdge) candidates.push("/");
  for (const e of edges) {
    if (!candidates.includes(e.from)) candidates.push(e.from);
  }
  for (const start of candidates.slice(0, 12)) {
    const path = [start];
    const visited = new Set([start]);
    let cur = start;
    while (path.length < 5) {
      const nextEdge = edges.find((e) => e.from === cur && !visited.has(e.to));
      if (!nextEdge) break;
      path.push(nextEdge.to);
      visited.add(nextEdge.to);
      cur = nextEdge.to;
    }
    if (path.length > bestPath.length) {
      bestPath = path;
      if (bestPath.length >= 5) break;
    }
  }
  const ordered = bestPath;
  if (ordered.length < 2) {
    return { id: "user-journey", rendered: false, reason: "Too few connected sequential edges to illustrate." };
  }

  const shortRoute = (route) => {
    if (!route || route.length <= 18) return route;
    const parts = route.split("/").filter(Boolean);
    return parts.length > 2 ? `.../${parts.slice(-2).join("/")}` : route;
  };

  const totalH = 68;
  pdf.ensure(totalH + 8);
  const topY = pdf.y;
  pdf.doc.line(M, topY, M + CONTENT_W, topY, { color: RULE, lineWidth: 0.6 });
  pdf.doc.text(M, topY + 13, "DISCOVERED SCREEN FLOW (FROM SOURCE ROUTES)", {
    font: "monoBold",
    size: 7.4,
    color: ACCENT_DARK,
  });

  const arrowGap = 14;
  const boxW = (CONTENT_W - (ordered.length - 1) * arrowGap) / ordered.length;
  const boxY = topY + 22;
  const boxH = 38;
  ordered.forEach((route, idx) => {
    const node = nodeMap.get(route) || { label: route, isSafeguard: false, isFlagged: false };
    const x = M + idx * (boxW + arrowGap);
    const fill = node.isSafeguard ? [0.91, 0.97, 0.95] : node.isFlagged ? [0.99, 0.95, 0.87] : [1, 1, 1];
    const stroke = node.isSafeguard ? ACCENT_DARK : node.isFlagged ? [0.82, 0.56, 0.12] : [0.72, 0.77, 0.82];
    pdf.doc.roundRect(x, boxY, boxW, boxH, 4, { fill, stroke, lineWidth: 0.8 });
    pdf.doc.textCentered(x + boxW / 2, boxY + 16, truncateLabel(shortRoute(node.label), boxW - 10, "bold", 8), {
      font: "bold",
      size: 8,
      color: TEXT,
    });
    pdf.doc.textCentered(x + boxW / 2, boxY + 28, truncateLabel(node.isSafeguard ? "Safeguard" : shortRoute(route), boxW - 10, "mono", 7), {
      font: "mono",
      size: 7,
      color: node.isSafeguard ? ACCENT_DARK : MUTED,
    });
    if (idx < ordered.length - 1) {
      pdf.doc.arrow(x + boxW + 2, boxY + boxH / 2, x + boxW + arrowGap - 2, boxY + boxH / 2, {
        color: [0.45, 0.5, 0.56],
        lineWidth: 0.9,
      });
    }
  });

  pdf.doc.line(M, topY + totalH - 2, M + CONTENT_W, topY + totalH - 2, { color: RULE, lineWidth: 0.5 });
  pdf.y = topY + totalH + 8;
  return { id: "user-journey", rendered: true, reason: "Shows connected screens and preserved safeguards." };
}

/**
 * 4. Before-and-after copywriting comparison cards.
 */
export function renderCopyComparisonVisual(pdf, report) {
  const copyItems = (report?.triaged?.items || []).filter(
    (i) => i.dimension === "copywriting" && i.evidence?.copy && i.triage?.status !== "suppressed"
  );
  if (copyItems.length === 0) {
    return { id: "copy-comparison", rendered: false, reason: "No copywriting findings to compare." };
  }

  const shown = copyItems.slice(0, 3);
  const colW = (CONTENT_W - 16) / 2;

  for (const item of shown) {
    const c = item.evidence.copy;
    const beforeLines = wrapText(`"${c.originalWording}"`, { font: "regular", size: 8.3, maxWidth: colW - 8 });
    const afterLines = wrapText(c.suggestedChange, { font: "regular", size: 8.3, maxWidth: colW - 8 });
    const keepLines = wrapText(`Preserve: ${c.mustPreserve}`, { font: "regular", size: 8, maxWidth: CONTENT_W - 8 });
    const bodyLines = Math.max(beforeLines.length, afterLines.length);
    const cardH = 30 + bodyLines * 11.5 + keepLines.length * 10.5 + 10;

    pdf.ensure(cardH + 8);
    const topY = pdf.y;
    pdf.doc.line(M, topY, M + CONTENT_W, topY, { color: RULE, lineWidth: 0.5 });
    pdf.doc.text(M, topY + 13, `${item.title} (${c.location})`, { font: "bold", size: 8.6, color: TEXT });

    const leftX = M;
    const rightX = M + 16 + colW;
    const colsY = topY + 22;
    pdf.doc.text(leftX, colsY + 7, "CURRENT WORDING", { font: "monoBold", size: 6.8, color: [0.65, 0.12, 0.12] });
    pdf.doc.text(rightX, colsY + 7, "RECOMMENDED CHANGE", { font: "monoBold", size: 6.8, color: ACCENT_DARK });

    beforeLines.forEach((ln, idx) => {
      pdf.doc.text(leftX, colsY + 19 + idx * 11.5, ln, { font: "regular", size: 8.3, color: BODY });
    });
    afterLines.forEach((ln, idx) => {
      pdf.doc.text(rightX, colsY + 19 + idx * 11.5, ln, { font: "regular", size: 8.3, color: TEXT });
    });

    const keepY = colsY + 20 + bodyLines * 11.5;
    keepLines.forEach((ln, idx) => {
      pdf.doc.text(M, keepY + idx * 10.5, ln, { font: "regular", size: 8, color: MUTED });
    });
    pdf.doc.line(M, topY + cardH - 2, M + CONTENT_W, topY + cardH - 2, { color: RULE, lineWidth: 0.4 });
    pdf.y = topY + cardH + 6;
  }

  return { id: "copy-comparison", rendered: true, reason: "Shows concrete before-and-after wording examples from source." };
}

/**
 * 5. Interface pattern comparison visual (only when structural UI pattern findings exist).
 */
export function renderInterfacePatternVisual(pdf, report) {
  const uiItems = (report?.triaged?.items || []).filter(
    (i) => i.dimension === "interface_design" && i.classification !== "observation" && i.triage?.status !== "suppressed"
  );
  if (uiItems.length === 0) {
    return { id: "interface-patterns", rendered: false, reason: "No actionable interface design findings to visualise." };
  }

  // Group findings by ruleId/title to show pattern distribution visually
  const byRule = new Map();
  for (const it of uiItems) {
    const key = it.ruleId;
    if (!byRule.has(key)) byRule.set(key, { title: it.title, count: 0, path: it.path });
    byRule.get(key).count++;
  }
  const rows = [...byRule.values()].slice(0, 5);
  if (rows.length < 2) {
    return { id: "interface-patterns", rendered: false, reason: "Single UI note is clearer as plain text than a chart." };
  }

  const maxCount = Math.max(...rows.map((r) => r.count), 1);
  const rowH = 21;
  const totalH = 22 + rows.length * rowH + 8;
  pdf.ensure(totalH + 8);
  const topY = pdf.y;

  pdf.doc.line(M, topY, M + CONTENT_W, topY, { color: RULE, lineWidth: 0.6 });
  pdf.doc.text(M, topY + 13, "INTERFACE PATTERNS OBSERVED IN SOURCE FILES", {
    font: "monoBold",
    size: 7.4,
    color: ACCENT_DARK,
  });

  const labelW = 240;
  const barMaxW = 160;
  rows.forEach((r, idx) => {
    const ry = topY + 22 + idx * rowH;
    pdf.doc.text(M, ry + 12, truncateLabel(r.title, labelW - 10, "regular", 8.2), {
      font: "regular",
      size: 8.2,
      color: TEXT,
    });
    const barX = M + labelW;
    const barW = Math.max(12, Math.round((r.count / maxCount) * barMaxW));
    pdf.doc.roundRect(barX, ry + 4, barW, 10, 2, { fill: [0.22, 0.52, 0.76] });
    pdf.doc.text(barX + barW + 8, ry + 12, `${r.count} file${r.count === 1 ? "" : "s"}`, {
      font: "mono",
      size: 7.5,
      color: MUTED,
    });
  });

  pdf.doc.line(M, topY + totalH - 2, M + CONTENT_W, topY + totalH - 2, { color: RULE, lineWidth: 0.5 });
  pdf.y = topY + totalH + 8;
  return { id: "interface-patterns", rendered: true, reason: "Summarises recurring UI design patterns across source files." };
}

/**
 * 6. Technical module relationship diagram (Part D only; capped at high-signal nodes).
 */
export function renderArchitectureDiagram(pdf, report) {
  const arch = report?.architecture;
  if (!arch || !arch.summary || arch.summary.analysedSourceFiles < 3) {
    return { id: "architecture-graph", rendered: false, reason: "Fewer than 3 JS/TS source modules analysed." };
  }
  const hasCycles = (arch.cycles?.length || 0) > 0;
  const hasHotspots = (arch.hotspots?.length || 0) > 0;
  const hasShallow = (arch.shallowModules?.length || 0) > 0;
  if (!hasCycles && !hasHotspots && !hasShallow) {
    return { id: "architecture-graph", rendered: false, reason: "No structural hotspots, cycles, or shallow wrappers to highlight." };
  }

  const nodes = [];
  const pushNode = (path, tag, tone) => {
    if (!path || nodes.some((n) => n.path === path) || nodes.length >= 6) return;
    nodes.push({ path, short: path.split("/").slice(-2).join("/"), tag, tone });
  };

  for (const c of (arch.cycles || []).slice(0, 1)) {
    for (const p of c.chain.slice(0, 3)) pushNode(p, "Cycle", "cycle");
  }
  for (const h of (arch.hotspots || []).slice(0, 3)) {
    pushNode(h.path, `Hub (${h.importedByCount} callers)`, "hotspot");
  }
  for (const s of (arch.shallowModules || []).slice(0, 2)) {
    pushNode(s.path, "Thin wrapper", "shallow");
  }

  if (nodes.length < 2) {
    return { id: "architecture-graph", rendered: false, reason: "Too few highlighted structural modules." };
  }

  const cols = Math.min(3, nodes.length);
  const rows = Math.ceil(nodes.length / cols);
  const gap = 10;
  const boxW = (CONTENT_W - (cols - 1) * gap) / cols;
  const boxH = 40;
  const totalH = 26 + rows * boxH + (rows - 1) * gap + 10;

  pdf.ensure(totalH + 8);
  const topY = pdf.y;
  pdf.doc.line(M, topY, M + CONTENT_W, topY, { color: RULE, lineWidth: 0.6 });
  pdf.doc.text(M, topY + 13, "HIGHLIGHTED MODULE STRUCTURE (CYCLES, HUBS & WRAPPERS)", {
    font: "monoBold",
    size: 7.4,
    color: ACCENT_DARK,
  });

  nodes.forEach((n, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = M + col * (boxW + gap);
    const y = topY + 22 + row * (boxH + gap);
    const stroke =
      n.tone === "cycle" ? [0.78, 0.16, 0.16] : n.tone === "shallow" ? [0.82, 0.56, 0.12] : [0.22, 0.45, 0.72];
    const fill =
      n.tone === "cycle" ? [0.99, 0.93, 0.93] : n.tone === "shallow" ? [0.99, 0.96, 0.89] : [1, 1, 1];
    pdf.doc.roundRect(x, y, boxW, boxH, 4, { fill, stroke, lineWidth: 0.85 });
    pdf.doc.text(x + 8, y + 15, truncateLabel(n.short, boxW - 16, "monoBold", 7.8), {
      font: "monoBold",
      size: 7.8,
      color: TEXT,
    });
    pdf.doc.text(x + 8, y + 29, n.tag, { font: "regular", size: 7.5, color: stroke });
  });

  pdf.doc.line(M, topY + totalH - 2, M + CONTENT_W, topY + totalH - 2, { color: RULE, lineWidth: 0.5 });
  pdf.y = topY + totalH + 8;
  return { id: "architecture-graph", rendered: true, reason: "Highlights cycles, high fan-in hubs, and thin wrappers." };
}
