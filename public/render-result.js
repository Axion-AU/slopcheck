/* Unified v4.0.0 DOM result rendering helpers for SlopCheck Free scanner. */

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function copyText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const text = String(value)
    .replace(/\s*[\u2014\u2013]\s*/g, ', ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return text || fallback;
}

function capitalise(value) {
  const text = copyText(value);
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

function pathUrl(owner, repo, branch, path, line = null) {
  if (!owner || !repo || owner === 'local') return null;
  const clean = String(path).split(':')[0].replace(/^\/+/, '');
  const safePath = clean.split('/').map(encodeURIComponent).join('/');
  const safeBranch = String(branch || 'HEAD').split('/').map(encodeURIComponent).join('/');
  const hash = Number.isFinite(line) && line > 0 ? `#L${line}` : '';
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${safeBranch}/${safePath}${hash}`;
}

export async function copyString(text) {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* Fall through to textarea fallback */
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'absolute';
    ta.style.left = '-9999px';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function verdictTone(status) {
  const s = String(status || '').toLowerCase();
  if (s.includes('fix now') || s.includes('targeted fix')) return 'high';
  if (s.includes('investigate') || s.includes('partial')) return 'medium';
  if (s.includes('simplify') || s.includes('improve')) return 'low';
  if (s.includes('working well') || s.includes('keep')) return 'ok';
  return 'neutral';
}

function areaVisualPct(area) {
  if (!area || !area.applicable) return 100;
  const s = String(area.status || '').toLowerCase();
  if (s.includes('working well')) return 100;
  if (s.includes('improve')) return 84;
  if (s.includes('simplify')) return 72;
  if (s.includes('partial')) return 58;
  if (s.includes('investigate')) return 48;
  if (s.includes('fix now')) return 28;
  return 60;
}

function areaDetailText(area) {
  if (!area || !area.applicable) return 'Not applicable for this type of repository.';
  const parts = [];
  if (area.confirmedCount > 0) parts.push(`${area.confirmedCount} fix now`);
  if (area.inferredCount > 0) parts.push(`${area.inferredCount} to check`);
  if (area.simplificationCount > 0) parts.push(`${area.simplificationCount} to simplify`);
  if (parts.length > 0) return parts.join(' · ');
  if (area.gapCount > 0) return 'See coverage boundaries (container-only tools deferred to A$79)';
  return 'No issues detected in the inspected files.';
}

export function renderAreaScorecard(areasGrid, areas) {
  if (!areasGrid) return;
  areasGrid.replaceChildren();
  for (const area of Array.isArray(areas) ? areas : []) {
    const tone = verdictTone(area.status);
    const card = el('article', `area-card tone-${tone}`);
    const top = el('div', 'area-top');
    top.append(
      el('h3', null, area.label),
      el('span', `status-pill ${tone}`, area.status)
    );
    const track = el('div', 'area-bar');
    track.setAttribute('aria-hidden', 'true');
    const fill = el('div', `area-bar-fill ${tone}`);
    fill.style.width = `${areaVisualPct(area)}%`;
    track.append(fill);
    const detail = el('p', 'area-detail', areaDetailText(area));
    card.append(top, track, detail);
    areasGrid.append(card);
  }
}

export function renderWorkingWell(wrap, workingWellItems, executiveKeep) {
  if (!wrap) return;
  const notes = [];
  for (const w of Array.isArray(workingWellItems) ? workingWellItems : []) {
    if (w && !notes.includes(w)) notes.push(copyText(w));
  }
  for (const k of Array.isArray(executiveKeep) ? executiveKeep : []) {
    if (k && !notes.includes(k)) notes.push(copyText(k));
  }
  if (notes.length === 0) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const list = wrap.querySelector('#working-well-list');
  if (!list) return;
  list.replaceChildren();
  for (const line of notes.slice(0, 6)) {
    list.append(el('li', null, line));
  }
}

function buildEvidenceList(evidence, { owner, repo, branch, privateSource }) {
  const list = el('ul', 'evidence-list');
  for (const raw of Array.isArray(evidence) ? evidence : []) {
    const str = typeof raw === 'string' ? raw : raw?.path ? `${raw.path}${raw.startLine ? `:${raw.startLine}` : ''}` : '';
    if (!str) continue;
    const m = str.match(/^([^:]+?)(?::(\d+))?$/);
    const filePath = m ? m[1] : str;
    const lineNum = m && m[2] ? Number.parseInt(m[2], 10) : null;
    const item = el('li');
    const href = privateSource ? null : pathUrl(owner, repo, branch, filePath, lineNum);
    if (href) {
      const link = el('a', null, str);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = `Open ${filePath} on GitHub`;
      item.append(link);
    } else {
      item.append(el('code', 'local-loc', str));
    }
    list.append(item);
  }
  if (list.children.length === 0) {
    return el('span', 'evidence-empty', 'Covers repository structure and configuration.');
  }
  return list;
}

function findingRow(label, content) {
  const row = el('div', 'row');
  row.append(el('dt', null, label));
  const value = el('dd');
  if (content instanceof Node) value.append(content);
  else value.textContent = content;
  row.append(value);
  return row;
}

function collectDisplayFindings(report) {
  const tickets = Array.isArray(report?.backlog?.tickets) ? report.backlog.tickets : [];
  if (tickets.length > 0) {
    return tickets.map((t) => ({
      id: t.id,
      area: t.area || 'engineering',
      areaLabel: t.areaLabel || 'Engineering quality',
      kind: t.kind || 'remediation',
      severity: t.severity || 'medium',
      title: t.title,
      why: t.consequence || t.issue,
      issue: t.issue,
      action: t.action,
      evidence: t.evidence || [],
      standards: (() => {
        const items = report?.triaged?.items || [];
        const matched = items.filter((ev) => (t.evidenceIds || []).includes(ev.id) && ev.standards);
        return matched[0]?.standards || null;
      })(),
      limitation:
        'Static check on browser-sampled source. Paid A$79 runs containerised Gitleaks, OSV-Scanner, Opengrep, TS AST, dep-cruiser, Impeccable CLI, and Vale across the complete tree.',
      agentPrompt: t.agentPrompt || `${t.action} Evidence: ${(t.evidence || []).join(', ')}`,
    }));
  }

  const rawItems = [
    ...(report?.triaged?.confirmedDefects || []),
    ...(report?.triaged?.inferredRisks || []),
    ...(report?.triaged?.recommendedSimplifications || []),
  ];
  return rawItems.map((it, idx) => ({
    id: `FIND-${idx + 1}`,
    area: it.dimension?.includes('design') || it.dimension?.includes('surface') ? 'design'
      : it.dimension === 'copywriting' ? 'copywriting'
      : it.dimension === 'product_journeys' ? 'product'
      : 'engineering',
    areaLabel: it.dimension || 'Engineering quality',
    kind: it.classification === 'recommended_simplification' ? 'simplification' : it.classification === 'confirmed_defect' ? 'remediation' : 'investigation',
    severity: it.severity || 'low',
    title: it.title,
    why: it.evidence?.consequence || it.summary,
    issue: it.summary,
    action: it.evidence?.recommendedAction || 'Inspect the cited location and apply a focused fix.',
    evidence: [it.path ? `${it.path}${it.startLine ? `:${it.startLine}` : ''}` : ''].filter(Boolean),
    standards: it.standards || null,
    limitation: it.triage?.reason || 'Browser static analysis observation.',
    agentPrompt: `Inspect ${it.path || 'the repository'}: ${it.evidence?.recommendedAction || it.title}`,
  }));
}

export function renderFindingsList(findingsWrap, findingsTitle, items, { owner, repo, branch, privateSource, activeArea = 'all' }) {
  findingsWrap.replaceChildren();
  const filtered = activeArea === 'all' ? items : items.filter((f) => f.area === activeArea);
  findingsTitle.textContent = items.length > 0
    ? `Actionable findings (${filtered.length}${activeArea !== 'all' ? ` in ${activeArea}` : ''})`
    : 'Actionable findings';

  if (filtered.length === 0) {
    const clean = el('div', 'clean');
    clean.append(
      el('strong', null, activeArea === 'all' ? 'No urgent defects or simplifications fired in scope.' : `No actionable items in ${activeArea}.`),
      el(
        'p',
        null,
        'Pure-JS engineering, design, copywriting, and product-journey checks completed cleanly. Use the A$79 assessment when you need containerised CVE/SAST scanners and full-tree coverage.'
      )
    );
    findingsWrap.append(clean);
    return;
  }

  filtered.forEach((item, index) => {
    const sev = String(item.severity || 'low').toLowerCase();
    const article = el('article', `finding ${sev}`);
    const headingId = `finding-title-${index}`;
    article.setAttribute('aria-labelledby', headingId);

    const head = el('div', 'finding-head');
    const sevBadge = el('span', `sev ${sev}`, capitalise(sev));
    const areaTag = el('span', 'area-tag', item.areaLabel || capitalise(item.area));
    const title = el('h3', null, copyText(item.title));
    title.id = headingId;
    head.append(sevBadge, areaTag);
    if (item.standards?.cwe) {
      head.append(el('span', 'std-pill', `${item.standards.cwe}${item.standards.asvs?.[0] ? ` · ASVS ${item.standards.asvs[0]}` : ''}`));
    }
    head.append(title);
    article.append(head);

    const dl = el('dl');
    dl.append(
      findingRow('Why it matters', copyText(item.why || item.issue, 'Increases maintenance risk or slows users down.')),
      findingRow('What was checked', copyText(item.issue, 'Static repository inspection.')),
      findingRow('What to change', copyText(item.action, 'Verify cited locations and apply a targeted fix.')),
      findingRow('Scope note', copyText(item.limitation, 'Browser static inspection.')),
      findingRow('Evidence', buildEvidenceList(item.evidence, { owner, repo, branch, privateSource }))
    );
    article.append(dl);

    const actions = el('div', 'finding-actions');
    const copyPromptBtn = el('button', 'btn-secondary btn-xs', 'Copy prompt for coding agent');
    copyPromptBtn.type = 'button';
    copyPromptBtn.addEventListener('click', async () => {
      const ok = await copyString(item.agentPrompt);
      copyPromptBtn.textContent = ok ? 'Prompt copied' : 'Copy failed';
      try {
        window.dispatchEvent(new CustomEvent('slopcheck:telemetry', { detail: { type: 'finding_prompt_copied', id: item.id } }));
      } catch {
        /* ignore */
      }
      setTimeout(() => { copyPromptBtn.textContent = 'Copy prompt for coding agent'; }, 2200);
    });
    actions.append(copyPromptBtn);
    article.append(actions);

    findingsWrap.append(article);
  });
}

export function buildSummaryText({ repoFull, verdictLabel, areas, findings, coverage, shareUrl }) {
  const lines = [
    `SlopCheck assessment: ${repoFull}`,
    `Overall verdict: ${verdictLabel}`,
    `Coverage: inspected ${coverage.sampledFiles} of ${coverage.totalFiles} files (${Math.round((coverage.bytesRead || 0) / 1024)} KB)`,
    shareUrl ? `Link: ${shareUrl}` : 'Source: Local ZIP archive processed in browser (not uploaded)',
    '',
    'Four-area verdicts:',
    ...(areas || []).map((a) => `- ${a.label}: ${a.status}`),
    '',
  ];
  if (findings.length === 0) {
    lines.push('No confirmed defects or major simplifications fired in the inspected sample.');
  } else {
    lines.push(`Actionable findings (${findings.length}):`);
    for (const f of findings) {
      const ev = f.evidence?.length ? ` [${f.evidence.slice(0, 3).join(', ')}]` : '';
      lines.push(`- [${String(f.severity || 'low').toUpperCase()}] ${copyText(f.title)}${ev}`);
    }
  }
  lines.push('', 'Note: Static assessment across browser-safe checks. Paid A$79 runs Gitleaks, OSV-Scanner, Opengrep, TS AST, dep-cruiser, Impeccable CLI, and Vale across the full tree.');
  return lines.join('\n');
}

export function renderResultView(dom, { resultBundle, parsed, meta }) {
  const { report, coverage, privateSource } = resultBundle;
  const repoFull = parsed ? `${parsed.owner}/${parsed.repo}` : report.meta.repository;
  const repoUrl = parsed && parsed.owner !== 'local'
    ? `https://github.com/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`
    : null;

  if (dom.repoName) dom.repoName.textContent = repoFull;
  if (dom.repoLink) {
    if (repoUrl) {
      dom.repoLink.href = repoUrl;
      dom.repoLink.removeAttribute('aria-disabled');
    } else {
      dom.repoLink.removeAttribute('href');
      dom.repoLink.setAttribute('aria-disabled', 'true');
    }
  }
  if (dom.repoNote) {
    dom.repoNote.textContent = privateSource
      ? 'Local ZIP archive (processed in browser only)'
      : `Browser scan (${coverage.sampledFiles} of ${coverage.totalFiles} files)`;
  }

  const verdictLabel = report.adjudicated?.verdictLabel || 'Investigate';
  const verdictToneKey = verdictTone(verdictLabel);
  if (dom.gradeValue) {
    dom.gradeValue.textContent = verdictLabel;
    dom.gradeValue.className = `verdict-badge ${verdictToneKey}`;
  }
  if (dom.summary) {
    dom.summary.textContent = copyText(
      report.adjudicated?.verdictSummary || report.executive?.judgement,
      'Review the four area verdicts and prioritized findings below.'
    );
  }
  if (dom.coverage) {
    const kb = Math.round((coverage.bytesRead || 0) / 1024);
    const truncNote = coverage.truncated ? ` · ${coverage.totalFiles - coverage.sampledFiles} remaining outside browser budget` : '';
    dom.coverage.textContent = `Inspected ${coverage.sampledFiles} of ${coverage.totalFiles} files (${kb} KB)${truncNote}. Classification: ${report.classification?.applicationType || 'software'}.`;
  }

  renderAreaScorecard(dom.areasGrid, report.areas || []);
  renderWorkingWell(dom.workingWellWrap, report.adjudicated?.workingWell, report.executive?.keep);

  const displayFindings = collectDisplayFindings(report);
  const owner = parsed?.owner || 'local';
  const repo = parsed?.repo || repoFull;
  const branch = meta?.default_branch || 'HEAD';

  renderFindingsList(dom.findingsWrap, dom.findingsTitle, displayFindings, {
    owner,
    repo,
    branch,
    privateSource,
    activeArea: 'all',
  });

  if (dom.resultCtaTitle && dom.resultCtaDetail) {
    const unread = Math.max(0, coverage.totalFiles - coverage.sampledFiles);
    dom.resultCtaTitle.textContent = '';
    dom.resultCtaTitle.append(el('strong', null, `Get the full A$79 four-area assessment for ${repoFull}`));
    dom.resultCtaDetail.textContent = privateSource
      ? `Local browser checks ran without uploading source code. Upgrade to run containerised Gitleaks, OSV-Scanner CVE DB, Opengrep SAST, TypeScript AST, and receive a consolidated PDF + Markdown backlog (private uploads deleted immediately after build).`
      : unread > 0
        ? `This free scan read ${coverage.sampledFiles} of ${coverage.totalFiles} files (${unread} outside browser budget). Upgrade for full-tree container scanners (Gitleaks, OSV-Scanner, Opengrep, TS AST, Impeccable CLI, Vale) plus a PDF report and Wave 1-3 Markdown backlog.`
        : `Upgrade to verify ${repoFull} with containerised Gitleaks secrets, OSV-Scanner CVEs, Opengrep SAST, TypeScript Compiler AST, dependency-cruiser, Impeccable CLI, and receive a PDF report + Markdown backlog.`;
  }

  return {
    repoFull,
    repoUrl,
    verdictLabel,
    areas: report.areas || [],
    findings: displayFindings,
    coverage,
    owner,
    repo,
    branch,
    privateSource,
  };
}
