import {
  AREA_FILTERS, buildAreaCards, buildFindings, buildMarkdownSummary,
  buildUpgradePanel, buildWorkingWell, copyText, VERDICTS,
} from './results-lib.js';

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export async function copyString(text) {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through */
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

export function buildSummaryText(options) {
  return buildMarkdownSummary(options);
}

function verdictSlug(verdict) {
  return `verdict-${String(verdict).toLowerCase().replace(/[^a-z]+/g, '-')}`;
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

function evidenceNode(evidence) {
  const list = el('ul', 'evidence-list');
  for (const item of evidence) {
    if (!item || !item.url) continue;
    const li = el('li');
    const link = el('a', null, item.label);
    link.href = item.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    li.append(link);
    list.append(li);
  }
  if (list.children.length === 0) {
    return el('span', 'evidence-empty', 'No single file. This finding covers the repository tree.');
  }
  return list;
}

function renderAreaCards(wrap, cards) {
  if (!wrap) return;
  wrap.replaceChildren();
  for (const card of cards) {
    const item = el('li', `area-card ${verdictSlug(card.verdict)}${card.applicable ? '' : ' not-applicable'}`);
    const title = el('h3', null, card.label);
    const verdict = el('span', `verdict ${verdictSlug(card.verdict)}`, card.verdict);
    const detail = el('p', 'area-detail');
    const parts = [];
    if (card.counts.fixNow) parts.push(`${card.counts.fixNow} to fix`);
    if (card.counts.investigate) parts.push(`${card.counts.investigate} to investigate`);
    if (card.counts.simplify) parts.push(`${card.counts.simplify} to simplify`);
    detail.textContent = parts.length ? parts.join(' · ') : (card.applicable ? 'No action flagged in this sample.' : 'Not applicable to this repository type.');
    item.append(title, verdict, detail);
    wrap.append(item);
  }
}

function renderFindingCard(finding, index) {
  const article = el('article', `finding ${verdictSlug(finding.verdict)}`);
  article.dataset.area = finding.area;
  const headingId = `finding-title-${index}`;
  article.setAttribute('aria-labelledby', headingId);

  const head = el('div', 'finding-head');
  const verdict = el('span', `verdict ${verdictSlug(finding.verdict)}`, finding.verdict);
  const area = el('span', 'area-tag', (AREA_FILTERS.find((f) => f.id === finding.area) || {}).label || finding.area);
  const title = el('h3', null, finding.title);
  title.id = headingId;
  head.append(verdict, area, title);
  article.append(head);

  const description = el('dl', 'finding-detail');
  description.append(
    findingRow('Why it matters', finding.consequence),
    findingRow('What was checked', finding.explanation),
    findingRow('What to change', finding.remediation),
    findingRow('Confidence', copyText(finding.confidence, 'unknown')),
    findingRow('Scope note', finding.scopeLimit),
    findingRow('Evidence', evidenceNode(finding.evidence))
  );
  article.append(description);

  const button = el('button', 'btn-secondary copy-prompt', 'Copy coding-agent fix prompt');
  button.type = 'button';
  button.dataset.analyticsEvent = 'finding_prompt_copied';
  button.dataset.analyticsProps = JSON.stringify({ area: finding.area, verdict: finding.verdict });
  button.addEventListener('click', async () => {
    const copied = await copyString(finding.agentPrompt);
    button.textContent = copied ? 'Prompt copied' : 'Select the prompt from the card';
    window.setTimeout(() => { button.textContent = 'Copy coding-agent fix prompt'; }, 2400);
  });
  article.append(button);
  return article;
}

function renderFindings(wrap, title, filters, findings, onFilter) {
  if (!wrap) return;
  wrap.replaceChildren();
  if (title) title.textContent = `Findings (${findings.length}) · all shown, never blurred or gated`;
  if (filters) {
    filters.replaceChildren();
    for (const filter of AREA_FILTERS) {
      const button = el('button', `filter${filter.id === 'all' ? ' active' : ''}`, filter.label);
      button.type = 'button';
      button.dataset.area = filter.id;
      button.setAttribute('aria-pressed', filter.id === 'all' ? 'true' : 'false');
      button.addEventListener('click', () => {
        for (const sibling of filters.children) {
          const active = sibling === button;
          sibling.classList.toggle('active', active);
          sibling.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        if (typeof onFilter === 'function') onFilter(filter.id);
      });
      filters.append(button);
    }
  }
  if (findings.length === 0) {
    const clear = el('div', 'clean');
    clear.append(
      el('strong', null, 'No findings in this sample.'),
      el('p', null, 'Every browser-safe check ran and none fired. Container-only tools still need the A$79 full-tree assessment.')
    );
    wrap.append(clear);
    return;
  }
  findings.forEach((finding, index) => wrap.append(renderFindingCard(finding, index)));
}

function renderList(wrap, values, emptyText) {
  if (!wrap) return;
  wrap.replaceChildren();
  const items = values.filter(Boolean);
  if (items.length === 0) {
    wrap.append(el('p', 'muted', emptyText));
    return;
  }
  const list = el('ul', 'plain-list');
  for (const value of items) list.append(el('li', null, copyText(value)));
  wrap.append(list);
}

export function renderResultView(dom, result, options = {}) {
  const assessment = result.assessment || {};
  const repoFullName = `${result.parsed.owner}/${result.parsed.repo}`;
  const branch = (result.meta && result.meta.default_branch) || 'HEAD';
  const areaCards = buildAreaCards(assessment);
  const findings = buildFindings(assessment, result.backlog, { repoFullName, branch });
  const workingWell = buildWorkingWell(assessment, result.executive);
  const upgrade = buildUpgradePanel(result.tree, result.sampledPaths || []);

  if (dom.repoName) dom.repoName.textContent = repoFullName;
  if (dom.repoLink) dom.repoLink.href = `https://github.com/${encodeURIComponent(result.parsed.owner)}/${encodeURIComponent(result.parsed.repo)}`;
  if (dom.repoNote) dom.repoNote.textContent = `Browser scan · ${upgrade.sampledCount} of ${upgrade.totalPaths} files sampled`;
  if (dom.summary) {
    const fixes = areaCards.filter((card) => card.verdict === VERDICTS.FIX_NOW).length;
    const partial = areaCards.filter((card) => card.verdict === VERDICTS.PARTIAL_COVERAGE).length;
    dom.summary.textContent = [
      `Four-area verdict scorecard for ${repoFullName}.`,
      fixes ? `${fixes} area${fixes === 1 ? '' : 's'} marked Fix now.` : '',
      partial ? `${partial} area${partial === 1 ? '' : 's'} have partial coverage.` : '',
    ].filter(Boolean).join(' ');
  }
  if (dom.coverage) {
    const kb = Math.round((result.tree.bytesRead || 0) / 1024);
    dom.coverage.textContent = `Sampled ${upgrade.sampledCount} of ${upgrade.totalPaths} files${kb > 0 ? ` (${kb} KB read)` : ''}${result.tree.truncated ? ' · GitHub truncated the file tree' : ''}. No code is sent to or retained by SlopCheck servers.`;
  }

  renderAreaCards(dom.areaCards, areaCards);
  renderFindings(dom.findings, dom.findingsTitle, dom.findingFilters, findings, (area) => {
    for (const card of (dom.findings && dom.findings.children) || []) {
      card.hidden = area !== 'all' && card.dataset.area !== area;
    }
  });
  renderList(dom.workingWell, workingWell, 'No verified strengths were identified in the sampled files.');

  if (dom.upgradeTitle) {
    dom.upgradeTitle.textContent = `A$79 full-tree assessment for ${repoFullName}`;
  }
  if (dom.upgradeDetail) {
    dom.upgradeDetail.textContent = upgrade.unreadCount > 0
      ? `The browser read ${upgrade.sampledCount} of ${upgrade.totalPaths} files. ${upgrade.unreadCount} files were not read; the A$79 full-tree assessment reads them and runs container-only tools.`
      : `The browser read all ${upgrade.totalPaths} sampled files; the A$79 full-tree assessment adds container-only tools and Wave 1-3 ordering.`;
  }
  renderList(dom.upgradeFiles, upgrade.unreadFiles, 'Every sampled file was read in the browser.');
  renderList(dom.upgradeTools, upgrade.containerTools, '');
  if (dom.upgradeMore && upgrade.unreadFilesTruncated) dom.upgradeMore.hidden = false;

  const markdown = buildMarkdownSummary({
    repoFullName,
    areaCards,
    findings,
    workingWell,
    coverage: { sampled: upgrade.sampledCount, total: upgrade.totalPaths },
    shareUrl: options.shareUrl || '',
    containerTools: upgrade.containerTools,
  });

  return { repoFullName, areaCards, findings, workingWell, upgrade, markdown };
}
