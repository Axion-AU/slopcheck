/* Slopcheck — static, browser-only repo risk scan.
   Everything runs client-side against GitHub's public API and raw file CDN. */

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";

const MAX_FILES = 40;
const MAX_FILE_BYTES = 80 * 1024;
const MAX_TOTAL_BYTES = 600 * 1024;

const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|go|php|java|kt|swift|cs|rs)$/i;
const PRIORITY = [
  "package.json", "tsconfig.json", "jsconfig.json", ".eslintrc", ".eslintrc.json",
  "eslint.config.js", "eslint.config.mjs", "next.config.js", "next.config.ts",
  "vite.config.ts", "vite.config.js", "README.md", "wrangler.toml", "wrangler.jsonc",
  "docker-compose.yml", "Dockerfile", ".gitignore",
];

const els = {
  form: document.getElementById("scan"),
  repo: document.getElementById("repo"),
  btn: document.getElementById("scan-btn"),
  status: document.getElementById("status"),
  result: document.getElementById("result"),
  scoreNum: document.getElementById("score-num"),
  gauge: document.getElementById("gauge-fill"),
  repoName: document.getElementById("repo-name"),
  grade: document.getElementById("grade"),
  summary: document.getElementById("summary"),
  tally: document.getElementById("tally"),
  scanned: document.getElementById("scanned"),
  findings: document.getElementById("findings"),
  share: document.getElementById("share-link"),
  copy: document.getElementById("copy-btn"),
};

