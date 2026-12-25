/* Customer summary and technical report rendered from one assessment. */

import { textWidth, wrapText } from "../pdf/pdf.js";
import { formatLocation } from "../engine/schema.js";
import {
  renderApplicationOverviewDiagram,
  renderArchitectureDiagram,
  renderAssessmentSummaryVisual,
  renderCopyComparisonVisual,
  renderInterfacePatternVisual,
  renderUserJourneyDiagram,
} from "./diagrams.js";
import {
  ACCENT_DARK,
  BODY,
  CONTENT_W,
  FOOTER_SPACE,
  M,
  MUTED,
  PAGE_H,
  PAGE_W,
  PdfLayout,
  RULE,
  SEVERITY_COLOUR,
  TEXT,
  formatBytes,
  severityColour,
} from "./pdf-renderer.js";

/* ---- Part A, B, C, D, E Adjudicated Customer & Technical Report ------ */

function renderPartAStartHere(pdf, r, tocAnchors) {
  const review = r.executive;
  pdf.heading("Your engineering assessment", "Part A - Understand your application", 170);
  pdf.recordSection("part-a", "Part A: Understand Your Application");
  pdf.para(r.meta.repository, { font: "bold", size: 12, gap: 5 });
  pdf.para(review.purpose, { size: 10.6, gap: 8 });

  pdf.subheading("Overall condition");
  pdf.para(review.judgement, { size: 10.3, gap: 8 });
  renderAssessmentSummaryVisual(pdf, r);
  if (r.adjudicated?.counts && Array.isArray(r.backlog?.tickets)) {
    const c = r.adjudicated.counts;
    const w1 = r.backlog.waves?.[0]?.tickets?.length || 0;
    const w2 = r.backlog.waves?.[1]?.tickets?.length || 0;
    const w3 = r.backlog.waves?.[2]?.tickets?.length || 0;
    pdf.para(
      `Totals: ${r.backlog.tickets.length} backlog tickets (Launch blockers: ${w1}, Short-term fixes: ${w2}, Structural hardening: ${w3}) consolidated from ${c.confirmedSignals} confirmed findings, ${c.inferredSignals} items to check, and ${c.simplificationSignals} simplification candidates (${c.observations} non-blocking observation${c.observations === 1 ? "" : "s"} in Appendix C).`,
      { size: 8.3, color: MUTED, gap: 7 }
    );
  }
  renderApplicationOverviewDiagram(pdf, r);

  if (review.first) {
    const first = review.first;
    pdf.subheading("What to do first");
    pdf.para(first.title, { font: "bold", size: 10.5, gap: 3 });
    pdf.para(first.why, { size: 10, gap: 3 });
    pdf.para(first.action, { size: 10, gap: 7 });
  }

  pdf.subheading("Opportunities to simplify");
  const topSimplifications = (review.simplifications || []).slice(0, 3);
  if (topSimplifications.length > 0) {
    for (const group of topSimplifications) {
      pdf.para(group.title, { font: "bold", size: 10.3, gap: 3 });
      pdf.para(group.why, { size: 10, gap: 3 });
      pdf.para(group.keep, { size: 10, gap: 6 });
    }
  } else {
    pdf.para("The review found no clear extra steps or unused parts that need removing.", { size: 10, gap: 7 });
  }

  pdf.ensure(52);
  pdf.subheading("What should remain unchanged");
  if (review.keep.length) {
    for (const note of review.keep) pdf.bullet(note);
  } else {
    pdf.para("Leave the working parts of the app alone unless a specific check shows why a change helps.", { size: 10, gap: 7 });
  }

  pdf.para(
    `The review read ${r.coverage.analysedFiles} of ${r.coverage.treeFiles} files. It inspected how the software is written and structured, without running the live application.`,
    { size: 9.1, color: MUTED, gap: 8 }
  );

  renderContents(pdf, r, tocAnchors);
}

