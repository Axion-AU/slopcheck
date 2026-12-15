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
  if (s.includes('fix now') || s.includes('targeted fix') || s.includes('action needed')) return 'high';
  if (s.includes('investigate') || s.includes('partial') || s.includes('gaps found')) return 'medium';
  if (s.includes('simplify') || s.includes('improve') || s.includes('minor')) return 'low';
  if (s.includes('working well') || s.includes('keep') || s.includes('healthy')) return 'ok';
  return 'neutral';
}

function areaVisualPct(area) {
  if (!area || !area.applicable) return 100;
  const s = String(area.status || '').toLowerCase();
  if (s.includes('working well') || s.includes('healthy')) return 100;
  if (s.includes('improve') || s.includes('minor')) return 84;
  if (s.includes('simplify')) return 72;
  if (s.includes('partial')) return 58;
  if (s.includes('investigate') || s.includes('gaps found')) return 48;
  if (s.includes('fix now') || s.includes('action needed')) return 28;
  return 60;
}

function areaDetailText(area) {
  if (area && typeof area.customDetail === 'string') return area.customDetail;
  if (!area || !area.applicable) return 'Not applicable for this type of repository.';
  const parts = [];
  if (area.confirmedCount > 0) parts.push(`${area.confirmedCount} fix now`);
  if (area.inferredCount > 0) parts.push(`${area.inferredCount} to check`);
  if (area.simplificationCount > 0) parts.push(`${area.simplificationCount} to simplify`);
  if (parts.length > 0) return parts.join(' · ');
  if (area.gapCount > 0) return 'Limited by browser scan scope; deeper checks run in the A$79 assessment.';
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

function collectDisplayFindings(report, portableContract = null) {
  const contractFindings = Array.isArray(portableContract?.findings) ? portableContract.findings : [];
  const tickets = Array.isArray(report?.backlog?.tickets) ? report.backlog.tickets : [];
  if (tickets.length > 0) {
    return tickets.map((t) => {
      const items = report?.triaged?.items || [];
      const matched = items.filter((ev) => (t.evidenceIds || []).includes(ev.id));
      const primaryItem = matched[0] || null;
      const contractMatch = contractFindings.find((cf) => cf.ruleId === (primaryItem?.ruleId || t.ruleId) && (!primaryItem?.path || cf.evidence?.[0]?.path === primaryItem.path));
      return {
        id: t.id,
        findingId: contractMatch?.id || t.id,
        ruleId: primaryItem?.ruleId || contractMatch?.ruleId || t.ruleId || t.id,
        ruleVersion: primaryItem?.ruleVersion || contractMatch?.ruleVersion || '1.0.0',
        area: t.area || 'engineering',
        areaLabel: t.areaLabel || 'Engineering quality',
        kind: t.kind || 'remediation',
        severity: t.severity || 'medium',
        title: t.title,
        why: t.consequence || t.issue,
        issue: t.issue,
        action: t.action,
        evidence: t.evidence || [],
        standards: matched.find((ev) => ev.standards)?.standards || null,
        limitation:
          'Based on the files inspected in your browser. The A$79 assessment checks the complete codebase with deeper security and dependency analysis.',
        agentPrompt: t.agentPrompt || `${t.action} Evidence: ${(t.evidence || []).join(', ')}`,
      };
    });
  }

  const rawItems = [
    ...(report?.triaged?.confirmedDefects || []),
    ...(report?.triaged?.inferredRisks || []),
    ...(report?.triaged?.recommendedSimplifications || []),
  ];
  return rawItems.map((it, idx) => ({
    id: `FIND-${idx + 1}`,
    findingId: it.id || `FIND-${idx + 1}`,
    ruleId: it.ruleId || 'unknown',
    ruleVersion: it.ruleVersion || it.tool?.version || '1.0.0',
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

export function renderFindingsList(findingsWrap, findingsTitle, items, { owner, repo, branch, privateSource, activeArea = 'all', onOpenFeedback = null }) {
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
        'Browser checks across engineering, design, copywriting, and product simplicity found no urgent issues. Use the A$79 assessment for full-tree security and dependency checks.'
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
    copyPromptBtn.setAttribute('data-copy-prompt', 'true');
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
    if (typeof onOpenFeedback === 'function') {
      const fbBtn = el('button', 'link-btn btn-xs', 'Give feedback');
      fbBtn.type = 'button';
      fbBtn.addEventListener('click', () => onOpenFeedback(item));
      actions.append(fbBtn);
    }
    article.append(actions);

    findingsWrap.append(article);
  });
}

export function buildSummaryText({ mode = 'source', repoFull, verdictLabel, areas, findings, coverage, shareUrl }) {
  const isUrl = mode === 'url-surface';
  const lines = [
    isUrl ? `SlopCheck Published-App Surface Check (Observable Only): ${repoFull}` : `SlopCheck assessment: ${repoFull}`,
    `Overall verdict: ${verdictLabel}`,
    isUrl
      ? `Coverage: ${Math.round((coverage.bytesRead || 0) / 1024)} KB HTML inspected, ${coverage.sampledFiles} same-origin link(s) checked`
      : `Coverage: inspected ${coverage.sampledFiles} of ${coverage.totalFiles} files (${Math.round((coverage.bytesRead || 0) / 1024)} KB)`,
    isUrl ? 'Scope: Passive HTTP headers, HTML metadata, discovery files, and sampled same-origin links' : (shareUrl ? `Link: ${shareUrl}` : 'Source: Local ZIP archive processed in browser (not uploaded)'),
    '',
    isUrl ? 'Surface checks:' : 'Four-area verdicts:',
    ...(areas || []).map((a) => `- ${a.label}: ${a.status}`),
    '',
  ];
  if (findings.length === 0) {
    lines.push(isUrl ? 'No observable surface gaps detected.' : 'No confirmed defects or major simplifications fired in the inspected sample.');
  } else {
    lines.push(`Actionable findings (${findings.length}):`);
    for (const f of findings) {
      const ev = f.evidence?.length ? ` [${f.evidence.slice(0, 3).join(', ')}]` : '';
      lines.push(`- [${String(f.severity || 'low').toUpperCase()}] ${copyText(f.title)}${ev}`);
    }
  }
  lines.push(
    '',
    isUrl
      ? 'Note: Observable surface check only. Does not inspect backend code, database permissions, or authentication. Upload a Local ZIP or scan a GitHub repo for source inspection.'
      : 'Note: Browser static scan on sampled files. The A$79 assessment covers the full codebase with deeper security and dependency checks.'
  );
  return lines.join('\n');
}

function renderInventoryDetails(wrap, body, coverage) {
  if (!wrap || !body) return;
  const inv = coverage?.inventorySummary;
  const states = coverage?.checkStates;
  if (!inv) {
    wrap.hidden = true;
    body.replaceChildren();
    return;
  }

  wrap.hidden = false;
  body.replaceChildren();

  const summary = el('p', null,
    `Discovered ${inv.totalDiscovered} paths (${inv.eligibleFiles} eligible files, ${inv.inspectedFiles} inspected in browser).`
  );
  body.append(summary);

  const ex = inv.excludedByReason || {};
  const reasonRows = [
    ['Dependencies & build folders', ex.dependenciesAndBuild || 0],
    ['Binary & media assets', ex.binaryOrAsset || 0],
    ['OS / git metadata', ex.osOrGitMetadata || 0],
    ['Files above browser size limit', ex.oversizedFiles || 0],
    ['Empty files', ex.emptyFiles || 0],
    ['File type not read by the GitHub scanner', ex.unsupportedFormat || 0],
    ['Failed reads', ex.failedReads || 0],
    ['Skipped by browser file/byte budget', ex.budgetLimit || 0],
  ].filter(([, count]) => count > 0);

  if (reasonRows.length > 0) {
    body.append(el('strong', null, 'Exclusions and unread scope'));
    const ul = el('ul', 'inventory-list');
    for (const [label, count] of reasonRows) {
      ul.append(el('li', null, `${label}: ${count}`));
    }
    body.append(ul);
  }

  if (Array.isArray(inv.failedReads) && inv.failedReads.length > 0) {
    body.append(el('strong', null, 'Failed file reads (first 15)'));
    const ul = el('ul', 'inventory-list');
    for (const item of inv.failedReads) {
      ul.append(el('li', null, `${item.path} (${item.reason})`));
    }
    body.append(ul);
  }

  if (Array.isArray(states) && states.length > 0) {
    body.append(el('strong', null, 'Check applicability and run status'));
    const ul = el('ul', 'inventory-list');
    for (const st of states) {
      ul.append(el('li', null, `${st.tool}: ${st.label} (${st.reason})`));
    }
    body.append(ul);
  }
}

export function renderRemediations(panel, listWrap, remediations = []) {
  if (!panel || !listWrap) return;
  listWrap.replaceChildren();
  if (!Array.isArray(remediations) || remediations.length === 0) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  for (const rem of remediations) {
    const card = el('article', 'remediation-card');
    card.append(
      el('h3', null, rem.title),
      el('p', null, rem.whatChanged),
      el('p', 'hint', `Limitation: ${rem.limitations} Verify: ${rem.verificationInstructions}`)
    );
    const details = el('details', 'patch-details');
    details.append(el('summary', null, `Preview diff for ${rem.filePath}`));
    const pre = el('pre', 'patch-preview');
    pre.textContent = rem.patch;
    details.append(pre);
    card.append(details);
    listWrap.append(card);
  }
}

export function renderResultView(dom, { resultBundle, parsed, meta, onOpenFeedback = null }) {
  const { report, coverage, privateSource, portableContract, remediations } = resultBundle;
  if (dom.surfaceLimitations) dom.surfaceLimitations.hidden = true;
  if (dom.areaFilters) dom.areaFilters.hidden = false;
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
    const inv = coverage.inventorySummary;
    const eligibleNote = inv ? ` (${inv.eligibleFiles} eligible)` : '';
    const failedCount = inv?.excludedByReason?.failedReads || 0;
    const failedNote = failedCount > 0 ? ` · ${failedCount} failed read(s)` : '';
    const truncNote = coverage.truncated ? ` · ${Math.max(0, (inv?.eligibleFiles ?? coverage.totalFiles) - coverage.sampledFiles)} eligible files unread` : '';
    const appType = String(report.classification?.applicationType || 'software').replace(/-/g, ' ');
    dom.coverage.textContent = `Inspected ${coverage.sampledFiles} of ${coverage.totalFiles} paths${eligibleNote} (${kb} KB)${truncNote}${failedNote}. Type: ${appType}.`;
  }

  renderInventoryDetails(dom.inventoryDetails, dom.inventoryBody, coverage);
  renderAreaScorecard(dom.areasGrid, report.areas || []);
  renderWorkingWell(dom.workingWellWrap, report.adjudicated?.workingWell, report.executive?.keep);

  const displayFindings = collectDisplayFindings(report, portableContract);
  const owner = parsed?.owner || 'local';
  const repo = parsed?.repo || repoFull;
  const branch = meta?.default_branch || 'HEAD';

  renderFindingsList(dom.findingsWrap, dom.findingsTitle, displayFindings, {
    owner,
    repo,
    branch,
    privateSource,
    activeArea: 'all',
    onOpenFeedback,
  });

  renderRemediations(dom.remediationPanel, dom.remediationList, remediations || []);

  if (dom.resultCtaTitle && dom.resultCtaDetail) {
    const unread = Math.max(0, coverage.totalFiles - coverage.sampledFiles);
    dom.resultCtaTitle.textContent = '';
    dom.resultCtaTitle.append(el('strong', null, `Get the full assessment for ${repoFull}`));
    dom.resultCtaDetail.textContent = privateSource
      ? 'Your free scan ran locally in the browser. Upgrade for full-tree security and dependency checks, a consolidated PDF report, and a prioritised remediation backlog (uploaded source is deleted after analysis).'
      : unread > 0
        ? `This free scan inspected ${coverage.sampledFiles} of ${coverage.totalFiles} files (${unread} unread). Upgrade for full-tree analysis, a consolidated PDF report, and a prioritised remediation backlog.`
        : `Upgrade to run deeper security, dependency, and code-quality checks across ${repoFull}, delivered as a PDF report and prioritised remediation backlog.`;
  }

  return {
    mode: 'source',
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
    portableContract: portableContract || null,
    remediations: remediations || [],
    onOpenFeedback,
  };
}

export function renderUrlSurfaceView(dom, urlResult, { onSwitchMode, onOpenFeedback = null } = {}) {
  if (dom.areaFilters) dom.areaFilters.hidden = true;
  if (dom.workingWellWrap) dom.workingWellWrap.hidden = true;
  if (dom.inventoryDetails) dom.inventoryDetails.hidden = true;

  const targetUrl = urlResult.finalUrl || urlResult.requestedUrl;
  let hostLabel = targetUrl;
  try {
    hostLabel = new URL(targetUrl).hostname;
  } catch {
    /* ignore */
  }

  if (dom.repoName) dom.repoName.textContent = targetUrl;
  if (dom.repoLink) {
    dom.repoLink.href = targetUrl;
    dom.repoLink.removeAttribute('aria-disabled');
  }
  if (dom.repoNote) {
    dom.repoNote.textContent = urlResult.assessmentLabel || 'Published-App Surface Check (Observable Only)';
  }

  const verdictLabel = urlResult.verdict?.label || 'Surface gaps found';
  const verdictToneKey = verdictTone(verdictLabel);
  if (dom.gradeValue) {
    dom.gradeValue.textContent = verdictLabel;
    dom.gradeValue.className = `verdict-badge ${verdictToneKey}`;
  }
  if (dom.summary) {
    dom.summary.textContent = copyText(urlResult.verdict?.summary, 'Observable HTTP and HTML checks completed.');
  }
  if (dom.coverage) {
    const kb = Math.round((urlResult.bytesRead || 0) / 1024);
    const linkCount = urlResult.checksSummary?.links?.checkedCount || 0;
    dom.coverage.textContent = `HTTP ${urlResult.status} · ${kb} KB HTML inspected · ${linkCount} same-origin link(s) checked · ${urlResult.durationMs || 0} ms.`;
  }

  if (dom.surfaceLimitations) {
    dom.surfaceLimitations.hidden = false;
    dom.surfaceLimitations.replaceChildren();
    dom.surfaceLimitations.append(el('strong', null, 'Published-App Surface Check (Observable Only)'));
    const ul = el('ul', 'inventory-list');
    for (const line of urlResult.limitations || []) {
      ul.append(el('li', null, line));
    }
    dom.surfaceLimitations.append(ul);
    if (typeof onSwitchMode === 'function') {
      const actions = el('div', 'picker-actions');
      const zipBtn = el('button', 'btn-secondary btn-xs', 'Switch to Local ZIP archive');
      zipBtn.type = 'button';
      zipBtn.addEventListener('click', () => onSwitchMode('zip'));
      const ghBtn = el('button', 'btn-secondary btn-xs', 'Switch to Public GitHub URL');
      ghBtn.type = 'button';
      ghBtn.addEventListener('click', () => onSwitchMode('github'));
      actions.append(zipBtn, ghBtn);
      dom.surfaceLimitations.append(actions);
    }
  }

  const cs = urlResult.checksSummary || {};
  const headerMissing = 5 - (cs.headers?.presentCount || 0);
  const surfaceCards = [
    {
      label: 'Transport and HTTPS',
      applicable: true,
      status: cs.transport?.https && cs.transport?.status < 400 ? 'Working well' : 'Fix now',
      customDetail: cs.transport?.https
        ? `HTTPS active (HTTP ${cs.transport?.status}, ${cs.transport?.redirectCount || 0} redirect hop(s)).`
        : `Served over plain HTTP (${cs.transport?.status || 'unknown'}).`,
    },
    {
      label: 'Security headers',
      applicable: true,
      status: headerMissing === 0 ? 'Working well' : headerMissing >= 3 ? 'Investigate' : 'Improve',
      customDetail: `${cs.headers?.presentCount || 0} of 5 baseline headers present (HSTS, CSP, nosniff, frame, referrer).`,
    },
    {
      label: 'Metadata and accessibility',
      applicable: Boolean(cs.metadata?.inspected),
      status: !cs.metadata?.inspected
        ? 'Not applicable'
        : !cs.metadata?.hasTitle || !cs.metadata?.hasViewport || (cs.metadata?.imgsMissingAlt || 0) > 0
          ? 'Investigate'
          : !cs.metadata?.lang || !cs.metadata?.hasDescription || cs.metadata?.h1Count === 0
            ? 'Improve'
            : 'Working well',
      customDetail: cs.metadata?.inspected
        ? `title: ${cs.metadata.hasTitle ? 'yes' : 'no'} · viewport: ${cs.metadata.hasViewport ? 'yes' : 'no'} · images missing alt: ${cs.metadata.imgsMissingAlt}`
        : 'Response was not HTML.',
    },
    {
      label: 'Discovery and links',
      applicable: true,
      status: (cs.links?.brokenCount || 0) > 0
        ? 'Investigate'
        : (!cs.discovery?.robots?.ok || !cs.discovery?.sitemap?.ok)
          ? 'Improve'
          : 'Working well',
      customDetail: `robots.txt: ${cs.discovery?.robots?.ok ? 'ok' : 'missing'} · sitemap.xml: ${cs.discovery?.sitemap?.ok ? 'ok' : 'missing'} · ${cs.links?.brokenCount || 0}/${cs.links?.checkedCount || 0} broken links`,
    },
  ];
  renderAreaScorecard(dom.areasGrid, surfaceCards);

  if (dom.remediationPanel) dom.remediationPanel.hidden = true;
  const findings = (urlResult.findings || []).map((f) => ({
    ...f,
    ruleId: f.id,
    ruleVersion: '1.0.0',
    findingId: f.id,
    evidence: Array.isArray(f.evidence) ? f.evidence : [],
  }));
  renderFindingsList(dom.findingsWrap, dom.findingsTitle, findings, {
    owner: 'local',
    repo: hostLabel,
    branch: 'HEAD',
    privateSource: true,
    activeArea: 'all',
    onOpenFeedback,
  });

  if (dom.resultCtaTitle && dom.resultCtaDetail) {
    dom.resultCtaTitle.textContent = '';
    dom.resultCtaTitle.append(el('strong', null, `Inspect the source code behind ${hostLabel}`));
    dom.resultCtaDetail.textContent =
      'Observable checks cannot read backend logic, database permissions, or authentication rules. Upload a Local ZIP export free in your browser or run the A$79 assessment for full-tree source analysis.';
  }

  return {
    mode: 'url-surface',
    repoFull: targetUrl,
    repoUrl: targetUrl,
    verdictLabel,
    areas: surfaceCards,
    findings,
    coverage: {
      sampledFiles: cs.links?.checkedCount || 0,
      totalFiles: cs.links?.checkedCount || 0,
      bytesRead: urlResult.bytesRead || 0,
      truncated: Boolean(urlResult.truncatedHtml),
    },
    owner: 'local',
    repo: hostLabel,
    branch: 'HEAD',
    privateSource: true,
  };
}