function parseRepo(input) {
  let s = String(input || "").trim();
  if (!s) return null;
  s = s.replace(/^git@github\.com:/i, "").replace(/^https?:\/\/(www\.)?github\.com\//i, "");
  s = s.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  const parts = s.split(/[\/\s]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return { owner, repo };
}

async function gh(path) {
  const res = await fetch(API + path, { headers: { Accept: "application/vnd.github+json" } });
  if (res.status === 404) throw new Error("NOT_FOUND");
  if (res.status === 403 || res.status === 429) throw new Error("RATE_LIMIT");
  if (!res.ok) throw new Error("HTTP_" + res.status);
  return res.json();
}

async function raw(owner, repo, branch, path) {
  const url = `${RAW}/${owner}/${repo}/${encodeURIComponent(branch)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  return res.text();
}

function pickFiles(tree, meta) {
  const blobs = tree.filter((n) => n.type === "blob");
  const paths = blobs.map((n) => n.path);
  const chosen = [];
  const seen = new Set();

  const add = (path) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    chosen.push(path);
  };

  // Root-level config first.
  for (const name of PRIORITY) {
    if (paths.includes(name)) add(name);
  }
  paths.filter((p) => p.startsWith(".github/workflows/") && /\.ya?ml$/i.test(p)).slice(0, 2).forEach(add);

  // Then source files, shallow first, so the sample spans the app rather than one folder.
  const sources = paths
    .filter((p) => SOURCE_EXT.test(p))
    .filter((p) => !/node_modules|vendor|dist|build|\.next\//i.test(p))
    .sort((a, b) => {
      const da = a.split("/").length;
      const db = b.split("/").length;
      if (da !== db) return da - db;
      return a.length - b.length;
    });

  // Spread the sample across top-level folders.
  const byRoot = new Map();
  for (const p of sources) {
    const root = p.includes("/") ? p.split("/")[0] : "_root";
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(p);
  }
  const roots = [...byRoot.keys()];
  let round = 0;
  while (chosen.length < MAX_FILES && roots.length) {
    let added = false;
    for (const r of roots) {
      const list = byRoot.get(r);
      if (round < list.length && chosen.length < MAX_FILES) {
        add(list[round]);
        added = true;
      }
    }
    if (!added) break;
    round++;
  }

  return { paths, chosen };
}

function countMatches(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}

function analyse({ meta, tree, paths, files }) {
  const findings = [];
  const lowerPaths = paths.map((p) => p.toLowerCase());
  const sourceText = Object.entries(files)
    .filter(([p]) => SOURCE_EXT.test(p))
    .map(([, t]) => t)
    .join("\n");
  const pkg = files["package.json"] ? safeJSON(files["package.json"]) : null;
  const tsconfig = files["tsconfig.json"] ? safeJSON(files["tsconfig.json"]) : null;

  const push = (sev, points, title, detail, evidence = []) => {
    if (points <= 0) return;
    findings.push({ sev, points, title, detail, evidence: evidence.slice(0, 5) });
  };

  // 1. Tests
  const testFiles = paths.filter((p) => /(^|\/)(__tests__|tests?|spec)\//i.test(p) || /\.(test|spec)\.[a-z]+$/i.test(p));
  const hasTestScript = !!(pkg && pkg.scripts && pkg.scripts.test && !/no test specified/i.test(pkg.scripts.test));
  if (!testFiles.length) {
    push(
      "high", 16,
      "No tests anywhere in the repository",
      hasTestScript
        ? "package.json defines a test script, but there are no test files in the tree. The script probably exits with an error or runs nothing."
        : "There are no test files and no meaningful test script. Every future change is checked by a person clicking around, or not at all."
    );
  } else if (testFiles.length < 3 && paths.filter((p) => SOURCE_EXT.test(p)).length > 15) {
    push("medium", 7, "Tests cover almost none of the codebase", `${testFiles.length} test file${testFiles.length === 1 ? "" : "s"} against a large source tree.`, testFiles);
  }

  // 2. Type escapes
  const tsIgnores = countMatches(sourceText, /@ts-(ignore|expect-error|nocheck)/g);
  const asAny = countMatches(sourceText, /\bas any\b/g);
  if (tsIgnores + asAny > 0) {
    const points = tsIgnores + asAny >= 15 ? 10 : tsIgnores + asAny >= 4 ? 6 : 3;
    push(
      points >= 6 ? "medium" : "low", points,
      "TypeScript is being told to stop checking",
      `${tsIgnores} @ts-ignore/@ts-expect-error marker${tsIgnores === 1 ? "" : "s"} and ${asAny} "as any" cast${asAny === 1 ? "" : "s"} in the sampled files. Each one is a place where the compiler was silenced.`
    );
  }
  if (tsconfig && tsconfig.compilerOptions) {
    const o = tsconfig.compilerOptions;
    if (o.strict === false || o.strict === undefined) {
      push("medium", 6, "TypeScript strict mode is off", "Without `strict`, null checks and implicit any are not enforced. This is the difference between TypeScript as a type system and TypeScript as decoration.");
    }
  }

  // 3. Lint suppression
  const eslintDisables = countMatches(sourceText, /eslint-disable(-next-line|-line)?/g);
  if (eslintDisables >= 3) {
    push(eslintDisables >= 20 ? "medium" : "low", eslintDisables >= 20 ? 6 : 3, "Lint rules are suppressed in the code", `${eslintDisables} eslint-disable comment${eslintDisables === 1 ? "" : "s"}. Suppression is not automatically wrong, but a high count usually means the rules were fighting the code.`);
  }

  // 4. Secrets
  const secretHits = [];
  const secretPatterns = [
    /\bsk-[A-Za-z0-9_-]{20,}/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  ];
  for (const [path, text] of Object.entries(files)) {
    if (/\.(md|txt)$/i.test(path)) continue;
    for (const re of secretPatterns) {
      if (re.test(text)) secretHits.push(path);
      re.lastIndex = 0;
    }
  }
  const assignedSecret = /(?:api[_-]?key|apikey|secret|token|password|passwd)\s*[:=]\s*['"]([A-Za-z0-9_\-.]{16,})['"]/gi;
  for (const [path, text] of Object.entries(files)) {
    if (/\.(md|txt)$/i.test(path)) continue;
    let m;
    while ((m = assignedSecret.exec(text))) {
      const val = m[1].toLowerCase();
      if (/your|example|placeholder|changeme|xxxx|redacted|process\.env|<|\$\{/.test(val)) continue;
      secretHits.push(path);
      break;
    }
  }
  if (secretHits.length) {
    push("high", 26, "A key-shaped string is committed in the repo", "A credential pattern was found in a file that is part of the repository. If it is live, rotate it now. Deleting the line does not remove it from git history.", [...new Set(secretHits)]);
  }

  // 5. Committed env files
  const envFiles = paths.filter((p) => /(^|\/)\.env($|\.)|(^|\/)\.env\.(local|production|prod|development|dev)$/i.test(p) && !/\.env\.(example|sample|template)$/i.test(p));
  if (envFiles.length) {
    push("high", 18, "Environment files are committed", "A real .env file in the tree usually means a real credential in the history. Even an empty one is a habit that ends badly.", envFiles);
  }

  // 6. Dependency and build folders committed
  const junkDirs = ["node_modules/", "dist/", "build/", ".next/", "vendor/", "coverage/"];
  const junk = junkDirs.filter((d) => lowerPaths.some((p) => p.startsWith(d) || p.includes("/" + d)));
  if (junk.length) {
    push("medium", 8, "Build output or dependencies are committed", "Generated files and installed packages belong in .gitignore. Committed build output drifts from source and makes review unreliable.", junk);
  }

  // 7. CI
  const ci = paths.filter((p) => /^\.github\/workflows\/.+\.ya?ml$/i.test(p));
  if (!ci.length) {
    push("low", 3, "No continuous integration", "Nothing runs on push. Tests, if they exist, run only when someone remembers.");
  }

  // 8. Lockfile
  const lockfiles = paths.filter((p) => /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum)$/i.test(p));
  if (pkg && !lockfiles.length) {
    push("medium", 6, "No lockfile", "Dependencies are not pinned. Two installs a week apart can produce different applications, and a broken transitive release lands without warning.");
  }
  if (lockfiles.length > 1) {
    push("low", 3, "More than one package manager lockfile", "Mixed lockfiles mean the team is not agreed on the toolchain. Clean installs are not reproducible.", lockfiles);
  }

  // 9. Placeholder content
  const placeholders = countMatches(sourceText, /lorem ipsum|your[-_ ]api[-_ ]key|example\.com|todo: implement|coming soon|placeholder/gi);
  if (placeholders >= 3) {
    push("medium", 8, "Placeholder content is still in the code", `${placeholders} placeholder string${placeholders === 1 ? "" : "s"} in the sampled source. Some of this is normal. A cluster of it usually means a surface was demoed and never finished.`);
  }

  // 10. TODO density
  const todos = countMatches(sourceText, /\b(TODO|FIXME|HACK|XXX)\b/g);
  if (todos >= 8) {
    push("low", Math.min(6, Math.round(todos / 5)), "A large backlog of unresolved markers", `${todos} TODO/FIXME/HACK markers in the sampled files. Not evidence of a defect; evidence that the code was written faster than it was finished.`);
  }

  // 11. Unsafe HTML / eval
  const unsafe = countMatches(sourceText, /dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\(|\beval\(|new Function\(/g);
  if (unsafe) {
    push(unsafe >= 4 ? "high" : "medium", unsafe >= 4 ? 14 : 9, "Unsafe HTML or dynamic code execution", `${unsafe} use${unsafe === 1 ? "" : "s"} of raw HTML injection or eval-style execution. With any user-controlled input this becomes cross-site scripting. With none, it is still a trap for the next change.`);
  }

  // 12. Debug output
  const logs = countMatches(sourceText, /console\.(log|debug)\(/g);
  if (logs >= 12) {
    push("low", 2, "Debug logging left in", `${logs} console.log/debug calls in the sample. Harmless until it is printing customer data into a browser console or a log aggregator.`);
  }

  // 13. Large files
  const big = Object.entries(files).filter(([, t]) => t.split("\n").length > 900).map(([p]) => p);
  if (big.length) {
    push("low", 4, "Very large source files", "One file with hundreds of lines is normal. One file with thousands usually means several concerns that cannot be tested or reviewed separately.", big);
  }

  // 14. README
  const readme = Object.entries(files).find(([p]) => /^readme\.md$/i.test(p));
  if (!readme || (readme[1] || "").trim().length < 200) {
    push("low", 2, "No usable README", "No description of what this is, how to run it, or who owns it. That cost is paid by whoever touches it next, including future you.");
  }

  // 15. Auth surface with no notes? Use dependency signal only.
  if (pkg && pkg.dependencies && pkg.dependencies.next && !files["middleware.ts"] && !paths.some((p) => /middleware\.(ts|js)$/i.test(p))) {
    // Not a finding, deliberately. Mentioned in limits instead.
  }

  findings.sort((a, b) => b.points - a.points || sevRank(b.sev) - sevRank(a.sev));
  return findings;
}

function sevRank(s) { return s === "high" ? 3 : s === "medium" ? 2 : 1; }

function safeJSON(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function gradeFor(score) {
  if (score < 15) return { label: "Clean enough", tone: "ok", line: "Nothing structural stands out in the sample. That is not a clean bill of health — it means the usual failure patterns are absent." };
  if (score < 30) return { label: "Ship with fixes", tone: "ok", line: "A handful of fixable gaps. Clear the high-severity items before a real customer depends on this." };
  if (score < 50) return { label: "Fix before customers", tone: "medium", line: "The code works, but it is carrying debt that will slow every change and hide every bug." };
  if (score < 70) return { label: "Risky", tone: "medium", line: "Several patterns that make production incidents likely and diagnosis slow. Budget for remediation, not just fixes." };
  return { label: "Do not ship this yet", tone: "high", line: "The sample shows multiple high-severity patterns at once. This needs a stop-and-fix pass before it takes customer data or money." };
}

function render(meta, treePaths, findings, sampledCount, truncated) {
  const score = Math.min(100, findings.reduce((n, f) => n + f.points, 0));
  const g = gradeFor(score);
  const counts = {
    high: findings.filter((f) => f.sev === "high").length,
    medium: findings.filter((f) => f.sev === "medium").length,
    low: findings.filter((f) => f.sev === "low").length,
  };

  els.repoName.textContent = meta.full_name + (meta.private ? " · private" : "");
  els.grade.textContent = g.label;
  els.summary.textContent = g.line;
  els.scoreNum.textContent = "0";
  els.result.hidden = false;

  const toneColor = g.tone === "high" ? "#ff6b6b" : g.tone === "medium" ? "#f0b429" : "#5eead4";
  els.gauge.style.stroke = toneColor;
  const circ = 2 * Math.PI * 52;
  els.gauge.style.strokeDashoffset = String(circ - (circ * score) / 100);

  let n = 0;
  const target = score;
  clearInterval(render._timer);
  render._timer = setInterval(() => {
    n += Math.max(1, Math.ceil(target / 22));
    if (n >= target) { n = target; clearInterval(render._timer); }
    els.scoreNum.textContent = String(n);
  }, 28);
  if (target === 0) els.scoreNum.textContent = "0";

  els.tally.innerHTML = [
    counts.high ? `<li><span class="dot high"></span>${counts.high} high</li>` : "",
    counts.medium ? `<li><span class="dot medium"></span>${counts.medium} medium</li>` : "",
    counts.low ? `<li><span class="dot low"></span>${counts.low} low</li>` : "",
  ].join("");

  const srcCount = treePaths.filter((p) => SOURCE_EXT.test(p)).length;
  els.scanned.textContent =
    `Sampled ${sampledCount} files of ${treePaths.length} in the tree (${srcCount} source files, default branch). ` +
    (truncated ? "GitHub truncated the tree listing, so this sample is partial. " : "") +
    "Heuristic scan, not a security audit.";

  els.findings.innerHTML = findings.length
    ? findings.map((f) => `
      <article class="finding ${f.sev}">
        <div class="bar"></div>
        <div>
          <h3>${esc(f.title)}</h3>
          <p>${esc(f.detail)}</p>
          ${f.evidence.length ? `<div class="evidence">${f.evidence.map((p) => `<code>${esc(p)}</code>`).join("")}</div>` : ""}
        </div>
      </article>`).join("")
    : `<p class="clean">No findings in the sample. Rare, and worth a second look at what the sample missed.</p>`;

  const url = new URL(location.href);
  url.searchParams.set("repo", meta.full_name);
  els.share.value = url.toString();
  history.replaceState(null, "", url.toString());

  const order = document.getElementById("order-link");
  order.href = `mailto:hello@axionventures.com.au?subject=${encodeURIComponent("Second opinion: " + meta.full_name)}&body=${encodeURIComponent("Repo: https://github.com/" + meta.full_name + "\nSlopcheck score: " + score + "/100\n\nWhat I need to know:")}`;

  els.result.scrollIntoView({ behavior: "smooth", block: "start" });
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function setStatus(msg, isError = false) {
  if (!msg) { els.status.hidden = true; return; }
  els.status.hidden = false;
  els.status.textContent = msg;
  els.status.classList.toggle("error", isError);
}

async function runScan(input) {
  const parsed = parseRepo(input);
  if (!parsed) { setStatus("Use the form owner/repository, e.g. Axion-AU/zetto.", true); return; }

  els.btn.disabled = true;
  els.result.hidden = true;
  setStatus("Reading repository tree…");

  try {
    const meta = await gh(`/repos/${parsed.owner}/${parsed.repo}`);
    const branch = meta.default_branch || "main";
    let treeData;
    try {
      treeData = await gh(`/repos/${parsed.owner}/${parsed.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    } catch (e) {
      if (e.message === "HTTP_404") throw new Error("EMPTY_REPO");
      throw e;
    }
    const tree = treeData.tree || [];
    setStatus(`Sampling files (0/${MAX_FILES})…`);

    const { paths, chosen } = pickFiles(tree, meta);
    const files = {};
    let bytes = 0;
    let fetched = 0;

    for (const path of chosen) {
      if (bytes >= MAX_TOTAL_BYTES) break;
      const text = await raw(parsed.owner, parsed.repo, branch, path).catch(() => null);
      if (text == null) continue;
      if (text.length > MAX_FILE_BYTES) continue;
      bytes += text.length;
      files[path] = text;
      fetched++;
      if (fetched % 5 === 0) setStatus(`Sampling files (${fetched}/${chosen.length})…`);
    }

    setStatus("Checking patterns…");
    const findings = analyse({ meta, tree, paths, files });
    render(meta, paths, findings, fetched, !!treeData.truncated);
    setStatus("");
  } catch (err) {
    const map = {
      NOT_FOUND: "That repository is private, renamed or does not exist. Slopcheck only reads public repos.",
      EMPTY_REPO: "The repository appears to be empty.",
      RATE_LIMIT: "GitHub is rate-limiting this browser. Wait a minute and try again, or sign in to GitHub and retry.",
    };
    setStatus(map[err.message] || "Scan failed: " + err.message + ". Try again.", true);
  } finally {
    els.btn.disabled = false;
  }
}

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  runScan(els.repo.value);
});

document.querySelectorAll(".linkbtn").forEach((b) => {
  b.addEventListener("click", () => {
    els.repo.value = b.dataset.repo;
    runScan(b.dataset.repo);
  });
});

els.copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(els.share.value);
    els.copy.textContent = "Copied";
    setTimeout(() => (els.copy.textContent = "Copy"), 1600);
  } catch {
    els.share.select();
    document.execCommand("copy");
  }
});

// Deep link: ?repo=owner/name
const initial = new URL(location.href).searchParams.get("repo");
if (initial) {
  els.repo.value = initial;
  runScan(initial);
}