function renderPartBRecommendedImprovements(pdf, r) {
  pdf.newContentPage();
  pdf.heading("Recommended improvements", "Part B - Practical findings across four areas", 140);
  pdf.recordSection("part-b", "Part B: Recommended Improvements");

  const tickets = r.backlog?.tickets || [];
  const areas = [
    { id: "engineering", title: "Engineering quality" },
    { id: "design", title: "Interface design" },
    { id: "copywriting", title: "Copywriting" },
    { id: "product", title: "Product simplicity and user journeys" },
  ];

  let renderedAny = false;
  for (const area of areas) {
    const areaTickets = tickets.filter((t) => (t.area || "engineering") === area.id);
    if (areaTickets.length === 0) continue;
    renderedAny = true;
    pdf.subheading(area.title);
    for (const t of areaTickets.slice(0, 6)) {
      const tag =
        t.kind === "remediation"
          ? "Required fix"
          : t.kind === "simplification"
            ? "Recommended simplification"
            : "Check before changing";
      pdf.ensure(58);
      pdf.para(`${t.id}: ${t.title} [${tag}]`, { font: "bold", size: 9.8, gap: 2 });
      pdf.para(`What happens today: ${t.consequence}`, { size: 9.2, indent: 10, gap: 2 });
      pdf.para(`What improves: ${t.action}`, { size: 9.2, indent: 10, gap: 6 });
    }
    if (area.id === "design") {
      renderInterfacePatternVisual(pdf, r);
    }
    if (area.id === "copywriting") {
      renderCopyComparisonVisual(pdf, r);
    }
    if (area.id === "product") {
      renderUserJourneyDiagram(pdf, r);
    }
  }

  if (!renderedAny) {
    pdf.para("No confirmed problems, open checks, or simplification candidates were raised across the four areas.", { gap: 8 });
  }

  // Render journey or copy visuals if productModel/copy had visual insights even when grouped cleanly
  if (!tickets.some((t) => t.area === "product")) {
    renderUserJourneyDiagram(pdf, r);
  }

  const optional = r.adjudicated?.improvementsLater || [];
  if (optional.length > 0) {
    pdf.subheading("Optional polish (lower priority)");
    for (const opt of optional.slice(0, 6)) {
      const plainTitle = String(opt.title || "")
        .replace(/^(?:typescript|eslint|unicorn|oxc|jsx-a11y|import|react)\([^)]+\):\s*/i, "")
        .replace(/`/g, "")
        .trim();
      pdf.bullet(`${plainTitle} (${opt.count} location${opt.count === 1 ? "" : "s"})`);
    }
  }
}

function renderPartCWorkWithAgent(pdf, r) {
  pdf.newContentPage();
  pdf.heading("Work with your coding agent", "Part C - Ready-to-use instructions", 170);
  pdf.recordSection("part-c", "Part C: Work With Your Coding Agent");
  pdf.para(
    "Attach the accompanying Markdown backlog file to your coding agent (such as Cursor, Claude Code, Codex, Lovable, or Bolt) and paste the starting prompt below.",
    { size: 10, gap: 8 }
  );
  pdf.panel({ label: "Starting prompt", lines: [r.executive.startingPrompt], tone: "info" });
  pdf.subheading("How to review each change");
  pdf.bullet("Ask the agent to explain who the change affects and confirm the evidence before editing.");
  pdf.bullet("Make one verified change at a time so working behaviour stays intact.");
  pdf.bullet("Run the existing checks or test the screen after each step before moving to the next item.");
}

function renderContents(pdf, r, tocAnchors) {
  const rows = tocAnchors && tocAnchors.length > 0 ? tocAnchors : [];
  pdf.heading("Contents", "", 60 + rows.length * 17);
  if (rows.length > 0) {
    for (const entry of rows) {
      pdf.ensure(16);
      const yTop = pdf.y;
      const pageLabel = `Page ${entry.pageNumber}`;
      pdf.doc.text(M + 4, yTop + 10, entry.title, { font: "regular", size: 9.2, color: ACCENT_DARK });
      pdf.doc.text(PAGE_W - M - textWidth(pageLabel, "mono", 8.6), yTop + 10, pageLabel, {
        font: "mono",
        size: 8.6,
        color: MUTED,
      });
      pdf.doc.addInternalLink(M, yTop, CONTENT_W, 15, entry.pageIndex, entry.topY);
      pdf.doc.line(M, yTop + 15, PAGE_W - M, yTop + 15, { color: RULE, lineWidth: 0.35 });
      pdf.y += 17;
    }
    pdf.y += 8;
  } else {
    pdf.para("Technical sections and appendices follow on subsequent pages.", { size: 9, color: MUTED });
  }
}

function renderBacklog(pdf, r) {
  const { backlog } = r;
  if (!backlog || !Array.isArray(backlog.tickets)) return;
  pdf.newContentPage();
  pdf.heading("Engineering backlog", "Part D - Technical details and ordered queue", 150);
  pdf.recordSection("backlog", "Part D: Engineering Backlog (SLOP-01+)");

  if (r.project && r.project.isMultiRepo) {
    pdf.subheading("Combined software system and repository relationships");
    pdf.para(r.project.relationships?.summary || `Assessed ${r.project.repositoryCount} repositories together as one software system.`, {
      size: 9.5,
      gap: 6,
    });
    const relRows = (r.project.relationships?.edges || []).map((e) => [
      `${e.source} <-> ${e.target}`,
      String(e.status || "").toUpperCase(),
      (e.evidence && e.evidence[0]) || "Observed structural overlap",
    ]);
    if (relRows.length > 0) {
      pdf.table(
        [
          { label: "Repositories", width: 145, font: "mono" },
          { label: "Relation", width: 72, font: "mono" },
          { label: "Observable evidence", width: 223 },
        ],
        relRows
      );
    }
    renderApplicationOverviewDiagram(pdf, r);
  }
  renderArchitectureDiagram(pdf, r);

  if (backlog.tickets.length === 0) {
    pdf.para("No actionable remediation, investigation, or simplification tickets were generated.", { gap: 10 });
    return;
  }

  const adjSignals = (r.adjudicated?.counts?.confirmedSignals || 0) + (r.adjudicated?.counts?.inferredSignals || 0);
  const signalNote = adjSignals > 0
    ? ` (${backlog.tickets.length} consolidated ticket${backlog.tickets.length === 1 ? "" : "s"} grouped from ${adjSignals} confirmed or inferred scanner signal${adjSignals === 1 ? "" : "s"})`
    : "";

  pdf.para(
    `Contains ${backlog.tickets.length} ticket${backlog.tickets.length === 1 ? "" : "s"}${signalNote} (${backlog.totalEffort.min}-${backlog.totalEffort.max} hours total). Sequence: Launch blockers -> Short-term fixes -> Structural hardening. Ready now: ${backlog.frontier.join(", ") || "None"}.`,
    { gap: 10 }
  );

  pdf.table(
    [
      { label: "ID", width: 52, font: "mono" },
      { label: "Priority", width: 82, font: "mono" },
      { label: "Ticket", width: 163 },
      { label: "Blocked by", width: 78, font: "mono" },
      { label: "Effort", width: 52, font: "mono", align: "right" },
    ],
    backlog.tickets.map((t) => [
      t.id,
      t.wave === 1 ? "BLOCKER (W1)" : t.wave === 2 ? "SHORT-TERM (W2)" : "HARDENING (W3)",
      t.title,
      t.blockedBy.length ? t.blockedBy.join(", ") : "Ready",
      `${t.effort.min}-${t.effort.max} h`,
    ])
  );

  for (const t of backlog.tickets) {
    const titleLines = wrapText(`${t.id}: ${t.title}`, { font: "bold", size: 10.2, maxWidth: CONTENT_W });
    const titleBlockH = Math.max(13, titleLines.length * 13);
    const locs = t.locations && t.locations.length ? t.locations : (t.evidence || []).map((l) => ({ label: l, githubUrl: null }));
    const estimatedBlockH = Math.min(185, 86 + titleBlockH + Math.min(4, locs.length) * 11 + Math.min(3, (t.acceptanceCriteria || []).length) * 14);
    pdf.ensure(estimatedBlockH);
    titleLines.forEach((ln, idx) => {
      pdf.doc.text(M, pdf.y + 11 + idx * 13, ln, { font: "bold", size: 10.2, color: TEXT });
    });
    const priorityLabel = t.priorityTier || (t.wave === 1 ? "Launch blockers" : t.wave === 2 ? "Short-term fixes" : "Structural hardening");
    const meta = `[${priorityLabel.toUpperCase()} | ${String(t.kind || "remediation").toUpperCase()}] ${t.areaLabel || "Engineering"} | Wave ${t.wave} | ${t.effort.min}-${t.effort.max} h | ${t.blockedBy.length ? `Blocked by ${t.blockedBy.join(", ")}` : "Ready now"}`;
    pdf.y += titleBlockH + 4;
    pdf.doc.text(M, pdf.y + 7, meta, { font: "mono", size: 7.5, color: MUTED });
    pdf.y += 14;
    if (t.tools && t.tools.length) {
      pdf.para(`Tools: ${t.tools.join(", ")}`, { font: "mono", size: 7.6, color: MUTED, indent: 0, gap: 2 });
    }
    pdf.para(`Issue: ${t.issue || t.whatToChange}`, { size: 9, indent: 0, gap: 2 });
    if (t.consequence) pdf.para(`Consequence: ${t.consequence}`, { size: 9, indent: 0, gap: 2 });
    if (t.action) pdf.para(`Action: ${t.action}`, { size: 9, indent: 0, gap: 3 });

    for (const ac of t.acceptanceCriteria) pdf.bullet(`[ ] ${ac}`, { indent: 6 });

    for (const loc of locs.slice(0, 6)) {
      pdf.linkPara(`Source: ${loc.label}`, loc.githubUrl, { size: 7.8, color: ACCENT_DARK, indent: 0, gap: 1.5 });
    }
    pdf.doc.line(M, pdf.y + 2, PAGE_W - M, pdf.y + 2, { color: RULE, lineWidth: 0.4 });
    pdf.y += 12;
  }
}

function renderAppendixClassificationAndCoverage(pdf, r) {
  pdf.newContentPage();
  pdf.heading("Assessment coverage and profile", "Part E - Assessment coverage", 140);
  pdf.recordSection("part-e", "Part E: Assessment Coverage, Profile and Limits");

  const cls = r.classification;
  if (cls) {
    pdf.table(
      [
        { label: "Attribute", width: 170 },
        { label: "Observed value", width: 260, font: "mono" },
      ],
      [
        ["Application type", cls.applicationType],
        ["Characteristics", (cls.characteristics || []).map((c) => c.id).join(", ") || "None inferred"],
        ["Interface purpose", cls.interfacePurpose || "unspecified"],
        ["Assessment profile", r.assessmentProfile || "standard-79"],
        ["Languages", cls.languages.join(", ") || "None detected"],
        ["Frameworks", cls.frameworks.join(", ") || "None detected"],
        ["Package managers", cls.packageManagers.join(", ") || "None"],
        [
          "TypeScript strict mode",
          cls.tsconfig && cls.tsconfig.present
            ? `${cls.tsconfig.effectiveStrict} (${(cls.tsconfig.extendsChain || []).join(", ") || "local tsconfig.json"})`
            : "No tsconfig.json",
        ],
        ["Files in archive", `${r.coverage.treeFiles} (${r.coverage.analysedFiles} text files analysed, ${formatBytes(r.coverage.bytesRead)})`],
      ]
    );
    if (cls.languageCoverage?.unsupportedNotice) {
      pdf.panel({
        label: "Language coverage limitation",
        lines: [cls.languageCoverage.unsupportedNotice],
        tone: "warn",
      });
    }
    if (cls.roleCounts) {
      pdf.table(
        [
          { label: "File role", width: 220, font: "mono" },
          { label: "Count", width: 90, font: "mono", align: "right" },
        ],
        Object.entries(cls.roleCounts).map(([role, cnt]) => [role, String(cnt)])
      );
    }
  }

  pdf.subheading("Tool execution coverage and timing");

  if (Array.isArray(r.scannerRuns) && r.scannerRuns.length > 0) {
    pdf.table(
      [
        { label: "Scanner", width: 118, font: "mono" },
        { label: "Version", width: 65, font: "mono" },
        { label: "Status", width: 115, font: "mono" },
        { label: "Time", width: 55, font: "mono", align: "right" },
        { label: "Items", width: 45, font: "mono", align: "right" },
      ],
      r.scannerRuns.map((sr) => [
        sr.tool,
        sr.version || "n/a",
        sr.status,
        `${sr.durationMs || 0} ms`,
        String(sr.findingsCount || 0),
      ])
    );
    for (const sr of r.scannerRuns) {
      if (sr.rulePack) pdf.para(`Rule pack (${sr.tool}): ${sr.rulePack}`, { size: 8.2, color: MUTED, gap: 2 });
      if (sr.attribution) pdf.para(`Attribution (${sr.tool}): ${sr.attribution}`, { size: 8.2, color: MUTED, gap: 2 });
    }
    if (Array.isArray(r.coverageGaps) && r.coverageGaps.length > 0) {
      pdf.panel({
        label: "Partial coverage notice",
        lines: r.coverageGaps.map((g) => `${g.tool} (${g.status}): ${g.reason}`),
        tone: "warn",
      });
    }
  }
}

function renderAppendixArchitectureAndInventory(pdf, r) {
  pdf.heading("Appendix A: Architecture and CI gates", "Complexity, imports, and tests", 150);
  pdf.recordSection("app-a", "Appendix A: Architecture, Complexity and CI Gates");

  const { architecture: arch, quality: qual, triaged } = r;
  if (arch) {
    pdf.para(
      `Mapped ${arch.summary.analysedSourceFiles} JS/TS modules and ${arch.summary.internalEdges} internal edges. High fan-in hotspots: ${arch.summary.hotspotCount}. Modules >= 400 lines: ${arch.summary.largeModuleCount}.`,
      { gap: 8 }
    );
  }

  const lizardItems = triaged ? triaged.items.filter((i) => i.tool && i.tool.name === "lizard") : [];
  if (lizardItems.length > 0) {
    pdf.subheading("Function complexity measurements (Lizard)");
    pdf.table(
      [
        { label: "File:Line", width: 205, font: "mono" },
        { label: "CCN", width: 45, font: "mono", align: "right" },
        { label: "NLOC", width: 45, font: "mono", align: "right" },
        { label: "Note", width: 135 },
      ],
      lizardItems.slice(0, 10).map((it) => [
        formatLocation(it),
        String((it.evidence && it.evidence.metric && it.evidence.metric.ccn) || "-"),
        String((it.evidence && it.evidence.metric && it.evidence.metric.nloc) || "-"),
        it.title.replace(/^High cyclomatic complexity in\s+/i, ""),
      ])
    );
  }

  if (qual && qual.ciGates) {
    const ci = qual.ciGates;
    const ti = qual.typeIntegrity;
    pdf.subheading("CI and repository controls");
    pdf.table(
      [
        { label: "Control", width: 240 },
        { label: "Observed state", width: 170, font: "mono" },
      ],
      [
        ["GitHub Actions workflows", ci.hasWorkflows ? `${ci.workflowFiles.length} workflow(s)` : "None found"],
        ["Workflow includes a test command", ci.runsTests ? "Yes" : "No"],
        ["Workflow includes a TypeScript check", ci.hasTypeScript ? (ci.runsTypecheck ? "Yes" : "No") : "N/A (no TS)"],
        ["Workflow specifies a locked install", ci.usesLockedInstall ? "Yes" : "No"],
        ["Pre-commit hooks", ci.hasPreCommit ? "Present" : "Not found"],
        ["TypeScript strict mode", ti.tsconfigPresent ? (ti.strict ? "On" : "Off") : "No tsconfig.json"],
      ]
    );
  }

  pdf.heading("Appendix B: Dependency inventory", "Manifests and licences", 150);
  pdf.recordSection("app-b", "Appendix B: Dependency and Licence Inventory");
  const { inventory: inv } = r;
  pdf.para(
    `Manifest: ${inv.manifestPath || "not found"}. Lockfile: ${inv.lockfilePath || "not present"}. Manager: ${inv.manager}.`,
    { gap: 6 }
  );
  pdf.para(inv.limits, { size: 8.6, color: MUTED, gap: 8 });
  if (inv.licences.length) {
    pdf.table(
      [
        { label: "Licence", width: 200 },
        { label: "Obligation", width: 140 },
        { label: "Packages", width: 70, font: "mono", align: "right" },
      ],
      inv.licences.map((row) => [row.licence, row.kind, String(row.count)])
    );
  }

  if (triaged && Array.isArray(triaged.observations) && triaged.observations.length > 0) {
    pdf.heading("Appendix C: Triage audit trail", "Downgraded or non-blocking observations", 140);
    pdf.recordSection("app-c", "Appendix C: Downgraded Observations and Triage Audit Trail");
    pdf.para(
      `${triaged.observations.length} observation${triaged.observations.length === 1 ? "" : "s"} ${triaged.observations.length === 1 ? "was" : "were"} reviewed and kept out of actionable defects (showing up to 15 below).`,
      { gap: 8 }
    );
    const OBS_DIM_ORDER = {
      secrets_security: 0,
      dependencies: 1,
      build_cicd: 2,
      architecture_coupling: 3,
      type_correctness: 4,
      complexity: 5,
      web_surfaces: 6,
    };
    const prioritizedObs = [...triaged.observations].sort(
      (a, b) => (OBS_DIM_ORDER[a.dimension] ?? 9) - (OBS_DIM_ORDER[b.dimension] ?? 9)
    );
    pdf.table(
      [
        { label: "Location", width: 155, font: "mono" },
        { label: "Tool / Rule", width: 100, font: "mono" },
        { label: "Triage reason", width: 185 },
      ],
      prioritizedObs.slice(0, 15).map((obs) => [
        formatLocation(obs) || obs.path,
        `${obs.tool.name}:${obs.ruleId}`,
        (obs.triage && obs.triage.reason) || obs.summary || "Non-blocking observation",
      ])
    );
  }
}

function renderClosing(pdf, r) {
  pdf.subheading("Methodology and material limitations");
  for (const line of r.method || []) pdf.bullet(line);
  pdf.y += 4;
  for (const line of r.boundary || []) pdf.bullet(line);
  pdf.y += 6;
  pdf.panel({
    label: "Order record",
    lines: [
      `Order ${r.meta.orderId} | ${r.meta.repository} | ${r.meta.generatedAtLabel} | report version ${r.version}.`,
      `Revision ${r.meta.ref}.`,
    ],
  });
  if (r.meta.snapshot?.sha256 && /^[0-9a-f]{64}$/i.test(r.meta.snapshot.sha256)) {
    pdf.para(`${r.meta.snapshot.kind || "Snapshot"} SHA-256: ${r.meta.snapshot.sha256}`, { font: "mono", size: 7.4, color: MUTED, gap: 4 });
  }
  pdf.para("Questions about any finding can be sent to reports@axionventures.com.au.", {
    size: 8.8,
    color: MUTED,
    gap: 0,
  });
}

function buildAdjudicatedPdfPass(report, tocAnchors) {
  const pdf = new PdfLayout(report);
  renderPartAStartHere(pdf, report, tocAnchors);
  renderPartBRecommendedImprovements(pdf, report);
  renderPartCWorkWithAgent(pdf, report);
  renderBacklog(pdf, report);
  renderAppendixClassificationAndCoverage(pdf, report);
  renderAppendixArchitectureAndInventory(pdf, report);
  renderClosing(pdf, report);
  pdf.footers();
  return pdf;
}

/* ---- Legacy v2 Layout (preserved for inline free/legacy fixture tests) -- */

function renderLegacySummary(pdf, r) {
  pdf.heading("Summary", "Read this page first");
  pdf.para(r.summary.headline, { font: "bold", size: 11.5, color: TEXT, leading: 1.5, gap: 10 });
  pdf.para(r.summary.lead, { gap: 4 });

  if (r.summary.topActions.length) {
    pdf.subheading("What to fix first");
    r.summary.topActions.forEach((action) => {
      const body = `${action.title}. ${action.fix}`;
      const size = 9.4;
      const lines = wrapText(body, { font: "regular", size, maxWidth: CONTENT_W - 30 });
      pdf.ensure(16 + lines.length * size * 1.42 + 8);
      pdf.doc.text(M, pdf.y + 10, `${action.order}.`, { font: "bold", size: 10, color: ACCENT_DARK });
      pdf.doc.text(M + 16, pdf.y + 10, action.title, { font: "bold", size: 9.6, color: TEXT });
      const effort = `${action.effort.min}-${action.effort.max} h`;
      pdf.doc.text(PAGE_W - M - textWidth(effort, "mono", 8), pdf.y + 10, effort, {
        font: "mono",
        size: 8,
        color: MUTED,
      });
      let cy = pdf.y + 24;
      for (const line of lines) {
        pdf.doc.text(M + 16, cy, line, { font: "regular", size, color: BODY });
        cy += size * 1.42;
      }
      pdf.y = cy + 8;
    });
    pdf.y += 2;
  }

  pdf.subheading("Effort and scope at a glance");
  if (r.decisionPosture) pdf.para(`${r.decisionPosture.label}: ${r.decisionPosture.guidance}`, { gap: 6 });
  // The cover and backlog report the backlog total, so the summary uses the same total.
  const ticketCount = r.backlog?.tickets?.length || 0;
  const effortBand = ticketCount > 0
    ? `${r.backlog.totalEffort.min} to ${r.backlog.totalEffort.max} hours across ${ticketCount} ticket${ticketCount === 1 ? "" : "s"}`
    : r.plan.band;
  pdf.para(effortBand, { gap: 4 });
  pdf.para(r.summary.inventoryLine, { gap: 10 });
  pdf.panel({ label: "Boundary", lines: [r.boundary[0], r.boundary[2]], tone: "warn" });
}

function renderLegacyScope(pdf, r) {
  pdf.heading("Scope and method", "What was read", 150);
  pdf.para(
    `This report was produced from the ${r.meta.ref} of ${r.meta.repository}. Unlike the free browser scan, the full-tree pass inspects every text file in the archive.`,
    { gap: 10 }
  );
  pdf.table(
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
  pdf.subheading("Method");
  for (const line of r.method) pdf.bullet(line);
  pdf.subheading("Limits of this report");
  for (const line of r.boundary) pdf.bullet(line);
}

function renderLegacyFindings(pdf, r) {
  pdf.heading("Findings", `${r.findings.length} finding${r.findings.length === 1 ? "" : "s"}, with evidence`, 130);
  r.plan.steps.forEach((step) => {
    const titleLines = wrapText(step.title, { font: "bold", size: 11, maxWidth: CONTENT_W - 90 });
    pdf.ensure(80);
    pdf.doc.text(M, pdf.y + 11, `${step.order}. ${titleLines[0]}`, { font: "bold", size: 11, color: TEXT });
    const meta = `${step.severity.toUpperCase()}  ·  +${step.points} pts  ·  ${step.effort.min}-${step.effort.max} h`;
    pdf.doc.text(PAGE_W - M - textWidth(meta, "mono", 7.6), pdf.y + 11, meta, { font: "mono", size: 7.6, color: MUTED });
    pdf.y += 20;
    pdf.para(step.why, { indent: 0, gap: 3 });
    pdf.para(`How to fix: ${step.fix}`, { indent: 0, gap: 3 });
    pdf.para(`Evidence: ${step.evidence.join(", ") || "file tree"}`, { font: "mono", size: 8, color: MUTED, indent: 0, gap: 8 });
    pdf.doc.line(M, pdf.y, PAGE_W - M, pdf.y, { color: RULE, lineWidth: 0.4 });
    pdf.y += 12;
  });
}

function renderLegacyPlanAndInventory(pdf, r) {
  pdf.heading("Remediation plan", "In the order to do it", 160);
  pdf.table(
    [
      { label: "#", width: 26, font: "mono" },
      { label: "Work", width: 210 },
      { label: "Severity", width: 64, font: "mono" },
      { label: "Effort", width: 56, font: "mono", align: "right" },
      { label: "Assumption", width: 150 },
    ],
    r.plan.steps.map((s) => [String(s.order), s.title, s.severity.toUpperCase(), `${s.effort.min}-${s.effort.max} h`, s.effort.assumption])
  );
  renderBacklog(pdf, r);
  pdf.heading("Dependencies and licences", "What the project is built on", 150);
  pdf.para(
    `Manifest: ${r.inventory.manifestPath || "not found"}. Lockfile: ${r.inventory.lockfilePath || "not present"}. Manager: ${r.inventory.manager}.`,
    { gap: 8 }
  );
  if (r.inventory.licences.length) {
    pdf.table(
      [
        { label: "Licence", width: 200 },
        { label: "Obligation", width: 140 },
        { label: "Packages", width: 70, font: "mono", align: "right" },
      ],
      r.inventory.licences.map((row) => [row.licence, row.kind, String(row.count)])
    );
  }
  renderClosing(pdf, r);
}

/**
 * Render a report model to PDF bytes.
 * @param {object} report from buildReport()
 * @returns {Uint8Array}
 */
export function renderReportPdf(report) {
  if (report && report.adjudicated) {
    let pass = buildAdjudicatedPdfPass(report, null);
    for (let i = 0; i < 3; i++) {
      const prevSig = JSON.stringify((pass.anchors || []).map((a) => [a.id, a.pageNumber]));
      const next = buildAdjudicatedPdfPass(report, pass.anchors);
      const nextSig = JSON.stringify((next.anchors || []).map((a) => [a.id, a.pageNumber]));
      pass = next;
      if (prevSig === nextSig) break;
    }
    return pass.doc.toBytes();
  }
  const pdf = new PdfLayout(report);
  pdf.cover();
  renderLegacySummary(pdf, report);
  renderLegacyScope(pdf, report);
  renderLegacyFindings(pdf, report);
  renderLegacyPlanAndInventory(pdf, report);
  pdf.footers();
  return pdf.doc.toBytes();
}
