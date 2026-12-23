/* Renders the free public-site design and copy preview. */

import { el, copyText } from "./render-result.js";

function row(label, text) {
  const wrap = el("div", "row");
  wrap.append(el("dt", null, label));
  wrap.append(el("dd", null, text));
  return wrap;
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function renderSitePreviewView(dom, preview, { url, shareUrl, cssCount = 0 } = {}) {
  const host = hostOf(url);
  if (dom.areaFilters) dom.areaFilters.hidden = true;
  if (dom.workingWellWrap) dom.workingWellWrap.hidden = true;
  if (dom.inventoryDetails) dom.inventoryDetails.hidden = true;
  if (dom.surfaceLimitations) dom.surfaceLimitations.hidden = true;
  if (dom.remediationPanel) dom.remediationPanel.hidden = true;
  if (dom.areasGrid) dom.areasGrid.hidden = true;

  if (dom.repoName) dom.repoName.textContent = host;
  if (dom.repoLink) {
    dom.repoLink.href = url;
    dom.repoLink.removeAttribute("aria-disabled");
  }
  if (dom.repoNote) dom.repoNote.textContent = "Public page preview: design and copy";
  if (dom.gradeValue) {
    dom.gradeValue.textContent = `${preview.findings.length} things to fix first`;
    dom.gradeValue.className = "verdict-badge medium";
  }
  if (dom.summary) {
    dom.summary.textContent = `We checked the public page and CSS for ${host}. These are the findings that most affect trust and conversion.`;
  }
  if (dom.coverage) {
    dom.coverage.textContent = `Public HTML and ${cssCount} stylesheet${cssCount === 1 ? "" : "s"} checked. The full report reads the source.`;
  }

  if (dom.findingsTitle) dom.findingsTitle.textContent = "What a visitor notices first";
  const subtitle = document.getElementById("findings-subtitle");
  if (subtitle) {
    subtitle.textContent = "The three findings that most affect trust and conversion. The full report checks the source.";
  }
  if (!dom.findingsWrap) return { repoFull: host, verdictLabel: `${preview.findings.length} things to fix first`, areas: [], findings: preview.findings, coverage: {} };
  dom.findingsWrap.replaceChildren();

  if (preview.findings.length === 0) {
    const clean = el("div", "clean");
    clean.append(el("strong", null, "No design or copy issue stood out in the public page."));
    clean.append(
      el(
        "p",
        null,
        "That is a good sign. The full report reads the source, where the engineering, data handling and architecture risks live.",
      ),
    );
    dom.findingsWrap.append(clean);
  }

  preview.findings.forEach((finding, index) => {
    const article = el("article", `finding ${finding.severity || "low"}`);
    const headingId = `site-preview-finding-${index}`;
    article.setAttribute("aria-labelledby", headingId);
    const head = el("div", "finding-head");
    head.append(el("span", "area-tag", finding.area === "copy" ? "Copy" : "Design"));
    const title = el("h3", null, copyText(finding.title));
    title.id = headingId;
    head.append(title);
    article.append(head);

    const dl = el("dl");
    dl.append(row("Why it matters", copyText(finding.why)));
    dl.append(row("What we found", copyText(finding.evidence)));
    dl.append(row("What to do", copyText(finding.action)));
    article.append(dl);

    const actions = el("div", "finding-actions");
    const copyPrompt = el("button", "btn-secondary btn-xs", "Copy fix prompt");
    copyPrompt.type = "button";
    copyPrompt.addEventListener("click", async () => {
      const prompt = `${finding.title}\n\n${finding.why}\n\nWhat we found: ${finding.evidence}\n\nWhat to do: ${finding.action}`;
      try {
        await navigator.clipboard.writeText(prompt);
        copyPrompt.textContent = "Prompt copied";
      } catch {
        copyPrompt.textContent = "Copy failed";
      }
      setTimeout(() => { copyPrompt.textContent = "Copy fix prompt"; }, 2200);
    });
    actions.append(copyPrompt);
    article.append(actions);
    dom.findingsWrap.append(article);
  });

  if (shareUrl) {
    const share = el("div", "share-row");
    share.style.marginTop = "16px";
    const input = el("input");
    input.type = "text";
    input.readOnly = true;
    input.value = shareUrl;
    input.setAttribute("aria-label", "Share this public page check");
    const copy = el("button", "btn-secondary", "Copy check link");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(shareUrl);
        copy.textContent = "Link copied";
      } catch {
        copy.textContent = "Copy failed";
      }
      setTimeout(() => { copy.textContent = "Copy check link"; }, 2200);
    });
    share.append(input, copy);
    dom.findingsWrap.append(share);
  }

  if (dom.resultCtaTitle) dom.resultCtaTitle.textContent = "That is the public page. The full report reads the source.";
  if (dom.resultCtaDetail) {
    dom.resultCtaDetail.textContent = "The A$79 full-tree report checks engineering, design, copy and product simplicity across the codebase, with every finding, evidence and a prioritised fix list.";
  }

  return {
    repoFull: host,
    verdictLabel: `${preview.findings.length} things to fix first`,
    areas: [],
    findings: preview.findings,
    coverage: { cssCount },
  };
}
