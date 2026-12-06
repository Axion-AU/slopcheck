// src/analysis.js
var SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|go|php|java|kt|swift|cs|rs)$/i;
var DOC_EXT = /\.(?:md|markdown|txt|rst)$/i;
var BUILD_DIRS = [
  "node_modules",
  "dist",
  "build",
  ".next",
  "coverage",
  ".cloudflare",
  ".wrangler",
  ".vercel",
  ".netlify",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".turbo"
];
var BUILD_SEGMENTS = new Set(BUILD_DIRS);
var LOCKFILE_MANAGERS = /* @__PURE__ */ new Map([
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
  ["Cargo.lock", "cargo"],
  ["go.sum", "go"]
]);
var TEST_PATH = /(^|\/)(?:__tests__|tests?|spec|fixtures)\/|\.(?:test|spec)\.[^./]+$|(^|\/)(?:test_[^/]+\.py|[^/]*_test\.(?:py|go|rb|rs))$/i;
function isSource(path) {
  return SOURCE_EXT.test(path);
}
function basename(path) {
  const parts = path.split("/");
  return parts[parts.length - 1];
}
function comparePaths(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
function countMatches(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}
function safeJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function safeJSONC(text) {
  if (typeof text !== "string") return null;
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 1;
      out += " ";
      continue;
    }
    out += ch;
  }
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    cleaned += ch;
  }
  return safeJSON(cleaned);
}
function severityRank(severity) {
  return severity === "high" ? 3 : severity === "medium" ? 2 : 1;
}
function stripCommentsAndStrings(text) {
  let out = "";
  let regexAllowed = true;
  const regexBeforeKeyword = /(?:^|[^A-Za-z0-9_$])(?:return|throw|case|typeof|void|delete|in|instanceof|new|await|yield)$/;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 1;
      out += " ";
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
      regexAllowed = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === quote || text[i] === "\n") break;
        i++;
      }
      out += quote === '"' ? '""' : "''";
      regexAllowed = false;
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === "`") break;
        i++;
      }
      out += "``";
      regexAllowed = false;
      continue;
    }
    if (ch === "/" && regexAllowed && next && next !== "/" && next !== "*") {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < text.length && text[j] !== "\n") {
        const c = text[j];
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]" && inClass) inClass = false;
        else if (c === "/" && !inClass) {
          closed = true;
          break;
        }
        j++;
      }
      if (closed) {
        j++;
        while (j < text.length && /[a-z]/i.test(text[j])) j++;
        i = j - 1;
        out += "/_/";
        regexAllowed = false;
        continue;
      }
    }
    out += ch;
    if (!/\s/.test(ch)) {
      if ("=(,[!&:?;{}+-*~^%<>".includes(ch)) {
        regexAllowed = true;
      } else if (")]".includes(ch)) {
        regexAllowed = false;
      } else if (/[A-Za-z0-9_$]/.test(ch)) {
        const tail = out.slice(-16);
        regexAllowed = regexBeforeKeyword.test(tail);
      } else {
        regexAllowed = false;
      }
    } else if (ch === "\n") {
      const trimmedEnd = out.trimEnd();
      if (!trimmedEnd || "[;{},(=:?&|!+-*/".includes(trimmedEnd[trimmedEnd.length - 1])) {
        regexAllowed = true;
      }
    }
  }
  return out;
}
function isTypeScript(path) {
  return /\.(?:ts|tsx|mts|cts)$/i.test(path);
}
function uniq(list) {
  return [...new Set(list)];
}
function joinWords(words) {
  if (words.length <= 1) return words[0] || "";
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
function gradeFor(score) {
  if (score < 15) {
    return {
      label: "Clean enough",
      tone: "ok",
      line: "Nothing structural stands out in the sample. This is not a clean bill of health; it means the usual failure patterns are absent."
    };
  }
  if (score < 30) {
    return {
      label: "Ship with fixes",
      tone: "ok",
      line: "A handful of fixable gaps. Clear the high-severity items before a real customer depends on this."
    };
  }
  if (score < 50) {
    return {
      label: "Fix before customers",
      tone: "medium",
      line: "The code works, but it is carrying debt that will slow every change and hide every bug."
    };
  }
  if (score < 70) {
    return {
      label: "Risky",
      tone: "medium",
      line: "Several patterns that make production incidents likely and diagnosis slow. Budget for remediation, not just fixes."
    };
  }
  return {
    label: "Do not ship this yet",
    tone: "high",
    line: "The sample shows multiple high-severity patterns at once. This needs a stop-and-fix pass before it takes customer data or money."
  };
}
function analyse(input) {
  const raw = input || {};
  const meta = raw.meta && typeof raw.meta === "object" ? raw.meta : {};
  const fullTree = meta.fullTree === true;
  const evidenceWord = fullTree ? "the repository" : "the sample";
  const paths = Array.isArray(raw.paths) ? raw.paths : [];
  const files = raw.files && typeof raw.files === "object" ? raw.files : {};
  const allPaths = uniq(paths.filter((p) => typeof p === "string" && p.length > 0));
  const fileEntries = Object.entries(files).filter(
    ([path, text]) => typeof path === "string" && typeof text === "string"
  );
  const sourceEntries = fileEntries.filter(
    ([path]) => isSource(path) && !/(^|\/)fixtures\//i.test(path)
  );
  const sourcePaths = allPaths.filter(
    (path) => isSource(path) && !TEST_PATH.test(path) && !path.split("/").some((segment) => BUILD_DIRS.includes(segment.toLowerCase()))
  );
  const sourceCount = sourcePaths.length;
  const testFiles = allPaths.filter((p) => TEST_PATH.test(p));
  const pkgText = typeof files["package.json"] === "string" ? files["package.json"] : null;
  const pkg = pkgText ? safeJSON(pkgText) : null;
  const testScript = pkg && pkg.scripts && typeof pkg.scripts.test === "string" ? pkg.scripts.test : "";
  const hasRealTestScript = !!testScript && !/no test specified|^echo\b.*\bno test\b/i.test(testScript);
  const findings = [];
  const push = (finding) => findings.push(finding);
  if (allPaths.length === 0 && fileEntries.length === 0) {
    return {
      findings: [],
      score: 0,
      grade: gradeFor(0),
      coverage: {
        sampledFiles: 0,
        sampledSourceFiles: 0,
        treeFiles: 0,
        sourceFiles: 0,
        testFiles: 0,
        truncated: !!(meta && meta.truncated)
      }
    };
  }
  if (testFiles.length === 0) {
    const truncated = !!(meta && meta.truncated);
    push({
      id: "no-tests",
      severity: "high",
      points: 16,
      title: truncated ? "No test files in the visible tree" : "No test files in the repository",
      checked: "Looked for test files across the whole file tree and for a real test script in package.json.",
      why: hasRealTestScript ? "A test script is declared, but there are no test files for it to run. Every change is still verified by clicking, not by the suite." : "Without tests, every change is verified by clicking. Regressions reach customers and each fix risks another.",
      confidence: truncated ? "low" : "high",
      limitation: truncated ? "GitHub truncated the tree listing, so test files may exist outside the visible tree. This absence is not established." : "Presence only. A test file or test script does not prove the tests assert anything, and a test convention this scan does not recognise (for example a custom script) will look like an absence.",
      evidence: testFiles.slice(0, 5)
    });
  }
  if (testFiles.length > 0 && testFiles.length < 3 && sourceCount > 15) {
    push({
      id: "thin-tests",
      severity: "medium",
      points: 7,
      title: "Tests cover almost none of the codebase",
      checked: "Counted test files in the tree and source files, then compared the two totals.",
      why: `${testFiles.length} test file${testFiles.length === 1 ? "" : "s"} against ${sourceCount} source files. Most changes have no test that would notice them breaking.`,
      confidence: "medium",
      limitation: "File counts only. One large test file can cover more than ten small ones, and this says nothing about assertion quality.",
      evidence: testFiles.slice(0, 5)
    });
  }
  const tsEntries = sourceEntries.filter(([path]) => isTypeScript(path));
  const tsRawText = tsEntries.map(([, text]) => text).join("\n");
  const tsText = tsEntries.map(([, text]) => stripCommentsAndStrings(text)).join("\n");
  const tsEscapes = countMatches(tsRawText, /@ts-(?:ignore|expect-error)\b/g);
  const asAny = countMatches(tsText, /\bas\s+any\b/g);
  const escapeCount = tsEscapes + asAny;
  if (escapeCount > 0) {
    const points = escapeCount >= 15 ? 10 : escapeCount >= 4 ? 6 : 3;
    push({
      id: "type-escapes",
      severity: points >= 6 ? "medium" : "low",
      points,
      title: "TypeScript is being told to stop checking",
      checked: fullTree ? "Counted @ts-ignore and @ts-expect-error markers and `as any` casts in every TypeScript file in the repository." : "Counted @ts-ignore and @ts-expect-error markers and `as any` casts in the sampled source files.",
      why: `${tsEscapes} suppression marker${tsEscapes === 1 ? "" : "s"} and ${asAny} \`as any\` cast${asAny === 1 ? "" : "s"} in ${evidenceWord}. Each one is a place where the compiler was silenced instead of the type being fixed.`,
      confidence: "high",
      limitation: fullTree ? "Counts TypeScript files across the whole tree, after removing comments and string literals. One suppression can be entirely reasonable." : "Counts TypeScript files in the 40-file sample, after removing comments and string literals. A marker in an unsampled file is invisible, and one suppression can be entirely reasonable.",
      evidence: tsEntries.filter(
        ([, text]) => /@ts-(?:ignore|expect-error)\b/.test(text) || /\bas\s+any\b/.test(stripCommentsAndStrings(text))
      ).map(([path]) => path).slice(0, 5)
    });
  }
  const tsconfig = typeof files["tsconfig.json"] === "string" ? safeJSONC(files["tsconfig.json"]) : null;
  if (tsconfig && typeof tsconfig === "object") {
    const options = tsconfig.compilerOptions;
    const strictOff = !options || options.strict === false || options.strict === void 0;
    if (strictOff) {
      push({
        id: "strict-off",
        severity: "medium",
        points: 6,
        title: "TypeScript strict mode is off",
        checked: "Read tsconfig.json and inspected compilerOptions.strict for `true`.",
        why: "Without `strict`, null checks and implicit any are not enforced. This is the difference between TypeScript as a type system and TypeScript as decoration.",
        confidence: tsconfig.extends ? "medium" : "high",
        limitation: tsconfig.extends ? "The config extends another file that may set strict. Only the local tsconfig was read." : "Only the root tsconfig.json was read; another config could apply to part of the build.",
        evidence: ["tsconfig.json"]
      });
    }
  }
  const envFiles = allPaths.filter((path) => {
    const base = basename(path);
    if (!/^\.env(?:\.|$)/i.test(base)) return false;
    if (/\.(?:example|sample|template|dist)$/i.test(base)) return false;
    return !/(^|\/)(?:test|tests|__tests__|spec|fixtures)\//i.test(path);
  });
  if (envFiles.length > 0) {
    push({
      id: "committed-env",
      severity: "high",
      points: 18,
      title: "Environment files are committed",
      checked: "Scanned the file tree for .env files, excluding .env.example, .env.sample and .env.template.",
      why: "A real .env file in the tree usually means a real credential in the history. Even an empty one is a habit that ends badly.",
      confidence: "high",
      limitation: "Presence only. The file may be empty or hold non-secret local settings; values were not treated as live without a key-shaped match.",
      evidence: envFiles.slice(0, 5)
    });
  }
  const secretPatterns = [
    /\bsk-[A-Za-z0-9_-]{20,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/
  ];
  const assignedSecret = /(?:api[_-]?key|apikey|secret|token|password|passwd)\s*[:=]\s*['"]([A-Za-z0-9_\-.]{16,})['"]/gi;
  const secretHits = [];
  for (const [path, text] of fileEntries) {
    if (DOC_EXT.test(path)) continue;
    if (/(^|\/)fixtures\//i.test(path)) continue;
    const isTestFile2 = TEST_PATH.test(path);
    if (secretPatterns.some((re) => re.test(text))) {
      secretHits.push(path);
      continue;
    }
    for (const match of text.matchAll(assignedSecret)) {
      const value = match[1].toLowerCase();
      if (/your|example|placeholder|changeme|xxxx|redacted|process\.env|<|\$\{/.test(value)) continue;
      if (isTestFile2 && /\b(?:test|dummy|fake|mock|sample)\b|[_-](?:test|dummy|fake|mock|sample)[_-]?/i.test(value)) continue;
      secretHits.push(path);
      break;
    }
  }
  const uniqueSecretHits = uniq(secretHits);
  if (uniqueSecretHits.length > 0) {
    push({
      id: "secret-pattern",
      severity: "high",
      points: 26,
      title: "A key-shaped string is committed in the repo",
      checked: fullTree ? "Matched non-documentation files in the repository against common API-key, token and private-key patterns." : "Matched sampled non-documentation files against common API-key, token and private-key patterns.",
      why: "A credential pattern was found in a file that is part of the repository. If it is live, rotate it now. Deleting the line does not remove it from git history.",
      confidence: "medium",
      limitation: "Pattern matching, not verification. A value can be a test fixture or already revoked, and a real secret in an unusual format will be missed.",
      evidence: uniqueSecretHits.slice(0, 5)
    });
  }
  const buildHits = /* @__PURE__ */ new Map();
  for (const path of allPaths) {
    const segments = path.toLowerCase().split("/");
    for (const dir of BUILD_DIRS) {
      if (!buildHits.has(dir) && segments.includes(dir)) buildHits.set(dir, path);
    }
  }
  if (buildHits.size > 0) {
    push({
      id: "committed-build",
      severity: "medium",
      points: 8,
      title: "Build output or dependencies are committed",
      checked: "Looked in the tree for node_modules/, dist/, build/, .next/, coverage/ and platform build output directories.",
      why: "Generated files and installed packages belong in .gitignore. Committed build output drifts from source and makes review unreliable.",
      confidence: "medium",
      limitation: "Directory-name match only. A source folder that happens to be called build would look identical, and the files themselves were not compared to source. Go and PHP vendor/ directories are not flagged: they are a legitimate way to pin dependencies.",
      evidence: uniq([...buildHits.values()]).slice(0, 5)
    });
  }
  const packagePaths = allPaths.filter((p) => basename(p) === "package.json");
  const lockfilePaths = allPaths.filter((p) => LOCKFILE_MANAGERS.has(basename(p)));
  if (packagePaths.length > 0 && lockfilePaths.length === 0) {
    push({
      id: "no-lockfile",
      severity: "medium",
      points: 6,
      title: "No lockfile",
      checked: "Found package.json in the tree and looked for a package-manager lockfile beside it.",
      why: "Dependencies are not pinned. Two installs a week apart can produce different applications, and a broken transitive release lands without warning.",
      confidence: "high",
      limitation: "The lockfile may be intentionally excluded from the default branch, or ignored for a library that does not deploy its own install.",
      evidence: packagePaths.slice(0, 5)
    });
  }
  const lockfileManagers = uniq(lockfilePaths.map((p) => LOCKFILE_MANAGERS.get(basename(p))));
  if (lockfileManagers.length > 1) {
    push({
      id: "mixed-lockfiles",
      severity: "low",
      points: 3,
      title: "More than one package manager lockfile",
      checked: "Collected lockfile names in the tree and grouped them by the package manager that owns them.",
      why: `Lockfiles for ${joinWords(lockfileManagers)} are present. Mixed lockfiles mean the team is not agreed on the toolchain, and a clean install is not reproducible.`,
      confidence: "high",
      limitation: "Two managers can be a deliberate migration in progress; the tree cannot say which one is current.",
      evidence: lockfilePaths.slice(0, 5)
    });
  }
  const unsafePattern = /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(|(?:^|[^.\w])eval\(|new Function\(/g;
  const unsafeEntries = sourceEntries.map(([path, text]) => [path, stripCommentsAndStrings(text)]).filter(([, stripped]) => {
    unsafePattern.lastIndex = 0;
    return unsafePattern.test(stripped);
  });
  const unsafeCount = unsafeEntries.reduce(
    (sum, [, stripped]) => sum + countMatches(stripped, unsafePattern),
    0
  );
  if (unsafeCount > 0) {
    push({
      id: "unsafe-html",
      severity: unsafeCount >= 4 ? "high" : "medium",
      points: unsafeCount >= 4 ? 14 : 9,
      title: "Unsafe HTML or dynamic code execution",
      checked: fullTree ? "Searched every source file in the repository for dangerouslySetInnerHTML, .innerHTML assignment, eval( and new Function(." : "Searched the sampled source for dangerouslySetInnerHTML, .innerHTML assignment, eval( and new Function(.",
      why: `${unsafeCount} use${unsafeCount === 1 ? "" : "s"} of raw HTML injection or eval-style execution. With any user-controlled input this becomes cross-site scripting. With none, it is still a trap for the next change.`,
      confidence: "medium",
      limitation: fullTree ? "Matches syntax, not data flow. The value may be a constant or already sanitised." : "Matches syntax, not data flow. The value may be a constant or already sanitised, and code in unsampled files is not seen.",
      evidence: unsafeEntries.map(([path]) => path).slice(0, 5)
    });
  }
  const lineCount2 = (text) => {
    const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
    return normalized.split("\n").length;
  };
  const hugeFiles = sourceEntries.filter(([, text]) => lineCount2(text) > 900).map(([path]) => path);
  if (hugeFiles.length > 0) {
    push({
      id: "huge-file",
      severity: "low",
      points: 4,
      title: "Very large source files",
      checked: fullTree ? "Counted lines in every source file and flagged any over 900." : "Counted lines in each sampled source file and flagged any over 900.",
      why: "One file with hundreds of lines is normal. One file with thousands usually means several concerns that cannot be tested or reviewed separately.",
      confidence: "high",
      limitation: "Line count is a proxy for cohesion. A generated file or a large data table can be long without being hard to own.",
      evidence: hugeFiles.slice(0, 5)
    });
  }
  findings.sort(
    (a, b) => b.points - a.points || severityRank(b.severity) - severityRank(a.severity) || comparePaths(a.id, b.id)
  );
  const total = findings.reduce((sum, finding) => sum + finding.points, 0);
  const score = Math.min(100, total);
  const grade = gradeFor(score);
  const hasHigh = findings.some((finding) => finding.severity === "high");
  const gatedGrade = hasHigh && grade.tone === "ok" ? { ...grade, tone: "medium" } : grade;
  const coverage = {
    sampledFiles: fileEntries.length,
    sampledSourceFiles: sourceEntries.length,
    treeFiles: allPaths.length,
    sourceFiles: sourceCount,
    testFiles: testFiles.length,
    truncated: !!(meta && meta.truncated)
  };
  return {
    findings,
    score,
    grade: gatedGrade,
    coverage
  };
}

// src/engine/schema.js
var DIMENSIONS = {
  SECRETS_SECURITY: "secrets_security",
  TYPE_CORRECTNESS: "type_correctness",
  ARCHITECTURE_COMPLEXITY: "architecture_complexity",
  DEPENDENCIES_LICENCES: "dependencies_licences",
  TESTING_CI: "testing_ci",
  WEB_SURFACES: "web_surfaces",
  INTERFACE_DESIGN: "interface_design",
  COPYWRITING: "copywriting",
  PRODUCT_JOURNEYS: "product_journeys"
};
var DIMENSION_LABELS = {
  [DIMENSIONS.SECRETS_SECURITY]: "Secrets and Security",
  [DIMENSIONS.TYPE_CORRECTNESS]: "Type Safety and Correctness",
  [DIMENSIONS.ARCHITECTURE_COMPLEXITY]: "Architecture and Complexity",
  [DIMENSIONS.DEPENDENCIES_LICENCES]: "Dependencies and Licences",
  [DIMENSIONS.TESTING_CI]: "Testing and CI Gates",
  [DIMENSIONS.WEB_SURFACES]: "Web Surfaces and Discoverability",
  [DIMENSIONS.INTERFACE_DESIGN]: "Interface Design and Accessibility",
  [DIMENSIONS.COPYWRITING]: "Copywriting and User Communication",
  [DIMENSIONS.PRODUCT_JOURNEYS]: "Product Simplicity and User Journeys"
};
var ASSESSMENT_AREAS = {
  engineering: {
    id: "engineering",
    label: "Engineering quality",
    dimensions: [
      DIMENSIONS.SECRETS_SECURITY,
      DIMENSIONS.TYPE_CORRECTNESS,
      DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      DIMENSIONS.DEPENDENCIES_LICENCES,
      DIMENSIONS.TESTING_CI
    ]
  },
  design: {
    id: "design",
    label: "Interface design",
    dimensions: [DIMENSIONS.INTERFACE_DESIGN, DIMENSIONS.WEB_SURFACES]
  },
  copywriting: {
    id: "copywriting",
    label: "Copywriting",
    dimensions: [DIMENSIONS.COPYWRITING]
  },
  product: {
    id: "product",
    label: "Product simplicity and journeys",
    dimensions: [DIMENSIONS.PRODUCT_JOURNEYS]
  }
};
var CLASSIFICATIONS = {
  CONFIRMED_DEFECT: "confirmed_defect",
  RECOMMENDED_SIMPLIFICATION: "recommended_simplification",
  INFERRED_RISK: "inferred_risk",
  OBSERVATION: "observation",
  OPTIONAL_IMPROVEMENT: "optional_improvement"
};
var SCANNER_STATUS = {
  OK: "ok",
  FAILED: "failed",
  PARTIAL: "partial",
  SKIPPED: "skipped",
  UNAVAILABLE: "unavailable",
  NOT_APPLICABLE: "not_applicable"
};
var TRIAGE_STATUS = {
  ACTIVE: "active",
  DOWNGRADED: "downgraded",
  SUPPRESSED: "suppressed"
};
function normalizeRepoPath(path) {
  return String(path || "").replace(/\\/g, "/").replace(/^\.?\//, "");
}
function redactSecret(text) {
  if (typeof text !== "string" || text.length === 0) return "";
  return text.replace(/-----BEGIN [A-Z ]+-----/g, "-----BEGIN [REDACTED KEY]-----").replace(/\b(sk[_-][A-Za-z0-9_-]{4})[A-Za-z0-9_-]{8,}\b/g, "$1...[REDACTED]").replace(/\b(AKIA)[0-9A-Z]{16,}\b/g, "$1...[REDACTED]").replace(/\b(gh[pousr]_[A-Za-z0-9]{4})[A-Za-z0-9]{16,}\b/g, "$1...[REDACTED]").replace(/\b(xox[baprs]-[A-Za-z0-9-]{4})[A-Za-z0-9-]{6,}\b/g, "$1...[REDACTED]").replace(/\b(whsec_[A-Za-z0-9_-]{4})[A-Za-z0-9_-]{6,}\b/g, "$1...[REDACTED]").replace(
    /((?:api[_-]?key|apikey|secret|token|password|passwd)\s*[:=]\s*['"])([^'"\n]{6,})(['"])/gi,
    (_, pre, val, quote) => {
      if (/mock|test|dummy|fake|example|placeholder|sample/i.test(val)) return `${pre}${val}${quote}`;
      return `${pre}${val.slice(0, 3)}...[REDACTED]${quote}`;
    }
  );
}
var seq = 0;
function makeEvidenceItem(raw) {
  const id = raw.id || `ev_${++seq}`;
  return {
    id,
    tool: {
      name: raw.tool && raw.tool.name || "slopcheck",
      version: raw.tool && raw.tool.version || "3.0.0"
    },
    ruleId: String(raw.ruleId || "unknown"),
    dimension: raw.dimension || DIMENSIONS.ARCHITECTURE_COMPLEXITY,
    commitSha: raw.commitSha || "default-branch",
    path: normalizeRepoPath(raw.path || ""),
    startLine: Number.isFinite(raw.startLine) && raw.startLine > 0 ? raw.startLine : null,
    endLine: Number.isFinite(raw.endLine) && raw.endLine > 0 ? raw.endLine : null,
    fileRole: raw.fileRole || "production",
    classification: raw.classification || CLASSIFICATIONS.INFERRED_RISK,
    severity: raw.severity || "medium",
    confidence: raw.confidence || "medium",
    title: String(raw.title || "Untitled observation"),
    summary: redactSecret(String(raw.summary || "")),
    evidence: {
      deletion: raw.evidence?.deletion || null,
      proof: raw.evidence?.proof || null,
      related: raw.evidence?.related || [],
      snippet: raw.evidence && raw.evidence.snippet ? redactSecret(String(raw.evidence.snippet)).slice(0, 300) : null,
      detail: raw.evidence && raw.evidence.detail ? redactSecret(String(raw.evidence.detail)) : null,
      metric: raw.evidence && raw.evidence.metric ? raw.evidence.metric : null,
      advisory: raw.evidence && raw.evidence.advisory ? raw.evidence.advisory : null,
      cycle: raw.evidence && Array.isArray(raw.evidence.cycle) ? raw.evidence.cycle : null,
      copy: raw.evidence && raw.evidence.copy ? raw.evidence.copy : null,
      design: raw.evidence && raw.evidence.design ? raw.evidence.design : null,
      journey: raw.evidence && raw.evidence.journey ? raw.evidence.journey : null,
      consequence: raw.evidence && raw.evidence.consequence ? String(raw.evidence.consequence) : null,
      recommendedAction: raw.evidence && raw.evidence.recommendedAction ? String(raw.evidence.recommendedAction) : null,
      verificationCriteria: Array.isArray(raw.evidence?.verificationCriteria) ? raw.evidence.verificationCriteria : null
    },
    triage: {
      status: raw.triage && raw.triage.status || TRIAGE_STATUS.ACTIVE,
      reason: raw.triage && raw.triage.reason || null
    }
  };
}
function formatLocation(item) {
  if (!item.path) return "repository tree";
  return item.startLine ? `${item.path}:${item.startLine}` : item.path;
}

// src/engine/classify.js
var STRICT_PRESETS = /* @__PURE__ */ new Set([
  "astro/tsconfigs/strict",
  "astro/tsconfigs/strictest",
  "@tsconfig/strictest/tsconfig.json",
  "@tsconfig/strictest",
  "@tsconfig/strict/tsconfig.json",
  "@tsconfig/strict"
]);
var NON_STRICT_PRESETS = /* @__PURE__ */ new Set([
  "astro/tsconfigs/base"
]);
var BUILD_SEGMENTS2 = /* @__PURE__ */ new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".astro",
  "coverage",
  "vendor",
  ".cloudflare",
  ".wrangler",
  ".vercel",
  ".netlify",
  ".nuxt",
  ".svelte-kit",
  ".turbo"
]);
var TEST_PATH2 = /(^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[^./]+$|(^|\/)(?:test_[^/]+\.py|[^/]*_test\.(?:py|go|rb|rs))$/i;
var FIXTURE_PATH = /(?:^|\/)(?:fixtures?|__fixtures__|testdata|corpus)\//i;
var FRAMEWORK_ENTRYPOINT_PATH = /(?:^|\/)(?:src\/pages\/api\/|app\/(?:.*\/)?route\.[^/]+$|pages\/api\/|server\/api\/|server\/routes\/|src\/middleware\.[^/]+$|middleware\.[^/]+$|src\/routes\/.*?\+server\.[^/]+$|src\/worker\.[^/]+$)/i;
var DOCS_TEMPLATE_EXT = /\.(?:html?|hbs|ejs|mjml)$/i;
function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function readTsJson(_path, text) {
  const cfg = safeJSONC(text);
  return cfg && typeof cfg === "object" ? cfg : null;
}
function dirname(path) {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}
function resolveRelativeJsonPath(baseFile, target) {
  const baseDir = dirname(baseFile);
  const joined = (baseDir ? `${baseDir}/${target}` : target).split("/");
  const stack = [];
  for (const seg of joined) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  const rel = stack.join("/");
  return rel.endsWith(".json") ? rel : `${rel}.json`;
}
function resolveTsConfig(files) {
  const rootPath = files["tsconfig.json"] ? "tsconfig.json" : null;
  if (!rootPath) {
    return {
      present: false,
      effectiveStrict: null,
      extendsChain: [],
      pathsAliases: {},
      baseUrl: null
    };
  }
  const visited = /* @__PURE__ */ new Set();
  const extendsChain = [];
  let effectiveStrict = null;
  let pathsAliases = {};
  let baseUrl = null;
  let hasExternalUnknownPreset = false;
  function walk(configPath) {
    if (visited.has(configPath)) return;
    visited.add(configPath);
    const cfg = readTsJson(configPath, files[configPath]);
    if (!cfg) return;
    const exts = Array.isArray(cfg.extends) ? cfg.extends : cfg.extends ? [cfg.extends] : [];
    for (const ext of exts) {
      if (typeof ext !== "string") continue;
      extendsChain.push(ext);
      if (ext.startsWith(".")) {
        const target = resolveRelativeJsonPath(configPath, ext);
        if (typeof files[target] === "string") walk(target);
        else hasExternalUnknownPreset = true;
      } else if (STRICT_PRESETS.has(ext)) {
        effectiveStrict = true;
      } else if (NON_STRICT_PRESETS.has(ext)) {
        if (effectiveStrict === null) effectiveStrict = false;
      } else {
        hasExternalUnknownPreset = true;
      }
    }
    const opts = cfg.compilerOptions;
    if (opts && typeof opts === "object") {
      if (typeof opts.strict === "boolean") effectiveStrict = opts.strict;
      if (typeof opts.baseUrl === "string") baseUrl = opts.baseUrl;
      if (opts.paths && typeof opts.paths === "object") {
        pathsAliases = { ...pathsAliases, ...opts.paths };
      }
    }
  }
  walk(rootPath);
  if (effectiveStrict === null) {
    effectiveStrict = hasExternalUnknownPreset ? "inherited_unknown" : false;
  }
  return {
    present: true,
    effectiveStrict,
    extendsChain,
    pathsAliases,
    baseUrl
  };
}
function classifyFileRole(rawPath, text = "") {
  const path = normalizeRepoPath(rawPath);
  const segs = path.toLowerCase().split("/");
  if (segs.some((s) => BUILD_SEGMENTS2.has(s))) return "generated-build";
  if (FIXTURE_PATH.test(path)) return "fixture";
  if (TEST_PATH2.test(path)) return "test";
  const isUnderScripts = /(?:^|\/)scripts\//i.test(path);
  const looksLikeScriptHarness = /(?:browser|smoke|perimeter|verify|eval|seed|preview|benchmark|e2e|http)\.[^.]+$/i.test(path) || /\/\/\s*synthetic preview only|import\s+assert\b|from\s+["']node:assert/i.test(text);
  if (isUnderScripts && (looksLikeScriptHarness || /(?:^|\/)scripts\/.*?\.(?:m?js|ts)$/.test(path))) {
    if (looksLikeScriptHarness || /playwright|chromium|page\.goto|fetch\s*=|mock-/i.test(text)) {
      return "verification-script";
    }
  }
  if (/(?:^|\/)docs\//i.test(path) && DOCS_TEMPLATE_EXT.test(path) || DOCS_TEMPLATE_EXT.test(path) && /<table[^>]+role=["']presentation["']|unsubscribe/i.test(text) && !/^public\//i.test(path)) {
    return "docs-template";
  }
  if (FRAMEWORK_ENTRYPOINT_PATH.test(path)) return "framework-entrypoint";
  if (/(?:^|\/)(?:src\/data|data|locales|i18n)\//i.test(path)) {
    return "data-static";
  }
  return "production";
}
function detectLanguages(paths, fileRoles) {
  const langs = /* @__PURE__ */ new Set();
  for (const p of paths) {
    const role = fileRoles[p];
    if (role === "generated-build" || role === "fixture") continue;
    if (/\.(?:ts|tsx|mts|cts)$/i.test(p)) langs.add("TypeScript");
    else if (/\.(?:js|jsx|mjs|cjs)$/i.test(p)) langs.add("JavaScript");
    else if (/\.astro$/i.test(p)) langs.add("Astro");
    else if (/\.py$/i.test(p)) langs.add("Python");
    else if (/\.go$/i.test(p)) langs.add("Go");
    else if (/\.rs$/i.test(p)) langs.add("Rust");
    else if (/\.rb$/i.test(p)) langs.add("Ruby");
    else if (/\.php$/i.test(p)) langs.add("PHP");
    else if (/\.(?:css|scss)$/i.test(p)) langs.add("CSS");
  }
  return [...langs].sort();
}
function detectFrameworks(pkg, paths, files) {
  const deps = {
    ...pkg && pkg.dependencies,
    ...pkg && pkg.devDependencies
  };
  const frameworks = /* @__PURE__ */ new Set();
  if (deps.astro || paths.some((p) => /\.astro$/i.test(p))) frameworks.add("Astro");
  if (deps.next) frameworks.add("Next.js");
  if (deps["@sveltejs/kit"]) frameworks.add("SvelteKit");
  if (deps.svelte) frameworks.add("Svelte");
  if (deps.react && !deps.next && !deps.astro) frameworks.add("React");
  if (deps.vue || deps.nuxt) frameworks.add(deps.nuxt ? "Nuxt" : "Vue");
  if (deps.express) frameworks.add("Express");
  if (deps.fastify) frameworks.add("Fastify");
  if (deps.hono) frameworks.add("Hono");
  if (deps.wrangler || paths.some((p) => /^wrangler\.(?:jsonc?|toml)$/i.test(p))) {
    frameworks.add("Cloudflare Workers");
  }
  const pyText = [files["requirements.txt"], files["pyproject.toml"]].filter(Boolean).join("\n").toLowerCase();
  if (/\bfastapi\b/.test(pyText)) frameworks.add("FastAPI");
  if (/\bdjango\b/.test(pyText)) frameworks.add("Django");
  if (/\bflask\b/.test(pyText)) frameworks.add("Flask");
  return [...frameworks].sort();
}
function detectApplicationType({ pkg, paths, files, frameworks }) {
  const readme = String(files["README.md"] || files["readme.md"] || "");
  const pkgDesc = pkg && typeof pkg.description === "string" ? pkg.description : "";
  const signalText = `${readme}
${pkgDesc}`.slice(0, 8e3).toLowerCase();
  const deps = { ...pkg && pkg.dependencies, ...pkg && pkg.devDependencies };
  const hasGovernanceSignals = /\b(?:political party|ballot|quorum|referendum|membership verification|deliberation|constitution|amendment|rfc)\b/.test(signalText) || paths.some((p) => /(?:^|\/)(?:ballots?|proposals?|amendments?|branches)\b/i.test(p));
  const hasCommerceSignals = Boolean(deps.stripe || deps["@stripe/stripe-js"]) || /\b(?:pricing|checkout|subscription|payment link|a\$\d+|\$\d+\/mo)\b/.test(signalText) || paths.some((p) => /(?:^|\/)pricing\.md$/i.test(p));
  if (hasGovernanceSignals && !hasCommerceSignals) return "civic-governance-app";
  if (hasCommerceSignals) return "commercial-saas-web";
  const hasWebMarkup = frameworks.some((f) => ["Astro", "Next.js", "SvelteKit", "Svelte", "React", "Vue", "Nuxt"].includes(f)) || paths.some((p) => /(?:^|\/)(?:public|app|pages|src\/pages)\/.*\.html?$/i.test(p));
  if (hasWebMarkup) return "web-app";
  if (frameworks.some((f) => ["FastAPI", "Django", "Flask", "Express", "Fastify", "Hono", "Cloudflare Workers"].includes(f))) {
    return "api-service";
  }
  if (files["pyproject.toml"] && /\b(?:package|library|toolkit|framework) for (?:creating|building|writing|making|developing)\b/.test(signalText)) {
    return "developer-library-cli";
  }
  const looksCli = /\b(?:terminal application|command[- ]line|cli\b|sqlite3?|argparse|click|typer)\b/.test(signalText) || paths.some((p) => /(?:^|\/)(?:main\.py|cli\.py|run\.(?:sh|bat)|__main__\.py)$/i.test(p));
  if (looksCli) return "cli-application";
  if (pkg && (pkg.exports || pkg.bin || pkg.main && !pkg.private)) {
    return "developer-library-cli";
  }
  return "web-app";
}
function detectInterfacePurpose({ applicationType, paths, files, frameworks }) {
  const prodPaths = paths.filter((p) => !/node_modules|dist|build|\.next|fixtures?|__tests__/i.test(p));
  const pathHay = prodPaths.join("\n").toLowerCase();
  const textSample = prodPaths.filter((p) => /\.(?:html?|tsx?|jsx?|astro|vue|svelte|md)$/i.test(p)).slice(0, 12).map((p) => String(files[p] || "").slice(0, 600)).join("\n").toLowerCase();
  if (applicationType === "cli-application" || applicationType === "developer-library-cli") {
    return "cli-or-library";
  }
  if (applicationType === "api-service" && !prodPaths.some((p) => /\.(?:html?|jsx|tsx|astro|vue|svelte)$/i.test(p))) {
    return "api-only";
  }
  if (/checkout|cart|billing|payment|pricing|subscribe/i.test(pathHay)) {
    return "checkout-commerce";
  }
  if (applicationType === "civic-governance-app" || /\b(?:dashboard|admin|console|portal|workspace|analytics|settings|proposals)\b/i.test(pathHay) || /\b(?:sidebar|table|filter|role="grid"|aria-label="dashboard")\b/i.test(textSample)) {
    return "dashboard-admin";
  }
  if (frameworks.includes("Astro") || /\b(?:blog|articles?|docs|guides|teardowns|editorial|posts)\b/i.test(pathHay)) {
    return "editorial-content";
  }
  if (applicationType === "commercial-saas-web") {
    return "marketing-landing";
  }
  return "web-app-workspace";
}
function detectPackageManagers(paths, files, fileRoles = {}) {
  const pkgPaths = paths.filter((p) => {
    const role = fileRoles[p];
    return role !== "fixture" && role !== "test" && role !== "generated-build";
  });
  const found = [];
  if (pkgPaths.some((p) => p === "package-lock.json" || p === "npm-shrinkwrap.json")) found.push("npm");
  if (pkgPaths.some((p) => p === "pnpm-lock.yaml")) found.push("pnpm");
  if (pkgPaths.some((p) => p === "yarn.lock")) found.push("yarn");
  if (pkgPaths.some((p) => p === "bun.lock" || p === "bun.lockb")) found.push("bun");
  if (pkgPaths.some(
    (p) => /(?:^|\/)(?:requirements(?:[-_.][^/]*)?\.txt|pyproject\.toml|poetry\.lock|uv\.lock)$/i.test(p)
  )) {
    found.push("python");
  }
  if (pkgPaths.some((p) => p === "go.mod")) found.push("go");
  if (pkgPaths.some((p) => p === "Cargo.toml")) found.push("cargo");
  const pkg = typeof files["package.json"] === "string" ? safeJson(files["package.json"]) : null;
  if (found.length === 0 && pkg) found.push("npm-declared-no-lockfile");
  return found;
}
function classifyRepository(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths.map(normalizeRepoPath) : [];
  const files = tree && tree.files || {};
  const pkgText = typeof files["package.json"] === "string" ? files["package.json"] : null;
  const pkg = pkgText ? safeJson(pkgText) : null;
  const fileRoles = {};
  const roleCounts = {
    production: 0,
    test: 0,
    fixture: 0,
    "verification-script": 0,
    "docs-template": 0,
    "framework-entrypoint": 0,
    "data-static": 0,
    "generated-build": 0
  };
  for (const path of paths) {
    const role = classifyFileRole(path, files[path] || "");
    fileRoles[path] = role;
    roleCounts[role] = (roleCounts[role] || 0) + 1;
  }
  const languages = detectLanguages(paths, fileRoles);
  const frameworks = detectFrameworks(pkg, paths, files);
  const packageManagers = detectPackageManagers(paths, files, fileRoles);
  const tsconfig = resolveTsConfig(files);
  const applicationType = detectApplicationType({ pkg, paths, files, frameworks });
  const readme = String(files["README.md"] || files["readme.md"] || "");
  const documentedFeatures = (readme.match(/^## What (?:it|this) does[ \t]*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/im)?.[1] || "").split("\n").map((line) => line.match(/^[-*]\s+\*\*([^*]+)\*\*/)?.[1]?.replace(/\s+\(.*$/, "").trim()).filter((label) => label && /^[\p{L}\d][\p{L}\d &/ -]{1,48}$/u.test(label)).slice(0, 5);
  const hasJsTs = languages.includes("TypeScript") || languages.includes("JavaScript") || languages.includes("Astro");
  const hasTs = languages.includes("TypeScript") || tsconfig.present;
  const hasPython = languages.includes("Python");
  const hasLockfiles = paths.some(
    (p) => /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements(?:[-_.][^/]*)?\.txt|poetry\.lock|uv\.lock|go\.sum|Cargo\.lock)$/i.test(p)
  );
  const hasIaCOrDocker = paths.some(
    (p) => /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|docker-compose(?:\.[^/]+)?\.ya?ml|Chart\.ya?ml)$/i.test(p) || /\.tf$/i.test(p)
  );
  const hasWebUi = frameworks.some((f) => ["Astro", "Next.js", "SvelteKit", "Svelte", "React", "Vue", "Nuxt"].includes(f)) || paths.some((p) => fileRoles[p] === "production" && /\.(?:html?|css|scss|sass|less|tsx|jsx|astro|vue|svelte)$/i.test(p));
  const hasCopySurface = hasWebUi || paths.some((p) => (fileRoles[p] === "production" || fileRoles[p] === "data-static") && /(?:locales|i18n|messages).*\.json$/i.test(p)) || applicationType === "cli-application";
  const hasJourneySurface = hasWebUi || paths.some((p) => fileRoles[p] === "production" && /(?:src\/pages\/|app\/.*page\.|pages\/|src\/routes\/.*?\+page\.|public\/.*\.html?$)/i.test(p)) || applicationType === "cli-application";
  const interfacePurpose = detectInterfacePurpose({ applicationType, paths, files, frameworks });
  const workspaces = Boolean(
    pkg && pkg.workspaces || paths.includes("pnpm-workspace.yaml") || paths.includes("pnpm-workspace.yml")
  );
  return {
    languages,
    frameworks,
    packageManagers,
    workspaces,
    applicationType,
    interfacePurpose,
    documentedFeatures,
    tsconfig,
    fileRoles,
    roleCounts,
    applicableChecks: {
      secrets: { applicable: true, reason: "Applies to every repository" },
      osv: {
        applicable: hasLockfiles,
        reason: hasLockfiles ? "Supported dependency manifests or lockfiles present" : "No lockfile present"
      },
      typeSafety: {
        applicable: hasTs,
        reason: hasTs ? "TypeScript sources or tsconfig.json present" : "No TypeScript present"
      },
      oxlint: {
        applicable: hasJsTs,
        reason: hasJsTs ? "JavaScript/TypeScript files present" : "No JS/TS files in repository"
      },
      depcruise: {
        applicable: hasJsTs,
        reason: hasJsTs ? "JS/TS import graph applicable" : "No JS/TS modules present"
      },
      lizard: {
        applicable: languages.length > 0,
        reason: languages.length > 0 ? "Multi-language source files present" : "No supported source files"
      },
      trivyConfig: {
        applicable: hasIaCOrDocker,
        reason: hasIaCOrDocker ? "Docker, IaC, or CI workflow configs present" : "No Docker/IaC/workflow configs present"
      },
      ruff: {
        applicable: hasPython,
        reason: hasPython ? "Python source files present" : "No Python files in repository"
      },
      commercialSeoDiscovery: {
        applicable: applicationType === "commercial-saas-web" || applicationType === "static-content-site",
        reason: applicationType === "commercial-saas-web" || applicationType === "static-content-site" ? "Commercial or public discovery site" : `Not applicable to application type "${applicationType}"`
      },
      uiDesignAndCopy: {
        applicable: hasWebUi,
        reason: hasWebUi ? "User-facing web UI files present" : "No user-facing web UI detected"
      },
      impeccable: {
        applicable: hasWebUi,
        reason: hasWebUi ? "User-facing web UI files present" : "No user-facing web UI detected"
      },
      copywriting: {
        applicable: hasCopySurface,
        reason: hasCopySurface ? "User-facing copy or interface text present" : "No user-facing copy surface detected"
      },
      productJourneys: {
        applicable: hasJourneySurface,
        reason: hasJourneySurface ? "Discoverable routes, pages, or interactive entrypoints present" : "No user-facing journey surface detected"
      }
    }
  };
}

// src/engine/scanners/secret-adjudicator.js
var HIGH_CONF_RULE_RE = /(?:stripe|aws|github|gitlab|private[-_ ]key|slack|anthropic|openai|twilio|sendgrid|google[-_ ]api)/i;
var HIGH_CONF_LITERAL_RE = /(?:sk_(?:live|test)_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]+-----)/;
var BENIGN_CALL_RE = /\b(?:localStorage|sessionStorage|cookies?|cookieStore|indexedDB|searchParams|URLSearchParams)\.(?:getItem|setItem|removeItem|get|set|has|delete)|(?:^|\.)(?:getItem|setItem|removeItem|getAttribute|setAttribute|removeAttribute|track[A-Z]\w*|dispatchEvent|querySelector)\b/;
var CREDENTIAL_SINK_RE = /\b(?:authorization|bearer|x-api-key|x-auth-token|hmac|createHmac|createCipher|createSign|subtle\.sign|jwt\.|jsonwebtoken|authClient|apiKey|secretKey|privateKey|webhookSecret|signingSecret|password|tokenHeader)\b/i;
var STORAGE_CONST_NAME_RE = /(?:STORAGE|CACHE|COOKIE|DISMISSED|SEEN|ATTEMPTED|ONBOARDING|PREF|BANNER|TOOLTIP|TOUR|WALKTHROUGH|FLAG)_KEY$/i;
var JS_TS_RE = /\.(?:[cm]?[jt]sx?|astro)$/i;
var STORAGE_OBJECT_RE = /\b(localStorage|sessionStorage|cookies?|getAttribute|setAttribute|URLSearchParams)\b/;
function findDeclarationOnLine(sf, targetLine, ts) {
  let match = null;
  const visit = (node) => {
    if (match) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      if (targetLine >= start && targetLine <= end && ts.isStringLiteralLike(node.initializer)) {
        match = { identName: node.name.text, literalValue: node.initializer.text };
        return;
      }
    } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      if (targetLine >= start && targetLine <= end && ts.isStringLiteralLike(node.initializer)) {
        match = { identName: node.name.text, literalValue: node.initializer.text };
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return match;
}
function classifyIdentifierUsages(sf, identName, ts) {
  let usages = 0;
  let benignUsages = 0;
  let credentialSinks = 0;
  const evidenceNotes = /* @__PURE__ */ new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === identName) {
      const parent = node.parent;
      if (parent && (ts.isVariableDeclaration(parent) && parent.name === node || ts.isPropertyAssignment(parent) && parent.name === node)) {
        return;
      }
      usages++;
      let ctxNode = parent;
      for (let i = 0; i < 3 && ctxNode && ctxNode.parent && !ts.isBlock(ctxNode.parent) && !ts.isSourceFile(ctxNode.parent); i++) {
        ctxNode = ctxNode.parent;
      }
      const ctxText = ctxNode ? ctxNode.getText(sf).slice(0, 220) : "";
      if (CREDENTIAL_SINK_RE.test(ctxText)) {
        credentialSinks++;
        evidenceNotes.add(`credential_sink:${ctxText.slice(0, 60)}`);
      } else if (BENIGN_CALL_RE.test(ctxText) || parent && (ts.isJsxExpression(parent) || ts.isJsxAttribute(parent) || ts.isPropertyAccessExpression(parent))) {
        benignUsages++;
        const m = ctxText.match(STORAGE_OBJECT_RE);
        evidenceNotes.add(m ? m[1] : "ui_property");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { usages, benignUsages, credentialSinks, evidenceNotes: [...evidenceNotes] };
}
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function findDeclarationOnLineFallback(fileText, targetLine) {
  const line = String(fileText).split(/\r?\n/)[targetLine - 1] || "";
  const variable = line.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(['"`])([^'"`\n]+)\2/);
  if (variable && variable[3]) {
    return { identName: variable[1], literalValue: variable[3] };
  }
  const property = line.match(/^\s*([A-Za-z_$][\w$]*)\s*:\s*(['"`])([^'"`\n]+)\2/);
  if (property && property[3]) {
    return { identName: property[1], literalValue: property[3] };
  }
  return null;
}
function classifyIdentifierUsagesFallback(fileText, identName, startLine) {
  const lines = String(fileText).split(/\r?\n/);
  const identRe = new RegExp(`\\b${escapeRegExp(identName)}\\b`);
  let usages = 0;
  let benignUsages = 0;
  let credentialSinks = 0;
  const evidenceNotes = /* @__PURE__ */ new Set();
  for (let i = 0; i < lines.length; i++) {
    if (i + 1 === startLine || !identRe.test(lines[i])) continue;
    const ctxText = lines[i].trim().slice(0, 220);
    usages++;
    if (CREDENTIAL_SINK_RE.test(ctxText)) {
      credentialSinks++;
      evidenceNotes.add(`credential_sink:${ctxText.slice(0, 60)}`);
    } else if (BENIGN_CALL_RE.test(ctxText)) {
      benignUsages++;
      const m = ctxText.match(STORAGE_OBJECT_RE);
      evidenceNotes.add(m ? m[1] : "ui_property");
    }
  }
  return { usages, benignUsages, credentialSinks, evidenceNotes: [...evidenceNotes] };
}
function decide({ startLine, decl, stats }) {
  if (stats.credentialSinks > 0) {
    return { downgrade: false };
  }
  const looksReadableIdentifier = /^[a-z0-9][a-z0-9_.:/-]{4,}$/.test(decl.literalValue) && /[_.:/-]/.test(decl.literalValue);
  if (stats.benignUsages > 0 && stats.benignUsages === stats.usages) {
    return {
      downgrade: true,
      identifier: decl.identName,
      sinks: stats.evidenceNotes,
      reason: `Usage analysis confirms \`${decl.identName}\` on line ${startLine} only feeds client storage or UI state (${stats.evidenceNotes.join(", ")}), not a credential sink.`
    };
  }
  if (STORAGE_CONST_NAME_RE.test(decl.identName) && looksReadableIdentifier && stats.credentialSinks === 0) {
    return {
      downgrade: true,
      identifier: decl.identName,
      sinks: stats.evidenceNotes,
      reason: `Constant \`${decl.identName}\` on line ${startLine} holds a lowercase storage/UI identifier with zero credential or auth header sinks.`
    };
  }
  return { downgrade: false };
}
function adjudicateSecretFinding({ item, fileText, ts = null }) {
  const ruleId = String(item && item.ruleId || "");
  const snippet = String(item && item.evidence && item.evidence.snippet || "");
  if (HIGH_CONF_RULE_RE.test(ruleId) || HIGH_CONF_LITERAL_RE.test(snippet)) {
    return { downgrade: false };
  }
  if (typeof fileText !== "string" || !fileText || !JS_TS_RE.test(String(item.path || ""))) {
    return { downgrade: false };
  }
  const startLine = Number(item && item.startLine);
  if (!Number.isFinite(startLine) || startLine <= 0) {
    return { downgrade: false };
  }
  if (ts && typeof ts.createSourceFile === "function") {
    const kind = item.path.endsWith(".tsx") || item.path.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    let sf;
    try {
      sf = ts.createSourceFile(item.path, fileText, ts.ScriptTarget.Latest, true, kind);
    } catch {
      return { downgrade: false };
    }
    const decl2 = findDeclarationOnLine(sf, startLine, ts);
    if (!decl2) return { downgrade: false };
    return decide({ startLine, decl: decl2, stats: classifyIdentifierUsages(sf, decl2.identName, ts) });
  }
  const decl = findDeclarationOnLineFallback(fileText, startLine);
  if (!decl) return { downgrade: false };
  return decide({
    startLine,
    decl,
    stats: classifyIdentifierUsagesFallback(fileText, decl.identName, startLine)
  });
}

// src/engine/triage.js
var SYNTHETIC_MARKER_RE = /\b(?:mock|dummy|fake|synthetic|placeholder|example\.test|example\.com|127\.0\.0\.1|localhost|test[_-]secret)\b/i;
function isTestLikeRole(role) {
  return role === "test" || role === "verification-script" || role === "fixture" || role === "generated-build";
}
function cycleSignature(cycle) {
  if (!Array.isArray(cycle) || cycle.length === 0) return "";
  const unique = [...new Set(cycle)];
  return unique.sort().join("|");
}
function getLineContext(fileText, lineNum, radius = 3) {
  if (typeof fileText !== "string" || !lineNum) return "";
  const lines = fileText.split(/\r?\n/);
  const start = Math.max(0, lineNum - 1 - radius);
  const end = Math.min(lines.length, lineNum + radius);
  return lines.slice(start, end).join("\n");
}
function isFixedShellInvocation(item, fileText) {
  const rule = String(item.ruleId || "");
  if (!/^(?:S603|S607)$|subprocess-call|start-process-with-no-shell|child-process/i.test(rule)) {
    return false;
  }
  const snippet = getLineContext(fileText, item.startLine, 3);
  if (!snippet) return false;
  if (/\bshell\s*=\s*True\b|\bos\.system\s*\(|\bexecSync\s*\(/i.test(snippet)) return false;
  const hasStaticArray = /\[\s*(['"][^'"${}]+['"]\s*(?:,\s*['"][^'"${}]+['"]\s*)*)\]/.test(snippet);
  const hasStaticCmd = /(?:subprocess\.(?:run|check_output|check_call|Popen)|execFile(?:Sync)?)\s*\(\s*(?:\[\s*['"][^'"${}]+['"]|['"][^'"${}]+['"])/.test(snippet);
  const hasDynamicVar = /\$\{[^}]+\}|f['"][^'"]*\{|\.format\s*\(|%\s*[a-zA-Z_(]/.test(snippet);
  return (hasStaticArray || hasStaticCmd) && !hasDynamicVar;
}
function isParameterisedSqlQuery(item, fileText) {
  const rule = String(item.ruleId || "");
  const title = String(item.title || "");
  if (!/S608|sql[-_]?injection|sqli|raw-sql/i.test(`${rule} ${title}`)) return false;
  const snippet = getLineContext(fileText, item.startLine, 4);
  if (!snippet) return false;
  const hasPlaceholders = /(?:=\s*\?|\bVALUES\s*\([^)]*\?|%s|\$\d+|:[a-zA-Z_]\w*)/i.test(snippet);
  const hasBoundArgs = /\bexecute\s*\([^,]+,\s*(?:\(|\[|\{)/.test(snippet) || /\bquery\s*\([^,]+,\s*\[/.test(snippet);
  const hasFormatOrConcat = /\+\s*[a-zA-Z_]|f['"][^'"]*\{|\.format\s*\(|\$\{/.test(snippet);
  return hasPlaceholders && hasBoundArgs && !hasFormatOrConcat;
}
function dimensionForToolFallback(toolName) {
  if (toolName === "ruff") return DIMENSIONS.TYPE_CORRECTNESS;
  if (toolName === "gitleaks" || toolName === "opengrep" || toolName === "trivy-config") {
    return DIMENSIONS.SECRETS_SECURITY;
  }
  if (toolName === "osv-scanner") return DIMENSIONS.DEPENDENCIES_LICENCES;
  if (toolName === "typescript-ast") return DIMENSIONS.TYPE_CORRECTNESS;
  if (toolName === "python-deletion-review" || toolName === "snapshot" || toolName === "engineering-audit") {
    return DIMENSIONS.ARCHITECTURE_COMPLEXITY;
  }
  if (toolName === "oxlint" || toolName === "dependency-cruiser" || toolName === "lizard") {
    return DIMENSIONS.ARCHITECTURE_COMPLEXITY;
  }
  if (toolName === "impeccable" || toolName === "ui-design") return DIMENSIONS.INTERFACE_DESIGN;
  if (toolName === "vale-copywriting") return DIMENSIONS.COPYWRITING;
  if (toolName === "product-journeys") return DIMENSIONS.PRODUCT_JOURNEYS;
  return DIMENSIONS.TESTING_CI;
}
function triageAssessment({
  profile,
  scannerRuns = [],
  rawEvidence = [],
  files = {},
  quality = null,
  inventory = null,
  architecture = null,
  surfaces = null,
  testsSummary = null,
  commitSha = "default-branch",
  ts = null
}) {
  const items = [];
  const seenKeys = /* @__PURE__ */ new Set();
  for (const orig of rawEvidence) {
    const item = {
      ...orig,
      evidence: orig.evidence ? { ...orig.evidence } : {},
      triage: orig.triage ? { ...orig.triage } : {}
    };
    const role = profile.fileRoles[item.path] || item.fileRole || "production";
    item.fileRole = role;
    if (item.dimension === DIMENSIONS.SECRETS_SECURITY && item.tool.name === "gitleaks") {
      const hay = `${item.path}
${item.evidence.snippet || ""}
${item.evidence.detail || ""}`;
      const highConfRule = /stripe|aws|github|private-key|slack|anthropic|openai/i.test(item.ruleId);
      const isExampleOrDocs = role === "docs-template" || /(?:^|\/)(?:\.env\.(?:example|sample|template)|docs\/.*\.md|readme\.md)$/i.test(item.path);
      if (isTestLikeRole(role) || SYNTHETIC_MARKER_RE.test(hay) || !highConfRule && isExampleOrDocs) {
        item.classification = CLASSIFICATIONS.OBSERVATION;
        item.severity = "low";
        item.triage = {
          status: TRIAGE_STATUS.DOWNGRADED,
          reason: "Matched inside test, fixture, verification harness, or example/documentation file. Verify non-live; do not rewrite git history."
        };
      } else {
        const usageAdj = adjudicateSecretFinding({ item, fileText: files[item.path], ts });
        if (usageAdj.downgrade) {
          item.classification = CLASSIFICATIONS.OBSERVATION;
          item.severity = "low";
          item.triage = {
            status: TRIAGE_STATUS.DOWNGRADED,
            reason: usageAdj.reason
          };
        } else {
          item.classification = highConfRule ? CLASSIFICATIONS.CONFIRMED_DEFECT : CLASSIFICATIONS.INFERRED_RISK;
          item.severity = highConfRule ? "high" : "medium";
          item.triage = {
            status: TRIAGE_STATUS.ACTIVE,
            reason: highConfRule ? "Provider-shaped key literal in non-test file." : "Generic credential pattern in non-test file; verify whether live before rotating."
          };
        }
      }
    }
    if (item.dimension === DIMENSIONS.SECRETS_SECURITY && item.tool.name !== "gitleaks" && isTestLikeRole(role)) {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.severity = "low";
      item.triage = {
        status: TRIAGE_STATUS.DOWNGRADED,
        reason: "Observed in verification/test script rather than shipped application runtime."
      };
    }
    if (item.dimension === DIMENSIONS.SECRETS_SECURITY && item.triage?.status !== TRIAGE_STATUS.DOWNGRADED && isFixedShellInvocation(item, files[item.path])) {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.severity = "low";
      item.triage = {
        status: TRIAGE_STATUS.DOWNGRADED,
        reason: "Fixed static command invocation without shell interpolation or user-controlled arguments."
      };
    }
    if (item.dimension === DIMENSIONS.SECRETS_SECURITY && item.triage?.status !== TRIAGE_STATUS.DOWNGRADED && isParameterisedSqlQuery(item, files[item.path])) {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.severity = "low";
      item.triage = {
        status: TRIAGE_STATUS.DOWNGRADED,
        reason: "Query uses bound parameter placeholders without string concatenation or interpolation."
      };
    }
    if (item.dimension === DIMENSIONS.TYPE_CORRECTNESS && (item.ruleId === "ts-as-any" || item.ruleId === "ts-suppression-directive" || item.ruleId === "ts-double-cast" || String(item.ruleId).includes("no-explicit-any"))) {
      if (isTestLikeRole(role)) {
        item.classification = CLASSIFICATIONS.OBSERVATION;
        item.severity = "low";
        item.triage = {
          status: TRIAGE_STATUS.DOWNGRADED,
          reason: "Type escape sits in test or verification code rather than production modules."
        };
      } else {
        item.triage = {
          status: TRIAGE_STATUS.ACTIVE,
          reason: "A production type escape is present. Its impact depends on the value and the caller contract."
        };
      }
    }
    if (item.tool.name === "trivy-config" && /^(?:AVD-)?DS-0002$/i.test(item.ruleId)) {
      item.classification = CLASSIFICATIONS.INFERRED_RISK;
      item.severity = "medium";
      item.triage.reason = "The image default user can differ from the service identity after entrypoint initialisation.";
    }
    if (item.tool.name === "lizard") {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.triage.reason = "Complexity measurement. No behavior has been shown to be unnecessary.";
    }
    if (item.dimension === DIMENSIONS.ARCHITECTURE_COMPLEXITY && role === "data-static") {
      item.classification = CLASSIFICATIONS.OBSERVATION;
      item.triage = {
        status: TRIAGE_STATUS.SUPPRESSED,
        reason: "Static data module without algorithmic control flow."
      };
    }
    if (item.ruleId === "runtime-circular-dependency" || item.ruleId === "no-circular") {
      const sig = cycleSignature(item.evidence.cycle);
      const dedupeKey = `cycle:${sig}`;
      if (sig && seenKeys.has(dedupeKey)) continue;
      if (sig) seenKeys.add(dedupeKey);
    }
    if (item.tool.name === "osv-scanner" && item.evidence.advisory) {
      const adv = item.evidence.advisory;
      const dedupeKey = `osv:${item.path}:${adv.packageName}:${adv.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
    }
    const astLineKey = item.dimension === DIMENSIONS.TYPE_CORRECTNESS && item.startLine ? `type:${item.path}:${item.startLine}:${String(item.ruleId).includes("any") ? "any" : item.ruleId}` : null;
    if (astLineKey) {
      if (seenKeys.has(astLineKey)) continue;
      seenKeys.add(astLineKey);
    }
    if (item.dimension === DIMENSIONS.COPYWRITING && item.startLine) {
      const copyKey = `copy:${item.path}:${item.startLine}:${item.ruleId}`;
      if (seenKeys.has(copyKey)) continue;
      seenKeys.add(copyKey);
    }
    items.push(item);
  }
  if (testsSummary) {
    if (testsSummary.sourceFiles > 0 && testsSummary.testFiles === 0 && !testsSummary.truncated) {
      items.push(
        makeEvidenceItem({
          tool: { name: "slopcheck-classifier", version: "3.0.0" },
          ruleId: "no-tests",
          dimension: DIMENSIONS.TESTING_CI,
          commitSha,
          path: files["package.json"] ? "package.json" : inventory && inventory.manifestPath || "(repository)",
          fileRole: "production",
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: profile.applicationType === "cli-application" ? "low" : "medium",
          confidence: "medium",
          title: "No automated test files detected in the repository",
          summary: `0 test files across ${testsSummary.sourceFiles} source files.`
        })
      );
    }
  }
  if (quality && quality.ciGates) {
    const ci = quality.ciGates;
    if (!testsSummary?.truncated && (ci.hasWorkflows || testsSummary?.testFiles > 0)) {
      const missing = [];
      if (!ci.runsTests) missing.push("automated tests");
      if (ci.hasTypeScript && profile.applicableChecks.typeSafety.applicable && !ci.runsTypecheck) missing.push("TypeScript typecheck");
      if (!ci.usesLockedInstall && ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"].some((path) => Object.hasOwn(files, path))) {
        missing.push("locked dependency install");
      }
      if (missing.length > 0) {
        items.push(
          makeEvidenceItem({
            tool: { name: "ci-audit", version: "3.0.0" },
            ruleId: "missing-ci-gates",
            dimension: DIMENSIONS.TESTING_CI,
            commitSha,
            path: ci.workflowFiles[0] || ".github/workflows/",
            fileRole: "production",
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: `Verify CI coverage for ${missing.join(" and ")}`,
            summary: ci.hasWorkflows ? `Existing workflow (${ci.workflowFiles.join(", ")}) has no recognised command for ${missing.join(" and ")}.` : "No GitHub Actions workflow found under .github/workflows/."
          })
        );
      }
    }
    if (quality.testSurface && quality.testSurface.untestedCritical && quality.testSurface.untestedCritical.length > 0) {
      for (const critPath of quality.testSurface.untestedCritical.slice(0, 5)) {
        const role = profile.fileRoles[critPath] || "production";
        items.push(
          makeEvidenceItem({
            tool: { name: "test-seam-audit", version: "3.0.0" },
            ruleId: "untested-critical-path",
            dimension: DIMENSIONS.TESTING_CI,
            commitSha,
            path: critPath,
            fileRole: role,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: `Critical-path module lacks direct matching unit/integration test: ${critPath}`,
            summary: "Direct filename/import matching found no test referencing this critical endpoint or middleware directly; indirect E2E tests may still exist."
          })
        );
      }
    }
  }
  if (inventory && Array.isArray(inventory.flags)) {
    for (const flag of inventory.flags) {
      if (flag.name === "(package.json)") {
        items.push(
          makeEvidenceItem({
            tool: { name: "inventory", version: "3.0.0" },
            ruleId: "missing-root-licence",
            dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
            commitSha,
            path: inventory.manifestPath || "package.json",
            fileRole: "production",
            classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
            severity: "low",
            confidence: "high",
            title: "Project licence field is not declared in package.json",
            summary: "Adding an explicit SPDX licence (or 'private': true + internal notice) clarifies ownership and IP rights at handover."
          })
        );
        continue;
      }
      items.push(
        makeEvidenceItem({
          tool: { name: "inventory", version: "3.0.0" },
          ruleId: flag.severity === "high" ? "strong-copyleft-prod" : "wildcard-dependency-range",
          dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
          commitSha,
          path: inventory.manifestPath || "package.json",
          fileRole: "production",
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: flag.severity,
          confidence: "high",
          title: `${flag.severity === "high" ? "Strong copyleft" : "Unpinned wildcard range"}: ${flag.name}`,
          summary: flag.reason
        })
      );
    }
  }
  if (surfaces) {
    if (profile.applicableChecks.uiDesignAndCopy.applicable && surfaces.design && Array.isArray(surfaces.design.signals)) {
      const uiRulesSeen = new Set(items.filter((i) => i.dimension === DIMENSIONS.INTERFACE_DESIGN).map((i) => i.ruleId));
      for (const sig of surfaces.design.signals) {
        if (uiRulesSeen.has(sig.id)) continue;
        const realFiles = (sig.files || []).filter((f) => profile.fileRoles[f] !== "docs-template");
        if (realFiles.length === 0 && (sig.files || []).length > 0) continue;
        items.push(
          makeEvidenceItem({
            tool: { name: "surface-audit", version: "3.0.0" },
            ruleId: sig.id,
            dimension: DIMENSIONS.WEB_SURFACES,
            commitSha,
            path: realFiles[0] || "public/",
            fileRole: "production",
            classification: CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
            severity: sig.severity || "low",
            confidence: "medium",
            title: sig.title,
            summary: `${sig.detail} ${sig.fix}`
          })
        );
      }
    }
    if (profile.applicableChecks.commercialSeoDiscovery.applicable && surfaces.growth && Array.isArray(surfaces.growth.signals)) {
      for (const sig of surfaces.growth.signals) {
        const realFiles = (sig.files || []).filter((f) => profile.fileRoles[f] !== "docs-template");
        if (realFiles.length === 0 && sig.id === "growth-missing-meta") continue;
        items.push(
          makeEvidenceItem({
            tool: { name: "surface-audit", version: "3.0.0" },
            ruleId: sig.id,
            dimension: DIMENSIONS.WEB_SURFACES,
            commitSha,
            path: realFiles[0] || "public/",
            fileRole: "production",
            classification: sig.id === "growth-missing-meta" ? CLASSIFICATIONS.INFERRED_RISK : CLASSIFICATIONS.OPTIONAL_IMPROVEMENT,
            severity: sig.severity || "low",
            confidence: "medium",
            title: sig.title,
            summary: `${sig.detail} ${sig.fix}`
          })
        );
      }
    }
  }
  const coverageGaps = [];
  if (testsSummary?.truncated) {
    coverageGaps.push({
      tool: "snapshot",
      status: SCANNER_STATUS.PARTIAL,
      dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      reason: "Some repository entries exceeded snapshot limits or could not be included."
    });
  }
  for (const run of scannerRuns) {
    if ([SCANNER_STATUS.FAILED, SCANNER_STATUS.UNAVAILABLE, SCANNER_STATUS.PARTIAL].includes(run.status)) {
      coverageGaps.push({
        tool: run.tool,
        status: run.status,
        dimension: dimensionForToolFallback(run.tool),
        reason: run.error || run.reason || "Scanner did not complete"
      });
    }
  }
  const dimensions = Object.values(DIMENSIONS).map((dimId) => {
    const dimItems = items.filter((i) => i.dimension === dimId && i.triage.status !== TRIAGE_STATUS.SUPPRESSED);
    const confirmed = dimItems.filter((i) => i.classification === CLASSIFICATIONS.CONFIRMED_DEFECT);
    const simplifications = dimItems.filter((i) => i.classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION);
    const inferred = dimItems.filter((i) => i.classification === CLASSIFICATIONS.INFERRED_RISK);
    const optional = dimItems.filter((i) => i.classification === CLASSIFICATIONS.OPTIONAL_IMPROVEMENT);
    const observations2 = dimItems.filter((i) => i.classification === CLASSIFICATIONS.OBSERVATION);
    const dimGaps = coverageGaps.filter((g) => g.dimension === dimId);
    const applicableCheck = dimId === DIMENSIONS.TYPE_CORRECTNESS ? { applicable: profile.applicableChecks.typeSafety.applicable || profile.applicableChecks.ruff?.applicable === true } : dimId === DIMENSIONS.WEB_SURFACES ? profile.applicableChecks.uiDesignAndCopy : dimId === DIMENSIONS.INTERFACE_DESIGN ? profile.applicableChecks.impeccable || profile.applicableChecks.uiDesignAndCopy : dimId === DIMENSIONS.COPYWRITING ? profile.applicableChecks.copywriting || profile.applicableChecks.uiDesignAndCopy : dimId === DIMENSIONS.PRODUCT_JOURNEYS ? profile.applicableChecks.productJourneys || { applicable: true } : { applicable: true };
    let status;
    if (applicableCheck && applicableCheck.applicable === false) {
      status = "Not applicable";
    } else if (confirmed.length > 0) {
      status = dimGaps.length > 0 ? "Fix now (partial coverage)" : "Fix now";
    } else if (inferred.length > 0) {
      status = dimGaps.length > 0 ? "Investigate (partial coverage)" : "Investigate";
    } else if (simplifications.length > 0) {
      status = dimGaps.length > 0 ? "Simplify (partial coverage)" : "Simplify";
    } else if (dimGaps.length > 0) {
      status = "Partial coverage";
    } else if (optional.length > 0) {
      status = "Improve later";
    } else {
      status = "Working well";
    }
    return {
      id: dimId,
      label: dimId === DIMENSIONS.TYPE_CORRECTNESS && !profile.applicableChecks.typeSafety.applicable ? "Code correctness" : DIMENSION_LABELS[dimId],
      status,
      applicable: !(applicableCheck && applicableCheck.applicable === false),
      confirmedCount: confirmed.length,
      simplificationCount: simplifications.length,
      inferredCount: inferred.length,
      optionalCount: optional.length,
      improvementCount: optional.length,
      observationCount: observations2.length,
      coverageGaps: dimGaps,
      topItems: [...confirmed, ...simplifications, ...inferred, ...optional].slice(0, 6)
    };
  });
  const areas = Object.values(ASSESSMENT_AREAS).map((area) => {
    const areaDims = dimensions.filter((d) => area.dimensions.includes(d.id));
    const applicable = areaDims.some((d) => d.applicable);
    const confirmedCount = areaDims.reduce((s, d) => s + d.confirmedCount, 0);
    const simplificationCount = areaDims.reduce((s, d) => s + d.simplificationCount, 0);
    const inferredCount = areaDims.reduce((s, d) => s + d.inferredCount, 0);
    const optionalCount = areaDims.reduce((s, d) => s + d.optionalCount, 0);
    const gapCount = areaDims.reduce((s, d) => s + d.coverageGaps.length, 0);
    let status = "Working well";
    if (!applicable) status = "Not applicable";
    else if (confirmedCount > 0) status = "Fix now";
    else if (inferredCount > 0) status = "Investigate";
    else if (simplificationCount > 0) status = "Simplify";
    else if (gapCount > 0) status = "Partial coverage";
    else if (optionalCount > 0) status = "Improve later";
    return {
      id: area.id,
      label: area.label,
      applicable,
      status,
      confirmedCount,
      simplificationCount,
      inferredCount,
      optionalCount,
      gapCount
    };
  });
  const confirmedDefects = items.filter(
    (i) => i.classification === CLASSIFICATIONS.CONFIRMED_DEFECT && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const recommendedSimplifications = items.filter(
    (i) => i.classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const inferredRisks = items.filter(
    (i) => i.classification === CLASSIFICATIONS.INFERRED_RISK && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const optionalImprovements = items.filter(
    (i) => i.classification === CLASSIFICATIONS.OPTIONAL_IMPROVEMENT && i.triage.status !== TRIAGE_STATUS.SUPPRESSED
  );
  const observations = items.filter(
    (i) => i.classification === CLASSIFICATIONS.OBSERVATION || i.triage.status !== TRIAGE_STATUS.ACTIVE
  );
  const workingWell = [];
  if (profile.tsconfig && profile.tsconfig.present && profile.tsconfig.effectiveStrict === true) {
    const presetNote = profile.tsconfig.extendsChain && profile.tsconfig.extendsChain.length > 0 ? ` (${profile.tsconfig.extendsChain.join(", ")})` : "";
    workingWell.push(`TypeScript strict mode is enabled${presetNote}.`);
  }
  const generatedCopy = items.find((item) => item.ruleId === "generated-source-copy");
  if (generatedCopy) workingWell.push(generatedCopy.summary);
  const tsAstOk = scannerRuns.some((r) => r.tool === "typescript-ast" && r.status === SCANNER_STATUS.OK);
  const depOk = scannerRuns.some((r) => r.tool === "dependency-cruiser" && r.status === SCANNER_STATUS.OK);
  const hasRuntimeCycles = items.some((i) => i.ruleId && /circular-dependency/i.test(i.ruleId));
  if ((tsAstOk || depOk) && !hasRuntimeCycles) {
    workingWell.push("No runtime import cycles were found in the analysed JS/TS module graph.");
  }
  const gitleaksOk = scannerRuns.some((r) => r.tool === "gitleaks" && r.status === SCANNER_STATUS.OK);
  const confirmedSecrets = confirmedDefects.filter((i) => i.dimension === DIMENSIONS.SECRETS_SECURITY);
  if (gitleaksOk && confirmedSecrets.length === 0) {
    workingWell.push("No confirmed production credentials or private keys were found by Gitleaks.");
  }
  const osvOk = scannerRuns.some((r) => r.tool === "osv-scanner" && r.status === SCANNER_STATUS.OK);
  const osvVulns = items.filter((i) => i.tool?.name === "osv-scanner");
  if (osvOk && osvVulns.length === 0) {
    workingWell.push("OSV-Scanner returned no advisories for the dependency versions it checked.");
  }
  if (osvVulns.length && osvVulns.every((item) => item.evidence.advisory?.scope === "development-only")) {
    workingWell.push("The dependency lock keeps the flagged development tools separate from the shipped package.");
  }
  if (testsSummary && testsSummary.testFiles > 0) {
    workingWell.push(`${testsSummary.testFiles} automated test file${testsSummary.testFiles === 1 ? "" : "s"} present.`);
  }
  if (quality && quality.ciGates && quality.ciGates.hasWorkflows && quality.ciGates.runsTests && testsSummary && testsSummary.testFiles > 0) {
    workingWell.push(`CI workflows define automated test commands (${quality.ciGates.workflowFiles.join(", ")}).`);
  }
  return {
    items,
    confirmedDefects,
    recommendedSimplifications,
    inferredRisks,
    optionalImprovements,
    observations,
    workingWell,
    corroboratedHotspots: [],
    coverageGaps,
    dimensions,
    areas
  };
}

// src/engine/scanners/ui-design.js
var STYLE_EXT = /\.(?:css|scss|sass|less)$/i;
var MARKUP_EXT = /\.(?:html?|astro|jsx|tsx|vue|svelte)$/i;
function lineAt(text, index) {
  if (!text || index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}
function makeUiFinding({
  ruleId,
  commitSha,
  path,
  startLine = 1,
  classification = CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
  severity = "low",
  title,
  summary,
  consequence,
  action,
  verify,
  interfacePurpose,
  patternKind = "design",
  related = []
}) {
  return makeEvidenceItem({
    tool: { name: "ui-design", version: "4.0.0" },
    ruleId,
    dimension: DIMENSIONS.INTERFACE_DESIGN,
    commitSha,
    path,
    startLine,
    fileRole: "production",
    classification,
    severity,
    confidence: "medium",
    title,
    summary: `${summary} (Source inspection only.)`,
    evidence: {
      related,
      design: { interfacePurpose, sourceOnly: true, patternKind },
      consequence,
      recommendedAction: action,
      deletion: classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION ? action : null,
      verificationCriteria: verify || [
        "Inspect the rendered page at desktop (1280px) and mobile (390px) widths."
      ]
    }
  });
}
function extractHrefList(fragment) {
  const hrefs = [];
  for (const m of fragment.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] ?? m[2] ?? "").trim();
    if (val) hrefs.push(val);
  }
  return hrefs.join("|");
}
function runUiDesignScanner({ tree, profile, commitSha = "default-branch" }) {
  const started = Date.now();
  const appCheck = profile?.applicableChecks?.impeccable || profile?.applicableChecks?.uiDesignAndCopy;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "ui-design",
        version: "4.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason
      },
      evidence: []
    };
  }
  const files = tree && tree.files || {};
  const paths = Object.keys(files).filter((p) => {
    const role = profile?.fileRoles?.[p] || "production";
    return (role === "production" || role === "framework-entrypoint") && typeof files[p] === "string";
  });
  const styleEntries = paths.filter((p) => STYLE_EXT.test(p)).map((p) => [p, files[p]]);
  const markupEntries = paths.filter((p) => MARKUP_EXT.test(p)).map((p) => [p, files[p]]);
  if (styleEntries.length === 0 && markupEntries.length === 0) {
    return {
      scannerRun: {
        tool: "ui-design",
        version: "4.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "No production stylesheets or UI markup files found"
      },
      evidence: []
    };
  }
  const interfacePurpose = profile?.interfacePurpose || "web-app-workspace";
  const isDashboard = interfacePurpose === "dashboard-admin";
  const evidence = [];
  for (const [path, text] of markupEntries) {
    const nestedCardMatch = text.match(/<(?:div|section|article)\b[^>]*\b(?:class|className)\s*=\s*["'][^"']*\bcard\b[^"']*["'][^>]*>[\s\S]{0,600}?<(?:div|section|article)\b[^>]*\b(?:class|className)\s*=\s*["'][^"']*\bcard\b[^"']*["']/i) || text.match(/<(?:div|section)\b[^>]*\bclassName\s*=\s*["'][^"']*rounded-(?:lg|xl|2xl)[^"']*border[^"']*shadow[^"']*["'][^>]*>[\s\S]{0,600}?<(?:div|section)\b[^>]*\bclassName\s*=\s*["'][^"']*rounded-(?:lg|xl|2xl)[^"']*border[^"']*shadow[^"']*["']/i);
    if (nestedCardMatch) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-nested-cards",
          commitSha,
          path,
          startLine: lineAt(text, nestedCardMatch.index),
          title: "Nested card containers add extra boxes inside boxes",
          summary: `Found a bordered/shadowed card container nested directly inside another card in ${path}.`,
          consequence: "Stacked boxes crowd content, waste spacing, and obscure visual hierarchy.",
          action: "Remove the inner or outer box border/shadow and separate items with spacing or a simple divider line.",
          interfacePurpose
        })
      );
      break;
    }
  }
  for (const [path, text] of [...markupEntries, ...styleEntries]) {
    const badgeHits = (text.match(/\b(?:badge|pill|chip)\b|rounded-full\s+(?:px-|bg-)/gi) || []).length;
    const gradientHits = (text.match(/linear-gradient|radial-gradient|bg-gradient-to-/gi) || []).length;
    const shadowHits = (text.match(/shadow-(?:lg|xl|2xl)|box-shadow\s*:[^;]*\b(?:2[5-9]|[3-9]\d|\d{3,})px\b/gi) || []).length;
    const stripeHits = (text.match(/border-(?:left|right)(?:-width)?\s*:\s*(?:[3-9]|\d{2,})px\b|border-[lr]-(?:4|8)\b/gi) || []).length;
    const threshold = isDashboard ? 14 : 9;
    const score = badgeHits + gradientHits * 2 + shadowHits * 2 + stripeHits * 2;
    if (score >= threshold && gradientHits + shadowHits + stripeHits >= 2) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-excessive-decoration",
          commitSha,
          path,
          startLine: 1,
          title: "High density of decorative boxes, gradients, or heavy shadows",
          summary: `${path} combines ${badgeHits} badge/pill patterns, ${gradientHits} gradient(s), ${shadowHits} heavy shadow(s), and ${stripeHits} accent stripe(s).`,
          consequence: "Excessive visual ornament competes with the actual information and primary actions.",
          action: "Remove decorative gradients, stripes, and wide drop shadows; keep badges only where status changes user action.",
          interfacePurpose
        })
      );
      break;
    }
  }
  const eyebrowSites = [];
  for (const [path, text] of markupEntries) {
    const m = text.match(/(?:class|className)\s*=\s*["'][^"']*\b(?:eyebrow|kicker)\b[^"']*["']/i);
    if (m) eyebrowSites.push({ path, startLine: lineAt(text, m.index) });
  }
  if (eyebrowSites.length > 0) {
    evidence.push(
      makeUiFinding({
        ruleId: "ui-eyebrow-kicker",
        commitSha,
        path: eyebrowSites[0].path,
        startLine: eyebrowSites[0].startLine,
        title: "Decorative eyebrow or kicker labels sit above headings",
        summary: `${eyebrowSites.length} file(s) place small .eyebrow or .kicker labels above section headings.`,
        consequence: "Extra pre-heading labels add visual clutter and rarely carry information the heading does not already state.",
        action: "Remove decorative kickers and let clear headings establish hierarchy on their own.",
        interfacePurpose,
        related: eyebrowSites.slice(1, 5)
      })
    );
  }
  if (styleEntries.length > 0) {
    const allCss = styleEntries.map(([, txt]) => txt).join("\n");
    const hasTokens = /--[a-z0-9-]+\s*:/i.test(allCss);
    const hexMatches = allCss.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    const uniqueHex = new Set(hexMatches.map((h) => h.toLowerCase()));
    if (!hasTokens && uniqueHex.size >= 14) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-inconsistent-tokens",
          commitSha,
          path: styleEntries[0][0],
          startLine: 1,
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          title: `${uniqueHex.size} hardcoded colours used without shared design tokens`,
          summary: `Stylesheets define ${uniqueHex.size} distinct hex colours with no CSS custom properties (--color-* / --token-*).`,
          consequence: "Unshared colours drift across screens and make contrast or theme fixes repetitive.",
          action: "Consolidate recurring colours into a small set of CSS variables or Tailwind theme tokens.",
          interfacePurpose,
          related: styleEntries.slice(1, 4).map(([p]) => ({ path: p }))
        })
      );
    }
  }
  for (const [path, text] of markupEntries) {
    const sections = text.match(/<(?:section|header|main|div)\b[^>]*class(?:Name)?=["'][^"']*(?:hero|cta|actions|banner)[^"']*["'][^>]*>[\s\S]{0,1200}?<\/(?:section|header|main|div)>/gi) || [];
    for (const block of sections) {
      const primaryBtns = (block.match(/<(?:button|a)\b[^>]*class(?:Name)?=["'][^"']*(?:\bbtn-primary\b|\bbg-(?:indigo|blue|violet|emerald|teal)-[56]00\b|\bprimary\b)[^"']*["']/gi) || []).length;
      if (primaryBtns >= 3) {
        const idx = text.indexOf(block);
        evidence.push(
          makeUiFinding({
            ruleId: "ui-competing-ctas",
            commitSha,
            path,
            startLine: lineAt(text, idx),
            title: "Multiple primary calls to action compete in the same section",
            summary: `${path} places ${primaryBtns} primary-styled buttons inside one hero or action group.`,
            consequence: "Users hesitate when multiple buttons claim equal priority.",
            action: "Keep one primary action per section and demote secondary options to plain links or subtle outlines.",
            interfacePurpose
          })
        );
        break;
      }
    }
  }
  for (const [path, text] of markupEntries) {
    const headings = [...text.matchAll(/<h([1-6])\b/gi)].map((m) => ({
      level: Number.parseInt(m[1], 10),
      index: m.index
    }));
    if (headings.length < 2) continue;
    const h1Count = headings.filter((h) => h.level === 1).length;
    let skipped = null;
    for (let i = 1; i < headings.length; i++) {
      if (headings[i].level - headings[i - 1].level > 1) {
        skipped = { from: headings[i - 1].level, to: headings[i].level, index: headings[i].index };
        break;
      }
    }
    if (h1Count > 1 || skipped) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-heading-hierarchy",
          commitSha,
          path,
          startLine: lineAt(text, skipped ? skipped.index : headings[1].index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "low",
          title: h1Count > 1 ? "Multiple top-level <h1> headings in one view" : `Heading hierarchy skips from <h${skipped.from}> to <h${skipped.to}>`,
          summary: h1Count > 1 ? `${path} declares ${h1Count} <h1> elements.` : `${path} jumps directly from <h${skipped.from}> to <h${skipped.to}>.`,
          consequence: "Skipped heading levels confuse screen-reader outline navigation and weaken visual scanning.",
          action: "Use one <h1> per page and step heading levels sequentially (h1 -> h2 -> h3), using CSS for visual size.",
          interfacePurpose,
          patternKind: "accessibility"
        })
      );
      break;
    }
  }
  const htmlPages = markupEntries.filter(([p, txt]) => /\.html?$/i.test(p) && !/<meta[^>]+http-equiv=["']refresh["']/i.test(txt));
  if (htmlPages.length >= 3) {
    const navSigs = /* @__PURE__ */ new Map();
    const footerSigs = /* @__PURE__ */ new Map();
    for (const [p, html] of htmlPages) {
      const h = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/i);
      if (h) {
        const nav = h[1].match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);
        const sig = extractHrefList(nav ? nav[1] : h[1]);
        if (sig) navSigs.set(sig, [...navSigs.get(sig) || [], p]);
      }
      const f = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i);
      if (f) {
        const sig = extractHrefList(f[1]);
        if (sig) footerSigs.set(sig, [...footerSigs.get(sig) || [], p]);
      }
    }
    if (navSigs.size >= 2 || footerSigs.size >= 2) {
      const filesList = [];
      for (const grp of [...navSigs.values(), ...footerSigs.values()]) {
        if (!filesList.includes(grp[0])) filesList.push(grp[0]);
      }
      evidence.push(
        makeUiFinding({
          ruleId: "ui-inconsistent-chrome",
          commitSha,
          path: filesList[0] || htmlPages[0][0],
          startLine: 1,
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Navigation or footer links diverge across pages",
          summary: `Across ${htmlPages.length} HTML pages, header or footer link structures differ (${navSigs.size} header variant(s), ${footerSigs.size} footer variant(s)).`,
          consequence: "Visitors see shifting navigation menus as they move between pages.",
          action: "Generate header navigation and footer from one shared layout template.",
          interfacePurpose,
          related: filesList.slice(1, 5).map((p) => ({ path: p }))
        })
      );
    }
  }
  const missingAlt = [];
  const clickableDivs = [];
  for (const [path, text] of markupEntries) {
    for (const m of text.matchAll(/<img\b([^>]*)>/gi)) {
      if (!/\balt\s*=/i.test(m[1])) {
        missingAlt.push({ path, startLine: lineAt(text, m.index) });
      }
    }
    for (const m of text.matchAll(/<(?:div|span)\b([^>]*\b(?:onClick|@click|on:click)\s*=[^>]*)>/gi)) {
      if (!/\brole\s*=/i.test(m[1]) || !/\btabIndex\s*=/i.test(m[1])) {
        clickableDivs.push({ path, startLine: lineAt(text, m.index) });
      }
    }
  }
  if (missingAlt.length > 0) {
    evidence.push(
      makeUiFinding({
        ruleId: "ui-a11y-missing-alt",
        commitSha,
        path: missingAlt[0].path,
        startLine: missingAlt[0].startLine,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        title: `Image element lacks alt text (${missingAlt.length} site${missingAlt.length === 1 ? "" : "s"})`,
        summary: `<img> tag(s) omit an alt attribute in ${missingAlt[0].path}.`,
        consequence: "Screen readers announce raw filenames or skip meaningful visual context.",
        action: 'Add descriptive alt text for informative images, or alt="" for purely decorative graphics.',
        interfacePurpose,
        patternKind: "accessibility",
        related: missingAlt.slice(1, 5)
      })
    );
  }
  if (clickableDivs.length > 0) {
    evidence.push(
      makeUiFinding({
        ruleId: "ui-a11y-clickable-non-interactive",
        commitSha,
        path: clickableDivs[0].path,
        startLine: clickableDivs[0].startLine,
        classification: CLASSIFICATIONS.INFERRED_RISK,
        severity: "medium",
        title: `Clickable non-interactive element without keyboard access (${clickableDivs.length} site${clickableDivs.length === 1 ? "" : "s"})`,
        summary: `Found <div> or <span> with a click handler missing role and keyboard tabIndex.`,
        consequence: "Keyboard-only and assistive-technology users cannot activate the control.",
        action: "Use a native <button> or <a> element instead of a clickable <div> or <span>.",
        interfacePurpose,
        patternKind: "accessibility",
        related: clickableDivs.slice(1, 5)
      })
    );
  }
  for (const [path, text] of styleEntries) {
    const tiny = text.match(/font-size\s*:\s*(?:0\.(?:[0-6]\d?)|[1-9]|10)px|font-size\s*:\s*0\.(?:[0-6]\d?|7[01])rem/i);
    if (tiny) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-undersized-text",
          commitSha,
          path,
          startLine: lineAt(text, tiny.index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Functional text sized below 11.5px / 0.72rem",
          summary: `${path} sets font-size below legible limits (${tiny[0]}).`,
          consequence: "Small labels and badges strain readability, especially on mobile screens.",
          action: "Increase small labels and metadata to at least 0.75rem (12px).",
          interfacePurpose,
          patternKind: "accessibility"
        })
      );
    }
    const focusNone = text.match(/outline\s*:\s*(?:none|0)\b/i);
    if (focusNone && !/:focus-visible\b/i.test(text)) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-a11y-focus-removed",
          commitSha,
          path,
          startLine: lineAt(text, focusNone.index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Focus outline removed without a visible keyboard indicator",
          summary: `${path} sets outline: none/0 with no :focus-visible replacement in the stylesheet.`,
          consequence: "Keyboard users lose track of which button or link currently has focus.",
          action: "Restore a clear :focus-visible outline or high-contrast focus ring on interactive elements.",
          interfacePurpose,
          patternKind: "accessibility"
        })
      );
    }
    const hiddenNav = text.match(/@media\s*\([^)]*max-width[\s\S]{0,200}?nav\s*\{\s*display\s*:\s*none\b/i);
    if (hiddenNav) {
      evidence.push(
        makeUiFinding({
          ruleId: "ui-hidden-mobile-nav",
          commitSha,
          path,
          startLine: lineAt(text, hiddenNav.index),
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          title: "Primary navigation hidden on narrow mobile viewports",
          summary: `${path} hides <nav> inside a max-width media query.`,
          consequence: "Phone visitors may be unable to reach other pages unless a separate mobile menu is wired.",
          action: "Verify mobile navigation in a narrow viewport and ensure every route stays reachable.",
          interfacePurpose,
          patternKind: "responsive"
        })
      );
    }
  }
  return {
    scannerRun: {
      tool: "ui-design",
      version: "4.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length
    },
    evidence
  };
}

// src/engine/scanners/copywriting-core.js
var MARKUP_EXT2 = /\.(?:html?|astro|vue|svelte)$/i;
var JSX_EXT = /\.(?:jsx|tsx)$/i;
var LOCALE_JSON_RE = /(?:^|\/)(?:locales?|i18n|messages|translations)\/.*\.json$/i;
var LEGAL_PATH_RE = /(?:^|\/)(?:terms|privacy|legal|policy|cookies?|compliance|licence|license)/i;
var NAV_TAG_RE = /^(?:nav|header|footer)$/i;
var UI_ATTR_NAMES = /* @__PURE__ */ new Set([
  "placeholder",
  "aria-label",
  "alt",
  "title",
  "label",
  "description",
  "emptymessage",
  "errormessage",
  "helpertext"
]);
var UI_ATTR_RE = /\b(placeholder|aria-label|alt|title|label|description|emptymessage|errormessage|helpertext)\s*=\s*["']([^"']{2,140})["']/gi;
function lineAt2(text, index) {
  if (!text || index <= 0) return 1;
  return text.slice(0, index).split("\n").length;
}
function decodeHtmlEntities(str) {
  return str.replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&nbsp;/gi, " ");
}
function cleanSegmentText(str) {
  return decodeHtmlEntities(str).replace(/\s+/g, " ").replace(/\s+([,.;:!?])/g, "$1").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();
}
function isTemplateNoise(text) {
  return /\$\{|=>|\?\s*['"`]|:\s*['"`]\w|&&\s*\(|\|\|\s*\(|`[^`]*$/.test(text);
}
function extractMarkupSegments(path, rawText) {
  const segments = [];
  const isLegal = LEGAL_PATH_RE.test(path);
  let text = rawText;
  if (/\.astro$/i.test(path) && text.startsWith("---")) {
    const endFm = text.indexOf("\n---", 3);
    if (endFm !== -1) {
      const prefixLines = text.slice(0, endFm + 4).replace(/[^\n]/g, " ");
      text = prefixLines + text.slice(endFm + 4);
    }
  }
  const masked = text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " ")).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => m.replace(/[^\n]/g, " "));
  const blockRe = /<(h[1-6]|p|li|button|a|label|td|th|figcaption|summary|dt|dd)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  for (const m of masked.matchAll(blockRe)) {
    const tag = m[1].toLowerCase();
    let stripped = m[3].replace(/<\/?(?:code|em|strong|b|i|span|a|small|kbd|mark|sub|sup)\b[^>]*>/gi, "");
    for (let pass = 0; pass < 3; pass++) {
      stripped = stripped.replace(/\{[^{}]*\}/g, " ");
    }
    stripped = stripped.replace(/<[^>]+>/g, " ");
    const inner = cleanSegmentText(stripped);
    if (!inner || inner.length < 2 || isTemplateNoise(inner)) continue;
    const before = masked.slice(Math.max(0, m.index - 800), m.index);
    const inNavChrome = /<(?:nav|header|footer)\b[^>]*>(?![\s\S]*<\/(?:nav|header|footer)>)/i.test(before);
    segments.push({
      path,
      startLine: lineAt2(rawText, m.index),
      tag,
      isHeading: /^h[1-6]$/.test(tag),
      isCta: tag === "button" || tag === "a",
      isNavChrome: inNavChrome,
      isLegal,
      text: inner
    });
  }
  for (const m of masked.matchAll(/\b(placeholder|aria-label)\s*=\s*["']([^"']{2,140})["']/gi)) {
    segments.push({
      path,
      startLine: lineAt2(rawText, m.index),
      tag: m[1].toLowerCase(),
      isHeading: false,
      isCta: false,
      isNavChrome: false,
      isLegal,
      text: decodeHtmlEntities(m[2].trim())
    });
  }
  return segments;
}
function extractJsxSegmentsWithAst(path, text, ts) {
  const segments = [];
  const isLegal = LEGAL_PATH_RE.test(path);
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.JS);
  function visit(node, context) {
    let nextCtx = context;
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(sf).toLowerCase();
      nextCtx = {
        tag,
        inNavChrome: context.inNavChrome || NAV_TAG_RE.test(tag)
      };
    }
    if (ts.isJsxText(node)) {
      const cleaned = node.getText(sf).replace(/\s+/g, " ").trim();
      if (cleaned && cleaned.length >= 2 && /[a-zA-Z]{2,}/.test(cleaned)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        segments.push({
          path,
          startLine: pos.line + 1,
          tag: context.tag || "text",
          isHeading: /^h[1-6]$/.test(context.tag || ""),
          isCta: context.tag === "button" || context.tag === "a" || context.tag === "link",
          isNavChrome: context.inNavChrome,
          isLegal,
          text: cleaned
        });
      }
    } else if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
      const attrName = node.name.getText(sf).toLowerCase();
      if (UI_ATTR_NAMES.has(attrName)) {
        const val = node.initializer.text.trim();
        if (val.length >= 2) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          segments.push({
            path,
            startLine: pos.line + 1,
            tag: attrName,
            isHeading: false,
            isCta: false,
            isNavChrome: context.inNavChrome,
            isLegal,
            text: val
          });
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, nextCtx));
  }
  visit(sf, { tag: "div", inNavChrome: false });
  return segments;
}
function extractJsxSegmentsWithRegex(path, text) {
  const segments = [];
  const isLegal = LEGAL_PATH_RE.test(path);
  const stack = [];
  const tokenRe = /<\/?([A-Za-z][\w.:-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while (m = tokenRe.exec(text)) {
    if (m[4] !== void 0) {
      const cleaned = m[4].replace(/\s+/g, " ").trim();
      if (stack.length > 0 && cleaned.length >= 2 && /[a-zA-Z]{2,}/.test(cleaned) && !isTemplateNoise(cleaned)) {
        const tag2 = stack[stack.length - 1] || "div";
        segments.push({
          path,
          startLine: lineAt2(text, m.index),
          tag: tag2,
          isHeading: /^h[1-6]$/.test(tag2),
          isCta: tag2 === "button" || tag2 === "a" || tag2 === "link",
          isNavChrome: stack.some((t) => NAV_TAG_RE.test(t)),
          isLegal,
          text: cleaned
        });
      }
      continue;
    }
    const tag = m[1].toLowerCase();
    if (m[0].startsWith("</")) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i] === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const inNavChrome = stack.some((t) => NAV_TAG_RE.test(t)) || NAV_TAG_RE.test(tag);
    if (!m[3]) stack.push(tag);
    for (const attr of m[2].matchAll(UI_ATTR_RE)) {
      segments.push({
        path,
        startLine: lineAt2(text, m.index),
        tag: attr[1].toLowerCase(),
        isHeading: false,
        isCta: false,
        isNavChrome: inNavChrome,
        isLegal,
        text: attr[2].trim()
      });
    }
  }
  return segments;
}
function extractJsxSegments(path, text, ts = null) {
  return ts && typeof ts.createSourceFile === "function" ? extractJsxSegmentsWithAst(path, text, ts) : extractJsxSegmentsWithRegex(path, text);
}
function extractLocaleSegments(path, text) {
  const segments = [];
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return segments;
  }
  const walk = (obj) => {
    if (!obj || typeof obj !== "object") return;
    for (const val of Object.values(obj)) {
      if (typeof val === "string") {
        const cleaned = val.replace(/\s+/g, " ").trim();
        if (cleaned.length >= 3 && /[a-zA-Z]{2,}/.test(cleaned)) {
          segments.push({
            path,
            startLine: 1,
            tag: "locale",
            isHeading: false,
            isCta: false,
            isNavChrome: false,
            isLegal: LEGAL_PATH_RE.test(path),
            text: cleaned
          });
        }
      } else if (typeof val === "object") {
        walk(val);
      }
    }
  };
  walk(parsed);
  return segments;
}
function extractCliHelpSegments(path, text) {
  const segments = [];
  for (const m of text.matchAll(/\b(?:help|description|epilog)\s*[:=]\s*["']([^"'\n]{8,220})["']/gi)) {
    segments.push({
      path,
      startLine: lineAt2(text, m.index),
      tag: "cli-help",
      isHeading: false,
      isCta: false,
      isNavChrome: false,
      isLegal: false,
      text: m[1].trim()
    });
  }
  return segments;
}
function extractUserFacingCopy(tree, profile, options = {}) {
  const files = tree && tree.files || {};
  const ts = options.ts || options.parser || null;
  const segments = [];
  for (const [path, text] of Object.entries(files)) {
    if (typeof text !== "string") continue;
    const role = profile?.fileRoles?.[path] || "production";
    if (role !== "production" && role !== "framework-entrypoint" && !(role === "data-static" && LOCALE_JSON_RE.test(path))) {
      continue;
    }
    if (MARKUP_EXT2.test(path)) {
      segments.push(...extractMarkupSegments(path, text));
    } else if (JSX_EXT.test(path)) {
      segments.push(...extractJsxSegments(path, text, ts));
    } else if (LOCALE_JSON_RE.test(path)) {
      segments.push(...extractLocaleSegments(path, text));
    } else if (profile?.applicationType === "cli-application" && /\.(?:py|js|ts|mjs)$/i.test(path)) {
      segments.push(...extractCliHelpSegments(path, text));
    }
  }
  return segments;
}
var PROSE_PATTERNS = [
  {
    ruleId: "copy-placeholder",
    re: /\b(?:lorem\s+ipsum|coming\s+soon|acme\s+corp|TBD|TODO:\s*\w+|placeholder\s+text)\b|\[insert\s+[^\]]+\]/i,
    classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
    severity: "high",
    title: "Placeholder or unfinished text visible to users",
    why: "Unfinished placeholder copy undermines trust and leaves users without real instructions.",
    suggestion: "Replace with the real product label or remove the unfinished block before release.",
    mustPreserve: "Ensure the visible control or section has an accurate final label.",
    certainty: "replace_or_delete"
  },
  {
    ruleId: "copy-empty-claims",
    re: /\b(?:revolutionary|game-changing|best-in-class|world-class|next-generation|cutting-edge|unlock\s+the\s+power|supercharge|seamless(?:ly)?|effortless(?:ly)?|paradigm\s+shift|transformative|industry-leading)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Empty marketing claims replace concrete product facts",
    why: "Abstract superlatives make promises without explaining what the software actually does.",
    suggestion: "Replace adjectives like 'revolutionary' or 'seamless' with one specific capability, time saving, or measurable outcome.",
    mustPreserve: "Keep the core feature or benefit being described.",
    certainty: "replace_or_delete"
  },
  {
    ruleId: "copy-ai-phrases",
    re: /\b(?:delve|tapestry|testament|in\s+today's\s+fast-paced|let's\s+dive\s+in|here's\s+what\s+you\s+need\s+to\s+know|at\s+its\s+core|what\s+really\s+matters|fundamentally|evolving\s+landscape|indelible\s+mark|exciting\s+times\s+ahead)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Generic AI-style phrasing adds staging without substance",
    why: "Stock staging phrases occupy screen space without helping the reader decide or act.",
    suggestion: "Delete the staging phrase and state the direct user benefit or next step.",
    mustPreserve: "Keep any factual detail that follows the introductory phrase.",
    certainty: "replace_or_delete"
  },
  {
    ruleId: "copy-manufactured-contrast",
    re: /\b(?:(?:it's|that's|this\s+is)\s+not\s+(?:just\s+|only\s+|merely\s+)?[^.\n]{2,50},\s*(?:it's|but)|not\s+(?:just|only|merely)\s+[^.\n]{2,50},\s*but)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Manufactured 'not X, but Y' contrast in product copy",
    why: "The negative half rejects a strawman instead of stating directly what the product does.",
    suggestion: "Cut the 'not just X' setup and state the positive claim in one direct sentence.",
    mustPreserve: "Preserve the real capability named in the second half.",
    certainty: "replace_or_delete"
  },
  {
    ruleId: "copy-verbose-wording",
    re: /\b(?:utilize|facilitate|in\s+order\s+to|due\s+to\s+the\s+fact\s+that|at\s+this\s+point\s+in\s+time|in\s+the\s+event\s+that|could\s+potentially|might\s+arguably|it\s+is\s+worth\s+noting\s+that)\b/i,
    classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
    severity: "low",
    title: "Wordy or over-hedged instructions slow down reading",
    why: "Multi-word fillers and stacked hedges make simple actions harder to scan.",
    suggestion: "Use direct plain verbs ('use' instead of 'utilize', 'to' instead of 'in order to', 'may' instead of 'could potentially').",
    mustPreserve: "Keep any genuine safety, billing, or legal condition intact.",
    certainty: "replace_or_delete"
  }
];
var WEAK_CTA_RE = /^(?:submit|click\s+here|learn\s+more|get\s+started|read\s+more)$/i;
function makeCopyEvidence({
  toolName,
  toolVersion,
  ruleId,
  commitSha,
  seg,
  classification,
  severity,
  title,
  why,
  suggestion,
  mustPreserve,
  certainty = "review_first",
  related = []
}) {
  const loc = `${seg.path}:${seg.startLine}`;
  const snippet = seg.text.slice(0, 140);
  return makeEvidenceItem({
    tool: { name: toolName, version: toolVersion },
    ruleId,
    dimension: DIMENSIONS.COPYWRITING,
    commitSha,
    path: seg.path,
    startLine: seg.startLine,
    fileRole: "production",
    classification,
    severity,
    confidence: certainty === "replace_or_delete" ? "high" : "medium",
    title,
    summary: `${why} (${loc})`,
    evidence: {
      snippet,
      related,
      deletion: classification === CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION ? suggestion : null,
      copy: {
        originalWording: snippet,
        location: loc,
        whyUnnecessary: why,
        suggestedChange: suggestion,
        mustPreserve,
        certainty
      },
      consequence: why,
      recommendedAction: suggestion,
      verificationCriteria: [
        "Verify the updated wording fits the surrounding screen and preserves essential user instructions."
      ]
    }
  });
}
function runCopywritingStructuralAudit({ tree, profile, commitSha = "default-branch", ts = null }) {
  const started = Date.now();
  const appCheck = profile?.applicableChecks?.copywriting;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "copywriting-audit",
        version: "4.0.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason
      },
      evidence: []
    };
  }
  const segments = extractUserFacingCopy(tree, profile, { ts });
  const contentSegs = segments.filter((s) => !s.isNavChrome && !s.isLegal);
  const evidence = [];
  for (const seg of contentSegs) {
    for (const pat of PROSE_PATTERNS) {
      const m = seg.text.match(pat.re);
      if (m) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: pat.ruleId,
            commitSha,
            seg,
            classification: pat.classification,
            severity: pat.severity,
            title: pat.title,
            why: pat.why,
            suggestion: `${pat.suggestion} (Matched "${m[0]}")`,
            mustPreserve: pat.mustPreserve,
            certainty: pat.certainty
          })
        );
      }
    }
  }
  const weakCtas = contentSegs.filter((s) => s.isCta && WEAK_CTA_RE.test(s.text));
  if (weakCtas.length > 0) {
    evidence.push(
      makeCopyEvidence({
        toolName: "copywriting-audit",
        toolVersion: "4.0.0",
        ruleId: "copy-weak-cta",
        commitSha,
        seg: weakCtas[0],
        classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
        severity: "low",
        title: `Ambiguous button or link label ("${weakCtas[0].text}")`,
        why: "Generic action labels do not tell users what happens or what they receive when they click.",
        suggestion: "Use a specific verb and outcome, such as 'Create account', 'Download PDF report', or 'Save delivery settings'.",
        mustPreserve: "Keep the underlying action target and form submission behaviour unchanged.",
        certainty: "review_first",
        related: weakCtas.slice(1, 5).map((s) => ({ path: s.path, startLine: s.startLine }))
      })
    );
  }
  for (let i = 0; i < contentSegs.length - 1; i++) {
    const cur = contentSegs[i];
    const next = contentSegs[i + 1];
    if (!cur.isHeading || next.isHeading || cur.path !== next.path) continue;
    const hWords = new Set(cur.text.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
    if (hWords.size < 2) continue;
    const nextFirst = next.text.split(/[.!?]/)[0] || "";
    const nWords = nextFirst.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    if (nWords.length > 0 && nWords.length <= 12) {
      const overlap = nWords.filter((w) => hWords.has(w)).length;
      if (overlap / hWords.size >= 0.65 && nWords.length <= Math.max(8, hWords.size + 4)) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: "copy-redundant-heading",
            commitSha,
            seg: next,
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            title: "Opening sentence merely repeats the heading above it",
            why: "Repeating the heading slows down readers before giving them any useful detail.",
            suggestion: "Delete the repeated opening line and start directly with the concrete explanation or action.",
            mustPreserve: `Keep the heading "${cur.text}" and the factual details that follow.`,
            certainty: "replace_or_delete"
          })
        );
      }
    }
  }
  const seenSentences = /* @__PURE__ */ new Map();
  for (const seg of contentSegs) {
    if (seg.isHeading || seg.isCta) continue;
    for (const sentence of seg.text.split(/(?<=[.!?])\s+/)) {
      const clean = sentence.trim();
      const words = clean.split(/\s+/).filter(Boolean);
      if (words.length < 8) continue;
      const norm = clean.toLowerCase();
      const list = seenSentences.get(norm) || [];
      list.push({ ...seg, text: clean });
      seenSentences.set(norm, list);
    }
  }
  for (const [, occurrences] of seenSentences) {
    if (occurrences.length >= 2) {
      evidence.push(
        makeCopyEvidence({
          toolName: "copywriting-audit",
          toolVersion: "4.0.0",
          ruleId: "copy-repeated-messaging",
          commitSha,
          seg: occurrences[0],
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          title: `Identical promotional or explanatory sentence repeated ${occurrences.length} times`,
          why: "Repeating the same claim across multiple sections adds length without giving users new information.",
          suggestion: "State the point once where the user makes a decision and remove or tailor the repeated copy.",
          mustPreserve: "Keep the statement on the primary page or step where the user needs it.",
          certainty: "review_first",
          related: occurrences.slice(1, 5).map((o) => ({ path: o.path, startLine: o.startLine }))
        })
      );
      break;
    }
  }
  for (const seg of contentSegs) {
    if (seg.isHeading) continue;
    for (const sentence of seg.text.split(/(?<=[.!?])\s+/)) {
      const words = sentence.trim().split(/\s+/).filter(Boolean);
      if (words.length > 40) {
        evidence.push(
          makeCopyEvidence({
            toolName: "copywriting-audit",
            toolVersion: "4.0.0",
            ruleId: "copy-difficult-language",
            commitSha,
            seg: { ...seg, text: sentence.trim() },
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            title: `Dense ${words.length}-word sentence is hard to scan on screen`,
            why: "Long multi-clause sentences force users to re-read instructions before acting.",
            suggestion: "Split the sentence into two short, active sentences or a 2-3 item list.",
            mustPreserve: "Keep every factual condition, price, or instruction intact.",
            certainty: "review_first"
          })
        );
        break;
      }
    }
  }
  return {
    scannerRun: {
      tool: "copywriting-audit",
      version: "4.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length
    },
    evidence
  };
}

// src/engine/scanners/product-journeys.js
var PAGE_FILE_RE = /^(?:public\/(?:.*\/)?index\.html?|src\/pages\/(?!api\/).*\.(?:astro|html?|tsx?|jsx?|mdx?)|app\/(?:.*\/)?page\.(?:tsx?|jsx?|js|ts)|pages\/(?!api\/|_app|_document).*\.(?:tsx?|jsx?|astro|vue)|src\/routes\/(?:.*\/)?\+page\.(?:svelte|ts|js))$/i;
var SAFEGUARD_ROUTE_RE = /\/(?:login|signin|sign-in|signup|sign-up|register|auth|mfa|passkey|verify|consent|privacy|terms|legal|checkout|payment|billing|subscribe|confirm-delete|delete-account)/i;
var COMPLETION_ROUTE_RE = /\/(?:thanks|thank-you|success|complete|confirmed|done|receipt|confirmation|summary)/i;
var DESTRUCTIVE_RE = /\b(?:delete|remove|destroy|revoke|cancel|terminate|erase|purge|deactivate)\b/i;
function safeJson2(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function fileToRoute(path) {
  let route = path.replace(/^public\//i, "/").replace(/^src\/pages\//i, "/").replace(/^src\/routes\//i, "/").replace(/^app\//i, "/").replace(/^pages\//i, "/");
  route = route.replace(/\/\+page\.[^.]+$/i, "").replace(/\/page\.[^.]+$/i, "").replace(/\/index\.[^.]+$/i, "").replace(/\.[^.]+$/i, "");
  if (!route || route === "/index") return "/";
  return route.startsWith("/") ? route : `/${route}`;
}
function normalizeRouteTarget(href, currentRoute) {
  if (!href || typeof href !== "string") return null;
  const clean = href.split("#")[0].split("?")[0].trim();
  if (!clean || clean.startsWith("http://") || clean.startsWith("https://") || clean.startsWith("mailto:") || clean.startsWith("tel:") || clean.startsWith("javascript:")) {
    return null;
  }
  if (clean.startsWith("/")) {
    const trimmed = clean.replace(/\/+$/, "") || "/";
    return trimmed;
  }
  const base = currentRoute === "/" ? "" : currentRoute.replace(/\/[^/]*$/, "");
  const resolved = `${base}/${clean}`.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  return resolved;
}
function extractVisibleWords(text) {
  const stripped = text.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return stripped ? stripped.split(/\s+/).filter(Boolean) : [];
}
function extractPageDetails(path, text) {
  const route = fileToRoute(path);
  const isRedirectStub = /<meta[^>]+http-equiv=["']refresh["']/i.test(text);
  const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() : route;
  const headings = [...text.matchAll(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean);
  const bodyOnly = text.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, " ").replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, " ").replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ");
  const hasSharedLayout = /<(?:header|nav|footer)\b/i.test(text) || /\b(?:Layout|BaseLayout|Shell|PageLayout|SiteHeader|Navbar)\b/.test(text);
  const navTargets = /* @__PURE__ */ new Set();
  for (const m of text.matchAll(/<(?:a|Link)\b[^>]*\b(?:href|to)\s*=\s*["']([^"']+)["']/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    if (t && t !== route) navTargets.add(t);
  }
  const flowTargets = [];
  for (const m of bodyOnly.matchAll(/<(?:a|Link)\b[^>]*\b(?:href|to)\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:a|Link)>/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    const label = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (t && t !== route) flowTargets.push({ target: t, label, kind: "cta" });
  }
  for (const m of text.matchAll(/<form\b[^>]*\baction\s*=\s*["']([^"']+)["']/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    if (t && t !== route) flowTargets.push({ target: t, label: "form submit", kind: "form" });
  }
  for (const m of text.matchAll(/\b(?:navigate|router\.push|redirect|window\.location\.href\s*=)\s*\(?\s*["']([^"']+)["']/gi)) {
    const t = normalizeRouteTarget(m[1], route);
    if (t && t !== route) flowTargets.push({ target: t, label: "redirect", kind: "redirect" });
  }
  if (isRedirectStub) {
    const metaTarget = text.match(/content\s*=\s*["'][^"']*url=([^"'\s>]+)/i);
    const t = metaTarget ? normalizeRouteTarget(metaTarget[1], route) : null;
    if (t && t !== route) flowTargets.push({ target: t, label: "meta redirect", kind: "redirect" });
  }
  const formFields = [];
  for (const m of text.matchAll(/<(?:input|select|textarea)\b([^>]*)>/gi)) {
    const attrs = m[1];
    const typeMatch = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i);
    const type = (typeMatch ? typeMatch[1] : "text").toLowerCase();
    if (type === "hidden" || type === "submit" || type === "button") continue;
    const nameMatch = attrs.match(/\b(?:name|id|autoComplete|placeholder)\s*=\s*["']([^"']+)["']/i);
    if (nameMatch) formFields.push(nameMatch[1].toLowerCase().replace(/[^a-z0-9]/g, ""));
  }
  const ctaLabels = [...bodyOnly.matchAll(/<(?:button|a|Link)\b[^>]*>([\s\S]*?)<\/(?:button|a|Link)>/gi)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()).filter((l) => l.length > 0 && l.length < 60);
  const isSafeguard = SAFEGUARD_ROUTE_RE.test(route) || formFields.some((f) => /password|otp|token|consent|agree|card|cvv/i.test(f)) || /\b(?:consent|privacy policy|terms of service|payment|billing|two-factor|verify your email)\b/i.test(bodyOnly) || DESTRUCTIVE_RE.test(title) && /confirm/i.test(bodyOnly);
  const isCompletion = COMPLETION_ROUTE_RE.test(route);
  const words = extractVisibleWords(bodyOnly);
  return {
    id: route,
    path,
    route,
    title,
    isRedirectStub,
    isSafeguard,
    isCompletion,
    hasSharedLayout,
    hasForm: /<form\b/i.test(text) || formFields.length > 0,
    formFields: [...new Set(formFields)],
    headings,
    ctaLabels,
    navTargets: [...navTargets],
    flowTargets,
    wordCount: words.length,
    isSettings: /\/(?:settings|preferences|options|config)\b/i.test(route)
  };
}
function buildResponsibilities(tree, profile) {
  const paths = Array.isArray(tree?.paths) ? tree.paths : [];
  const files = tree?.files || {};
  const pkg = typeof files["package.json"] === "string" ? safeJson2(files["package.json"]) : null;
  const allDeps = { ...pkg?.dependencies || {}, ...pkg?.devDependencies || {} };
  const pyDeps = `${files["requirements.txt"] || ""}
${files["pyproject.toml"] || ""}`.toLowerCase();
  const buckets = [];
  const uiFiles = paths.filter((p) => /\.(?:html?|astro|jsx|tsx|vue|svelte|css)$/i.test(p) && profile.fileRoles[p] !== "test" && profile.fileRoles[p] !== "fixture");
  const apiFiles = paths.filter((p) => profile.fileRoles[p] === "framework-entrypoint" || /(?:^|\/)(?:api|routes|controllers|handlers|server)\//i.test(p));
  const authFiles = paths.filter((p) => /(?:auth|login|session|rbac|permission|token|oauth|passkey|middleware)/i.test(p) && profile.fileRoles[p] !== "test");
  const dataFiles = paths.filter((p) => /(?:db|database|sqlite|prisma|supabase|mongo|schema|models?|store|migrations?)/i.test(p) && profile.fileRoles[p] !== "test");
  const payFiles = paths.filter((p) => /(?:stripe|checkout|billing|payment|invoice|webhook)/i.test(p) && profile.fileRoles[p] !== "test");
  const testFiles = paths.filter((p) => profile.fileRoles[p] === "test");
  const countLabel = (n, singular, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;
  if (uiFiles.length > 0) {
    buckets.push({ id: "ui", label: "Screens & Pages", detail: countLabel(uiFiles.length, "interface file"), fileCount: uiFiles.length });
  } else if (profile.applicationType === "cli-application") {
    buckets.push({ id: "cli", label: "Command Interface", detail: "Terminal commands & prompts", fileCount: paths.filter((p) => /\.py$/i.test(p)).length });
  }
  if (authFiles.length > 0) {
    buckets.push({ id: "auth", label: "Accounts & Access", detail: countLabel(authFiles.length, "access control file"), fileCount: authFiles.length });
  }
  if (apiFiles.length > 0 || profile.applicationType === "api-service") {
    const apiCount = Math.max(apiFiles.length, 1);
    buckets.push({ id: "api", label: "Server & API Logic", detail: countLabel(apiCount, "request handler"), fileCount: apiCount });
  }
  if (dataFiles.length > 0 || /sqlite|prisma|supabase|mongoose|sqlalchemy/i.test(pyDeps + Object.keys(allDeps).join(" "))) {
    const dataCount = Math.max(dataFiles.length, 1);
    buckets.push({ id: "data", label: "Data Storage", detail: countLabel(dataCount, "data/store module"), fileCount: dataCount });
  }
  if (payFiles.length > 0 || allDeps.stripe) {
    const payCount = Math.max(payFiles.length, 1);
    buckets.push({ id: "payments", label: "Payments & Billing", detail: countLabel(payCount, "billing module"), fileCount: payCount });
  }
  if (testFiles.length > 0) {
    buckets.push({ id: "tests", label: "Automated Checks", detail: countLabel(testFiles.length, "test file"), fileCount: testFiles.length });
  }
  const edges = [];
  const has = (id) => buckets.some((b) => b.id === id);
  if (has("ui") && has("auth")) edges.push(["ui", "auth"]);
  if (has("ui") && has("api")) edges.push(["ui", "api"]);
  if (has("ui") && has("payments")) edges.push(["ui", "payments"]);
  if (has("cli") && has("data")) edges.push(["cli", "data"]);
  if (has("api") && has("data")) edges.push(["api", "data"]);
  if (has("auth") && has("data")) edges.push(["auth", "data"]);
  if (has("payments") && has("api")) edges.push(["payments", "api"]);
  return { nodes: buckets.slice(0, 6), edges };
}
function buildCandidatePurpose({ tree, profile, pages }) {
  const files = tree?.files || {};
  const readme = String(files["README.md"] || files["readme.md"] || "");
  const pkg = typeof files["package.json"] === "string" ? safeJson2(files["package.json"]) : null;
  const desc = pkg && typeof pkg.description === "string" ? pkg.description.trim() : "";
  const headingDesc = readme.split(/\r?\n/).map((l) => l.trim()).find(
    (l) => l.length > 20 && l.length < 180 && !l.startsWith("#") && !l.startsWith("!") && !l.startsWith("[") && !l.startsWith("```") && !l.startsWith("<") && !l.startsWith("|") && !l.startsWith("---") && !/<[a-z]+[\s>]/i.test(l)
  );
  const sources = [];
  if (readme) sources.push("README.md");
  if (desc) sources.push("package.json");
  if (pages.length > 0) sources.push(`${pages.length} discovered page routes`);
  let summary;
  if (profile.applicationType === "civic-governance-app") {
    summary = "Members can review proposals, read published policies, manage membership details, and take part in branch decisions.";
  } else if (desc && desc.length > 15 && !/free browser-only risk scan/i.test(desc)) {
    summary = desc.endsWith(".") ? desc : `${desc}.`;
  } else if (headingDesc) {
    summary = headingDesc.endsWith(".") ? headingDesc : `${headingDesc}.`;
  } else if (pages.length > 0) {
    const names = pages.slice(0, 4).map((p) => p.title || p.route).join(", ");
    summary = `This web application exposes ${pages.length} discoverable user pages (${names}).`;
  } else if (profile.applicationType === "cli-application") {
    summary = "Users run this tool from a terminal command line to perform tasks and view results.";
  } else if (profile.applicationType === "developer-library-cli") {
    summary = "Developers import this library or CLI toolkit into other Python or JavaScript projects.";
  } else if (profile.applicationType === "api-service") {
    summary = "This backend service handles incoming requests and returns structured data to client apps.";
  } else {
    summary = "This software provides interactive screens and background logic in the supplied repository.";
  }
  return { summary, evidenceSources: sources };
}
function runProductJourneysAnalysis({ tree, profile, commitSha = "default-branch" }) {
  const started = Date.now();
  const files = tree && tree.files || {};
  const paths = Object.keys(files).filter((p) => typeof files[p] === "string");
  const pagePaths = paths.filter((p) => {
    const role = profile?.fileRoles?.[p] || "production";
    if (role !== "production" && role !== "framework-entrypoint") return false;
    return PAGE_FILE_RE.test(p);
  }).sort();
  const pages = pagePaths.map((p) => extractPageDetails(p, files[p]));
  const pageByRoute = new Map(pages.map((p) => [p.route, p]));
  if (pages.length === 0) {
    for (const p of paths) {
      if (profile?.fileRoles?.[p] !== "production" || !/\.(?:jsx|tsx|js|ts)$/i.test(p)) continue;
      const text = files[p];
      for (const m of text.matchAll(/<Route\b[^>]*\bpath\s*=\s*["']([^"']+)["']/gi)) {
        const route = normalizeRouteTarget(m[1], "/");
        if (route && !pageByRoute.has(route)) {
          const synthetic = extractPageDetails(p, text);
          synthetic.id = route;
          synthetic.route = route;
          synthetic.title = route === "/" ? "Home" : route.slice(1);
          synthetic.isSafeguard = SAFEGUARD_ROUTE_RE.test(route);
          synthetic.isCompletion = COMPLETION_ROUTE_RE.test(route);
          pages.push(synthetic);
          pageByRoute.set(route, synthetic);
        }
      }
    }
  }
  const inboundCount = new Map(pages.map((p) => [p.route, 0]));
  const flowEdges = [];
  const allEdges = [];
  for (const page of pages) {
    for (const target of page.navTargets) {
      if (pageByRoute.has(target)) {
        inboundCount.set(target, (inboundCount.get(target) || 0) + 1);
        allEdges.push({ from: page.route, to: target, kind: "nav" });
      }
    }
    for (const edge of page.flowTargets) {
      if (pageByRoute.has(edge.target)) {
        inboundCount.set(edge.target, (inboundCount.get(edge.target) || 0) + 1);
        flowEdges.push({ from: page.route, to: edge.target, kind: edge.kind, label: edge.label });
        allEdges.push({ from: page.route, to: edge.target, kind: edge.kind, label: edge.label });
      }
    }
  }
  const evidence = [];
  const flaggedRoutes = /* @__PURE__ */ new Set();
  for (const page of pages) {
    if (page.isRedirectStub || page.isSafeguard || page.isCompletion || page.hasForm) continue;
    if (page.route === "/" || page.route === "/index") continue;
    const inCount = inboundCount.get(page.route) || 0;
    const uniqueFlowTargets = [...new Set(page.flowTargets.map((e) => e.target).filter((t) => pageByRoute.has(t)))];
    if (inCount >= 1 && uniqueFlowTargets.length === 1 && page.wordCount < 140 && page.ctaLabels.length <= 2) {
      flaggedRoutes.add(page.route);
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-unnecessary-intermediate",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "medium",
          confidence: "medium",
          title: `Intermediate screen "${page.title}" adds an extra click before ${uniqueFlowTargets[0]}`,
          summary: `Page ${page.route} (${page.path}) collects no form inputs, displays no required disclosure, and forwards users to ${uniqueFlowTargets[0]}.`,
          evidence: {
            deletion: `Send users directly to ${uniqueFlowTargets[0]} or merge the brief message into that destination page.`,
            consequence: "Extra transition screens increase drop-off without adding user value.",
            recommendedAction: `Route links directly to ${uniqueFlowTargets[0]} and remove the intermediate step if no legal or consent gate is required.`,
            verificationCriteria: ["Verify existing navigation links and redirects reach the destination directly without dead links."],
            journey: { nodes: [page.route, uniqueFlowTargets[0]], proposedPath: [uniqueFlowTargets[0]] }
          }
        })
      );
    }
  }
  for (const edge of flowEdges) {
    const fromPage = pageByRoute.get(edge.from);
    const toPage = pageByRoute.get(edge.to);
    if (!fromPage || !toPage) continue;
    if (!fromPage.hasForm || !toPage.hasForm) continue;
    if (fromPage.isSafeguard && toPage.isSafeguard) continue;
    const shared = fromPage.formFields.filter((f) => toPage.formFields.includes(f) && !/csrf|token/i.test(f));
    if (shared.length >= 2) {
      flaggedRoutes.add(toPage.route);
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-repeated-info-request",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: toPage.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "medium",
          confidence: "high",
          title: `Users are asked for the same fields twice (${shared.slice(0, 3).join(", ")})`,
          summary: `${fromPage.route} and ${toPage.route} both collect [${shared.join(", ")}] in sequence.`,
          evidence: {
            deletion: `Carry [${shared.join(", ")}] forward from ${fromPage.route} or combine both steps into one form.`,
            consequence: "Re-typing the same details frustrates users and increases form abandonment.",
            recommendedAction: `Pre-fill or remove duplicate fields (${shared.join(", ")}) on ${toPage.route}.`,
            verificationCriteria: ["Complete the full flow end-to-end and verify submitted data reaches the backend once."],
            related: [{ path: fromPage.path }],
            journey: { nodes: [fromPage.route, toPage.route] }
          }
        })
      );
    }
  }
  for (let i = 0; i < pages.length; i++) {
    for (let j = i + 1; j < pages.length; j++) {
      const a = pages[i];
      const b = pages[j];
      if (a.isRedirectStub || b.isRedirectStub || a.isSafeguard || b.isSafeguard) continue;
      const setA = /* @__PURE__ */ new Set([...a.headings, ...a.formFields]);
      const setB = /* @__PURE__ */ new Set([...b.headings, ...b.formFields]);
      if (setA.size < 2 || setB.size < 2) continue;
      const inter = [...setA].filter((x) => setB.has(x)).length;
      const union = (/* @__PURE__ */ new Set([...setA, ...setB])).size;
      if (union > 0 && inter / union >= 0.7) {
        flaggedRoutes.add(b.route);
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-overlapping-pages",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: b.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            confidence: "medium",
            title: `Pages ${a.route} and ${b.route} duplicate the same fields and headings`,
            summary: `${a.path} and ${b.path} share ${inter} of ${union} headings and form fields.`,
            evidence: {
              deletion: `Merge ${a.route} and ${b.route} into one screen unless each serves a distinct audience or permission level.`,
              consequence: "Duplicate pages confuse users about where to start and double maintenance effort.",
              recommendedAction: `Compare callers of ${a.route} and ${b.route}; consolidate into one canonical route and redirect the other if needed.`,
              verificationCriteria: ["Both navigation paths reach the single consolidated screen cleanly."],
              related: [{ path: a.path }]
            }
          })
        );
        break;
      }
    }
  }
  for (const page of pages) {
    const byTarget = /* @__PURE__ */ new Map();
    for (const edge of page.flowTargets) {
      if (edge.kind !== "cta") continue;
      const labels = byTarget.get(edge.target) || /* @__PURE__ */ new Set();
      if (edge.label) labels.add(edge.label);
      byTarget.set(edge.target, labels);
    }
    for (const [target, labels] of byTarget) {
      if (target === "/") continue;
      if (labels.size >= 3) {
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-competing-actions",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: page.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "low",
            confidence: "medium",
            title: `${labels.size} competing links on ${page.route} lead to the same destination`,
            summary: `${page.path} displays ${labels.size} differently labelled links (${[...labels].slice(0, 3).join(", ")}) all pointing to ${target}.`,
            evidence: {
              deletion: `Keep one clear primary link to ${target} per task block and remove redundant duplicates.`,
              consequence: "Competing buttons make users pause to wonder if different labels lead to different outcomes.",
              recommendedAction: `Standardise the wording and keep a single clear call to action to ${target}.`,
              verificationCriteria: ["Inspect the page to verify the single primary action remains easy to find."]
            }
          })
        );
        break;
      }
    }
  }
  if (pages.length >= 3 && allEdges.length >= 1) {
    for (const page of pages) {
      if (page.isRedirectStub || page.isSafeguard || page.isCompletion) continue;
      if (page.route === "/" || /\/(?:401|403|404|500|502|503|error|not-found|forbidden|unauthorized)\b/i.test(page.route)) continue;
      const inCount = inboundCount.get(page.route) || 0;
      if (inCount === 0 && !/\[.*\]/.test(page.route)) {
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-unreachable-feature",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: page.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "low",
            confidence: "medium",
            title: `Page ${page.route} has no discoverable inbound link`,
            summary: `Static route analysis found no link or redirect pointing to ${page.route} (${page.path}).`,
            evidence: {
              consequence: "Users may never discover this screen unless it is an intentional direct link or dynamic route.",
              recommendedAction: `Check whether ${page.route} is linked dynamically or from navigation. Add a menu link or remove the unused page.`,
              verificationCriteria: ["Confirm how users reach this page in the running app."]
            }
          })
        );
      }
      const outCount = page.navTargets.length + page.flowTargets.length;
      if (outCount === 0 && !page.hasSharedLayout && !page.hasForm) {
        flaggedRoutes.add(page.route);
        evidence.push(
          makeEvidenceItem({
            tool: { name: "product-journeys", version: "4.0.0" },
            ruleId: "journey-dead-end",
            dimension: DIMENSIONS.PRODUCT_JOURNEYS,
            commitSha,
            path: page.path,
            startLine: 1,
            fileRole: "production",
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: `Page ${page.route} ends with no navigation or next step`,
            summary: `${page.path} has no outgoing links, forms, or shared navigation header/footer.`,
            evidence: {
              consequence: "Visitors who land on this screen can get stuck with only the browser Back button.",
              recommendedAction: "Wrap the page in the shared site layout or add a clear link back to the main workflow.",
              verificationCriteria: ["Confirm the rendered page provides navigation back to home or the next step."]
            }
          })
        );
      }
    }
  }
  for (const e1 of flowEdges) {
    const rev = flowEdges.find((e2) => e2.from === e1.to && e2.to === e1.from);
    if (rev && e1.from < e1.to && (e1.kind !== "cta" || rev.kind !== "cta")) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-circular-navigation",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: pageByRoute.get(e1.from)?.path || e1.from,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          confidence: "medium",
          title: `Circular flow between ${e1.from} and ${e1.to}`,
          summary: `Body flow actions or redirects point back and forth between ${e1.from} and ${e1.to}.`,
          evidence: {
            consequence: "Users can loop between two screens without reaching completion.",
            recommendedAction: `Verify that ${e1.from} and ${e1.to} have a clear forward completion path rather than looping.`,
            verificationCriteria: ["Walk the flow from entry to completion and confirm no unexpected redirect loop occurs."]
          }
        })
      );
      break;
    }
  }
  for (const page of pages) {
    if (page.isSettings && page.formFields.length > 12) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-redundant-settings",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "medium",
          title: `Settings page ${page.route} exposes ${page.formFields.length} separate inputs`,
          summary: `${page.path} presents ${page.formFields.length} distinct configuration controls on one screen.`,
          evidence: {
            deletion: "Remove options that do not meaningfully change user outcomes, or group essential controls cleanly.",
            consequence: "Too many switches overwhelm users and create edge-case combinations to maintain.",
            recommendedAction: "Review each setting with the deletion test: keep only options users actively need to change.",
            verificationCriteria: ["Confirm removing unused options preserves safe default behaviour."]
          }
        })
      );
    }
    if (!page.isSafeguard && !DESTRUCTIVE_RE.test(files[page.path]) && /confirm\s*\(\s*["'](?:are you sure|proceed|continue|view|save|export)/i.test(files[page.path])) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-unnecessary-confirmation",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "medium",
          title: `Confirmation prompt on reversible action in ${page.route}`,
          summary: `${page.path} prompts for confirmation on a non-destructive action.`,
          evidence: {
            deletion: "Perform reversible actions immediately with clear feedback instead of interrupting with a confirmation modal.",
            consequence: "Unnecessary confirmation prompts slow routine tasks and train users to click through warnings.",
            recommendedAction: "Remove confirmation prompts on safe reversible steps; keep confirmations strictly for destructive or billing actions.",
            verificationCriteria: ["Verify reversible actions complete in one click while destructive actions retain safeguards."]
          }
        })
      );
    }
    if (!page.isSafeguard && page.hasForm && page.formFields.length <= 2 && page.wordCount > 250) {
      evidence.push(
        makeEvidenceItem({
          tool: { name: "product-journeys", version: "4.0.0" },
          ruleId: "journey-verbose-task-wrapper",
          dimension: DIMENSIONS.PRODUCT_JOURNEYS,
          commitSha,
          path: page.path,
          startLine: 1,
          fileRole: "production",
          classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
          severity: "low",
          confidence: "medium",
          title: `Simple ${page.formFields.length}-field task on ${page.route} is surrounded by ${page.wordCount} words`,
          summary: `${page.path} wraps a simple 1-2 field form in more than 250 words of surrounding copy.`,
          evidence: {
            deletion: "Trim surrounding prose to 1-2 short sentences that tell users what they need to enter and what happens next.",
            consequence: "Long explanations push the form down the screen and obscure the main action.",
            recommendedAction: `Shorten explanatory copy around the form on ${page.route} while keeping required disclosures.`,
            verificationCriteria: ["Verify required terms, consent, or privacy notices remain visible."]
          }
        })
      );
    }
  }
  let existingVsProposed = null;
  if (pages.length >= 2 && flowEdges.length >= 1) {
    const startNode = pages.find((p) => p.route === "/" || (inboundCount.get(p.route) || 0) === 0) || pages[0];
    const currentPath = [startNode.route];
    const seen = /* @__PURE__ */ new Set([startNode.route]);
    let cursor = startNode.route;
    while (currentPath.length < 6) {
      const next = flowEdges.find((e) => e.from === cursor && !seen.has(e.to));
      if (!next) break;
      currentPath.push(next.to);
      seen.add(next.to);
      cursor = next.to;
    }
    const simplified = currentPath.filter((r) => !flaggedRoutes.has(r) || r === currentPath[0] || r === currentPath.at(-1));
    if (currentPath.length >= 3 && simplified.length < currentPath.length) {
      existingVsProposed = {
        current: currentPath,
        proposed: simplified,
        note: "Proposed journey removes redundant intermediate or duplicate steps while keeping safeguards intact."
      };
    }
  }
  const responsibilities = buildResponsibilities(tree, profile);
  const candidatePurpose = buildCandidatePurpose({ tree, profile, pages });
  const tasks = pages.filter((p) => !p.isRedirectStub).slice(0, 8).map((p) => ({ name: p.title || p.route, entryRoute: p.route, evidencePath: p.path, isSafeguard: p.isSafeguard }));
  const journeyConfidence = pages.length >= 2 && allEdges.length >= 1 ? "medium" : "low";
  const productModel = {
    candidatePurpose,
    responsibilities,
    tasks,
    journeyGraph: {
      nodes: pages.slice(0, 16).map((p) => ({
        id: p.route,
        label: p.title && p.title.length <= 28 ? p.title : p.route,
        route: p.route,
        path: p.path,
        isSafeguard: p.isSafeguard,
        isCompletion: p.isCompletion,
        isFlagged: flaggedRoutes.has(p.route),
        hasForm: p.hasForm
      })),
      edges: allEdges.slice(0, 24),
      existingVsProposed,
      confidence: journeyConfidence,
      limitations: journeyConfidence === "low" ? "Routes or client-side navigation could not be fully mapped from static files alone; verify journeys in the running application." : "Journey graph reflects static routes, links, forms, and redirects in source files rather than live user session telemetry."
    }
  };
  return {
    scannerRun: {
      tool: "product-journeys",
      version: "4.0.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - started,
      findingsCount: evidence.length
    },
    evidence,
    productModel
  };
}

// src/report/architecture.js
var JS_TS_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
var TEST_PATH3 = /(^|\/)(?:__tests__|tests?|spec|fixtures)\/|\.(?:test|spec)\.[^./]+$|(^|\/)(?:test_[^/]+\.py|[^/]*_test\.(?:py|go|rb|rs))$/i;
var BUILD_SEGMENTS3 = /* @__PURE__ */ new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  "coverage",
  "vendor",
  ".cloudflare",
  ".wrangler",
  ".vercel",
  ".netlify",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".turbo"
]);
var EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
function isAnalysableSource(path) {
  if (!JS_TS_EXT.test(path)) return false;
  if (TEST_PATH3.test(path)) return false;
  const segments = path.toLowerCase().split("/");
  return !segments.some((seg) => BUILD_SEGMENTS3.has(seg));
}
function isTestFile(path) {
  return JS_TS_EXT.test(path) && TEST_PATH3.test(path);
}
function lineCount(text) {
  if (!text) return 0;
  const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
  return normalized ? normalized.split("\n").length : 0;
}
function nonBlankLineCount(text) {
  if (!text) return 0;
  return text.split("\n").filter((line) => line.trim() !== "").length;
}
function dirname2(path) {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}
function normalizePath(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}
function resolveImport(fromPath, specifier, pathSet) {
  if (!specifier || !specifier.startsWith(".")) return null;
  const baseDir = dirname2(fromPath);
  const raw = normalizePath(baseDir ? `${baseDir}/${specifier}` : specifier);
  const candidates = [raw];
  const strippedJs = raw.replace(/\.(?:mjs|cjs|jsx|js)$/i, "");
  if (strippedJs !== raw) {
    for (const ext of EXTENSIONS) candidates.push(`${strippedJs}${ext}`);
  }
  for (const ext of EXTENSIONS) candidates.push(`${raw}${ext}`);
  for (const ext of EXTENSIONS) candidates.push(`${raw}/index${ext}`);
  for (const candidate of candidates) {
    if (pathSet.has(candidate)) return candidate;
  }
  return null;
}
function extractSpecifiers(text) {
  const specs = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}
function countExports(text) {
  const esm = (text.match(/\bexport\s+(?:default|async|function|const|let|var|class|type|interface|\{|\*)/g) || []).length;
  const cjs = (text.match(/\b(?:module\.exports|exports\.[A-Za-z0-9_$]+)\s*=/g) || []).length;
  return esm + cjs;
}
function baseSlug(path) {
  const file = path.split("/").pop() || "";
  return file.replace(/\.(?:test|spec)\.[^.]+$/i, "").replace(/\.[^.]+$/, "").toLowerCase();
}
function detectCycles(nodes, importsMap, maxCycles = 5) {
  const sorted = [...nodes].sort();
  const state = /* @__PURE__ */ new Map();
  const stack = [];
  const seenKeys = /* @__PURE__ */ new Set();
  const cycles = [];
  function canonicalCycle(rawCycle) {
    const body = rawCycle.slice(0, -1);
    let minIndex = 0;
    for (let i = 1; i < body.length; i++) {
      if (body[i] < body[minIndex]) minIndex = i;
    }
    const rotated = [...body.slice(minIndex), ...body.slice(0, minIndex)];
    return rotated.join(" -> ");
  }
  function dfs(node) {
    if (cycles.length >= maxCycles) return;
    state.set(node, 1);
    stack.push(node);
    const neighbors = [...importsMap.get(node) || []].sort();
    for (const next of neighbors) {
      if (cycles.length >= maxCycles) break;
      const st = state.get(next);
      if (st === 1) {
        const start = stack.indexOf(next);
        if (start !== -1) {
          const chain = [...stack.slice(start), next];
          const key = canonicalCycle(chain);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            cycles.push({ chain });
          }
        }
      } else if (!st) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }
  for (const node of sorted) {
    if (cycles.length >= maxCycles) break;
    if (!state.get(node)) dfs(node);
  }
  return cycles;
}
var SEAM_PATTERNS = [
  { kind: "Direct HTTP calls (fetch)", re: /\bfetch\s*\(/ },
  { kind: "Direct process.env reads", re: /\bprocess\.env\.[A-Z0-9_]+/ },
  { kind: "Direct SDK or DB client calls", re: /\b(?:new\s+Stripe\s*\(|createClient\s*\(|prisma\.[a-zA-Z0-9_]+|supabase\.[a-zA-Z0-9_]+)/ }
];
var ADAPTER_NAME = /(?:^|\/)(?:adapters?|clients?|gateways?|repositories|repos|store|storage|db|config|env|services?|api|lib\/(?:stripe|supabase|prisma|db|http))[^/]*$/i;
var SURFACE_NAME = /(?:^|\/)(?:app|pages|routes|components|views|screens|ui|handlers|controllers)\//i;
function analyseArchitecture(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = tree && tree.files || {};
  const pathSet = new Set(paths);
  const sourceFiles = paths.filter((p) => isAnalysableSource(p) && typeof files[p] === "string").sort();
  const testFiles = paths.filter((p) => isTestFile(p) && typeof files[p] === "string").sort();
  const importsMap = /* @__PURE__ */ new Map();
  const importedByMap = /* @__PURE__ */ new Map();
  for (const path of sourceFiles) {
    importsMap.set(path, /* @__PURE__ */ new Set());
    importedByMap.set(path, /* @__PURE__ */ new Set());
  }
  let internalEdges = 0;
  for (const path of sourceFiles) {
    const specs = extractSpecifiers(files[path]);
    for (const spec of specs) {
      const target = resolveImport(path, spec, pathSet);
      if (target && target !== path && importsMap.has(target)) {
        if (!importsMap.get(path).has(target)) {
          importsMap.get(path).add(target);
          importedByMap.get(target).add(path);
          internalEdges++;
        }
      }
    }
  }
  const testedTargets = /* @__PURE__ */ new Set();
  const testBasenames = new Set(testFiles.map(baseSlug));
  for (const tPath of testFiles) {
    for (const spec of extractSpecifiers(files[tPath])) {
      const resolved = resolveImport(tPath, spec, pathSet);
      if (resolved) testedTargets.add(resolved);
    }
  }
  const hasTestFor = (path) => testedTargets.has(path) || testBasenames.has(baseSlug(path));
  const hotspots = sourceFiles.map((path) => {
    const importers = [...importedByMap.get(path)].sort();
    return {
      path,
      importedByCount: importers.length,
      importers: importers.slice(0, 5),
      lines: lineCount(files[path]),
      hasTest: hasTestFor(path)
    };
  }).filter((item) => item.importedByCount >= 3).sort((a, b) => b.importedByCount - a.importedByCount || (a.path < b.path ? -1 : 1)).slice(0, 6);
  const cycles = detectCycles(sourceFiles, importsMap, 5);
  const shallowModules = sourceFiles.filter((path) => {
    const base = path.split("/").pop() || "";
    if (/^(?:index|main|app|server|worker)\./i.test(base) && path.split("/").length <= 2) return false;
    const text = files[path];
    const nonBlank = nonBlankLineCount(text);
    if (nonBlank === 0 || nonBlank > 35) return false;
    const localImports = [...importsMap.get(path)];
    if (localImports.length === 0 || localImports.length > 2) return false;
    const exports = countExports(text);
    const reexports = /\bexport\s+(?:\*|\{[^}]+\})\s+from\s+['"]\./.test(text);
    return reexports || exports > 0 && nonBlank <= 18;
  }).map((path) => ({
    path,
    lines: nonBlankLineCount(files[path]),
    reexportsFrom: [...importsMap.get(path)].sort(),
    importedByCount: importedByMap.get(path).size
  })).slice(0, 6);
  const largeModules = sourceFiles.map((path) => ({
    path,
    lines: lineCount(files[path]),
    importCount: importsMap.get(path).size,
    exportCount: countExports(files[path]),
    hasTest: hasTestFor(path)
  })).filter((item) => item.lines >= 400).sort((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1)).slice(0, 8);
  const seamLeaks = [];
  for (const pattern of SEAM_PATTERNS) {
    const matching = sourceFiles.filter((path) => {
      if (ADAPTER_NAME.test(path)) return false;
      return pattern.re.test(files[path]);
    });
    const surfaceCount = matching.filter((path) => SURFACE_NAME.test(path)).length;
    if (matching.length >= 3 || surfaceCount >= 2 && matching.length >= 2) {
      seamLeaks.push({
        kind: pattern.kind,
        files: matching.slice(0, 6),
        totalFiles: matching.length
      });
    }
  }
  const deepeningCandidates = [];
  if (cycles.length > 0) {
    const first = cycles[0].chain;
    deepeningCandidates.push({
      id: "break-cycles",
      title: "Break circular module dependencies",
      strength: "Strong",
      files: [...new Set(first)],
      problem: `${cycles.length} circular import chain${cycles.length === 1 ? "" : "s"} found (for example ${first.join(" -> ")}). Circular dependencies couple modules across their seams and make isolated testing difficult.`,
      proposal: "Extract the shared types or pure rules into a lower-level leaf module so both callers import downward without a cycle.",
      testSurface: "Test the extracted leaf module directly through its pure interface, then verify both callers.",
      limitation: "Static import scan only; dynamic runtime dispatch or lazy imports may make a cycle harmless in execution."
    });
  }
  const untestedHotspots = hotspots.filter((h) => !h.hasTest);
  if (untestedHotspots.length > 0) {
    const top = untestedHotspots[0];
    deepeningCandidates.push({
      id: "pin-hotspot-interface",
      title: `Add interface tests around high-fan-in module ${top.path}`,
      strength: "Strong",
      files: untestedHotspots.slice(0, 4).map((h) => h.path),
      problem: `${top.path} is imported by ${top.importedByCount} modules and has no matching test file. A regression at this seam breaks ${top.importedByCount} callers at once.`,
      proposal: "Pin the module interface with behaviour tests before refactoring callers. Keep assertions on inputs and outputs rather than internal helpers.",
      testSurface: `Call the public exports of ${top.path} directly with realistic edge-case inputs.`,
      limitation: "Test association checks import links and filename conventions; indirect integration tests may still cover this module."
    });
  }
  for (const leak of seamLeaks) {
    deepeningCandidates.push({
      id: `isolate-seam-${seamLeaks.indexOf(leak) + 1}`,
      title: `Isolate ${leak.kind.toLowerCase()} behind one adapter seam`,
      strength: "Strong",
      files: leak.files,
      problem: `${leak.kind} appears directly in ${leak.totalFiles} non-adapter modules. Configuration, retries and error handling are spread across callers instead of having locality in one module.`,
      proposal: "Introduce one adapter module at a clean seam that hides the transport or environment lookup behind a small domain interface.",
      testSurface: "Test business callers with an in-memory adapter at the seam, and test the real adapter once in isolation.",
      limitation: "Pattern match on syntax; small scripts or intentionally standalone route files may not benefit from an adapter."
    });
  }
  for (const big of largeModules.slice(0, 2)) {
    deepeningCandidates.push({
      id: `split-large-${big.path}`,
      title: `Deepen and split oversized module ${big.path}`,
      strength: big.lines >= 600 || !big.hasTest ? "Strong" : "Worth exploring",
      files: [big.path],
      problem: `${big.path} is ${big.lines} lines long with ${big.importCount} local dependencies and ${big.exportCount} exports. Multiple responsibilities in one file weaken locality and slow reviews.`,
      proposal: "Identify the two or three cohesive responsibilities inside the file, add seam tests for current behaviour, then extract deep modules with small interfaces.",
      testSurface: "Write behaviour tests against the existing exports first so splitting internals does not break callers.",
      limitation: "Line count is a proxy for coupling; generated schemas or static lookup tables can be long without hurting ownership."
    });
  }
  if (shallowModules.length >= 2) {
    deepeningCandidates.push({
      id: "deletion-test-wrappers",
      title: "Apply the deletion test to thin pass-through wrappers",
      strength: "Worth exploring",
      files: shallowModules.map((m) => m.path),
      problem: `${shallowModules.length} small modules (${shallowModules.map((m) => m.path).slice(0, 3).join(", ")}) appear to wrap or re-export 1 to 2 local imports with little own logic.`,
      proposal: "Run the deletion test: if removing a wrapper only moves an import instead of concentrating real behaviour, inline it or merge it into the module behind it.",
      testSurface: "Verify callers still compile and pass tests after pointing directly at the underlying module interface.",
      limitation: "Public package entrypoints and intentional barrel files may exist for API stability."
    });
  }
  return {
    graph: {
      nodes: sourceFiles.length,
      internalEdges
    },
    hotspots,
    cycles,
    shallowModules,
    largeModules,
    seamLeaks,
    deepeningCandidates: deepeningCandidates.slice(0, 6),
    summary: {
      analysedSourceFiles: sourceFiles.length,
      internalEdges,
      hotspotCount: hotspots.length,
      cycleCount: cycles.length,
      largeModuleCount: largeModules.length,
      shallowCount: shallowModules.length,
      seamLeakCount: seamLeaks.length
    }
  };
}

// src/report/quality.js
var TEST_PATH4 = /(^|\/)(?:__tests__|tests?|spec|fixtures)\/|\.(?:test|spec)\.[^./]+$|(^|\/)(?:test_[^/]+\.py|[^/]*_test\.(?:py|go|rb|rs))$/i;
var BUILD_SEGMENTS4 = /* @__PURE__ */ new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  "coverage",
  "vendor",
  ".cloudflare",
  ".wrangler",
  ".vercel",
  ".netlify",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".turbo"
]);
var TS_EXT = /\.(?:ts|tsx|mts|cts)$/i;
var SOURCE_EXT2 = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|go|php|java|kt|swift|cs|rs)$/i;
var CRITICAL_DOMAIN_PATH = /(?:^|\/)(?:auth|login|session|billing|checkout|payment|stripe|webhook|order|fulfil|db|database|store|api|server|middleware|security)(?:[./_-]|$)/i;
function isTestPath(path) {
  return TEST_PATH4.test(path);
}
function isProductionSource(path) {
  if (!SOURCE_EXT2.test(path) || isTestPath(path)) return false;
  return !path.toLowerCase().split("/").some((seg) => BUILD_SEGMENTS4.has(seg));
}
function stripCommentsAndStrings2(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ").replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``").replace(/"(?:\\[\s\S]|[^"\\\n])*"/g, '""').replace(/'(?:\\[\s\S]|[^'\\\n])*'/g, "''");
}
function countRegex(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}
function baseSlug2(path) {
  const file = path.split("/").pop() || "";
  return file.replace(/\.(?:test|spec)\.[^.]+$/i, "").replace(/\.[^.]+$/, "").toLowerCase();
}
function detectFrameworks2(pkg, testEntries) {
  const found = /* @__PURE__ */ new Set();
  const deps = {
    ...pkg && pkg.dependencies,
    ...pkg && pkg.devDependencies
  };
  if (deps.vitest) found.add("Vitest");
  if (deps.jest || deps["ts-jest"]) found.add("Jest");
  if (deps["@playwright/test"] || deps.playwright) found.add("Playwright");
  if (deps.cypress) found.add("Cypress");
  if (deps.mocha) found.add("Mocha");
  const scriptText = pkg && pkg.scripts ? Object.values(pkg.scripts).join(" ") : "";
  if (/\bnode\s+--test\b/.test(scriptText)) found.add("Node test runner");
  if (/\bpytest\b/.test(scriptText)) found.add("pytest");
  for (const [, text] of testEntries) {
    if (/\bfrom\s+['"]vitest['"]/.test(text)) found.add("Vitest");
    if (/\bfrom\s+['"]node:test['"]/.test(text)) found.add("Node test runner");
    if (/\bjest\.mock\b|\bfrom\s+['"]@jest\/globals['"]/.test(text)) found.add("Jest");
  }
  return [...found].sort();
}
function analyseQuality(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = tree && tree.files || {};
  const pkgText = typeof files["package.json"] === "string" ? files["package.json"] : null;
  const pkg = pkgText ? safeJSONC(pkgText) : null;
  const scripts = pkg && pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const workflowFiles = paths.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(p)).sort();
  const workflowTexts = workflowFiles.map((p) => [p, typeof files[p] === "string" ? files[p] : ""]).filter(([, text]) => text.length > 0);
  const combinedWorkflow = workflowTexts.map(([, text]) => text).join("\n");
  const invokedScripts = [];
  for (const m of combinedWorkflow.matchAll(/\b(?:npm\s+run|pnpm(?:\s+run)?|yarn(?:\s+run)?|bun(?:\s+run)?)\s+([a-zA-Z0-9:_-]+)/gi)) {
    const body = scripts[m[1]];
    if (typeof body === "string") invokedScripts.push(body);
  }
  const effectiveCiCommands = `${combinedWorkflow}
${invokedScripts.join("\n")}`;
  const testScript = typeof scripts.test === "string" ? scripts.test : "";
  const hasRealTestScript = !!testScript && !/no test specified|^echo\b.*\bno test\b/i.test(testScript);
  const runsTests = /\b(?:npm\s+(?:test|run\s+test)|pnpm\s+test|yarn\s+test|bun\s+test|vitest|jest|pytest|go\s+test|cargo\s+test|node\s+--test)\b/i.test(effectiveCiCommands);
  const runsTypecheck = /\b(?:tsc\b|typecheck|type-check|check-types|svelte-check|vue-tsc|astro\s+check)\b/i.test(effectiveCiCommands);
  const runsLint = /\b(?:eslint|biome|oxlint|ruff|flake8|npm\s+run\s+lint|pnpm\s+lint|yarn\s+lint)\b/i.test(effectiveCiCommands);
  const usesLockedInstall = /\b(?:npm\s+ci|pnpm\s+install\s+--frozen-lockfile|yarn\s+--frozen-lockfile|bun\s+install\s+--frozen-lockfile)\b/i.test(combinedWorkflow);
  const hasPreCommit = paths.some((p) => /^\.husky\//i.test(p) || p === ".pre-commit-config.yaml") || !!(pkg && (pkg["lint-staged"] || pkg.devDependencies && pkg.devDependencies.husky));
  const hasTypeScript = paths.some((p) => TS_EXT.test(p) && isProductionSource(p)) || typeof files["tsconfig.json"] === "string";
  const ciGates = {
    hasWorkflows: workflowFiles.length > 0,
    workflowFiles,
    hasRealTestScript,
    hasTypecheckScript: Object.entries(scripts).some(
      ([k, v]) => /typecheck|type-check|check-types/i.test(k) || typeof v === "string" && /\b(?:tsc|astro\s+check|svelte-check|vue-tsc)\b/.test(v)
    ),
    runsTests,
    runsTypecheck,
    runsLint,
    usesLockedInstall,
    hasPreCommit,
    hasTypeScript
  };
  const testEntries = paths.filter((p) => isTestPath(p) && typeof files[p] === "string").map((p) => [p, files[p]]);
  const allTestText = testEntries.map(([, t]) => t).join("\n");
  const testSlugSet = new Set(paths.filter(isTestPath).map(baseSlug2));
  const prodSources = paths.filter(isProductionSource).sort();
  const untestedCritical = prodSources.filter((p) => CRITICAL_DOMAIN_PATH.test(p)).filter((p) => {
    const slug = baseSlug2(p);
    if (testSlugSet.has(slug)) return false;
    return !testEntries.some(([, text]) => text.includes(`/${slug}`) || text.includes(`'${slug}'`) || text.includes(`"${slug}"`));
  }).slice(0, 8);
  const mockCallCount = countRegex(
    allTestText,
    /\b(?:vi|jest)\.(?:mock|spyOn|fn)\b|\.mockImplementation\b|\.mockReturnValue\b/g
  );
  const testTypeCasts = countRegex(
    testEntries.map(([, t]) => stripCommentsAndStrings2(t)).join("\n"),
    /\bas\s+(?!const\b)[A-Za-z_$][A-Za-z0-9_$<>\[\]|& ]*/g
  );
  const testSurface = {
    frameworks: detectFrameworks2(pkg, testEntries),
    testFileCount: paths.filter(isTestPath).length,
    untestedCritical,
    mockCallCount,
    mockCouplingHigh: testEntries.length > 0 && mockCallCount >= Math.max(8, testEntries.length * 4),
    testTypeCasts
  };
  const tsconfigRaw = typeof files["tsconfig.json"] === "string" ? safeJSONC(files["tsconfig.json"]) : null;
  const compiler = tsconfigRaw && tsconfigRaw.compilerOptions && typeof tsconfigRaw.compilerOptions === "object" ? tsconfigRaw.compilerOptions : null;
  const tsProdEntries = Object.entries(files).filter(([p, t]) => TS_EXT.test(p) && isProductionSource(p) && typeof t === "string");
  const tsTestEntries = Object.entries(files).filter(([p, t]) => TS_EXT.test(p) && isTestPath(p) && typeof t === "string");
  function countTypeEscapes(entries) {
    let suppressions = 0;
    let asAny = 0;
    let colonAny = 0;
    let doubleCast = 0;
    let nonNull = 0;
    const perFile = [];
    for (const [path, raw] of entries) {
      const stripped = stripCommentsAndStrings2(raw);
      const s = countRegex(raw, /@ts-(?:ignore|expect-error|nocheck)\b/g);
      const a = countRegex(stripped, /\bas\s+any\b/g);
      const c = countRegex(stripped, /:\s*any\b/g);
      const d = countRegex(stripped, /\bas\s+unknown\s+as\b/g);
      const n = countRegex(stripped, /[A-Za-z0-9_)\]]!\.[A-Za-z_$]/g);
      suppressions += s;
      asAny += a;
      colonAny += c;
      doubleCast += d;
      nonNull += n;
      const total = s + a + c + d;
      if (total > 0) perFile.push({ path, count: total });
    }
    perFile.sort((x, y) => y.count - x.count || (x.path < y.path ? -1 : 1));
    return {
      suppressions,
      asAny,
      colonAny,
      doubleCast,
      nonNull,
      totalEscapes: suppressions + asAny + colonAny + doubleCast,
      topFiles: perFile.slice(0, 5)
    };
  }
  const typeIntegrity = {
    tsconfigPresent: !!tsconfigRaw,
    strict: !!(compiler && compiler.strict === true),
    noUncheckedIndexedAccess: !!(compiler && compiler.noUncheckedIndexedAccess === true),
    noImplicitAny: !!(compiler && (compiler.noImplicitAny === true || compiler.strict === true && compiler.noImplicitAny !== false)),
    strictNullChecks: !!(compiler && (compiler.strictNullChecks === true || compiler.strict === true && compiler.strictNullChecks !== false)),
    production: countTypeEscapes(tsProdEntries),
    tests: countTypeEscapes(tsTestEntries)
  };
  const hasPath = (re) => paths.some((p) => re.test(p));
  const agentReadiness = {
    hasReadme: hasPath(/^readme(?:\.[^/]+)?$/i),
    hasGlossary: hasPath(/(?:^|\/)GLOSSARY(?:-MAP)?\.md$/i),
    hasAdrs: hasPath(/(?:^|\/)(?:docs\/adr|adr)\//i),
    hasAgentDocs: hasPath(/^(?:AGENTS|CLAUDE)\.md$/i),
    hasEnvExample: hasPath(/^\.env\.(?:example|sample|template)$/i),
    hasGitignore: hasPath(/^\.gitignore$/)
  };
  const limitations = [
    "CI checks inspect .github/workflows YAML text only; external CI systems (Buildkite, GitLab CI, CircleCI) are not checked.",
    "Critical-path test matching uses filenames and direct relative imports; end-to-end tests hitting HTTP routes may cover modules indirectly."
  ];
  return {
    ciGates,
    testSurface,
    typeIntegrity,
    agentReadiness,
    limitations
  };
}

// src/report/surfaces.js
var BUILD_OR_TEST = /(?:^|\/)(?:node_modules|dist|build|\.next|coverage|vendor|\.cloudflare|\.wrangler|\.vercel|\.netlify|\.nuxt|\.svelte-kit|\.astro|\.turbo|__tests__|tests?|spec|fixtures)\//i;
var UI_STYLE_EXT = /\.(?:css|scss|sass|less)$/i;
var UI_MARKUP_EXT = /\.(?:html?|jsx|tsx|vue|svelte)$/i;
var PROSE_EXT = /\.(?:html?|jsx|tsx|mdx|vue|svelte)$/i;
var WEB_FRAMEWORK_DEPS = /* @__PURE__ */ new Set([
  "next",
  "react",
  "react-dom",
  "vite",
  "astro",
  "svelte",
  "@sveltejs/kit",
  "vue",
  "nuxt",
  "remix",
  "@remix-run/react"
]);
function isExcluded(path) {
  return BUILD_OR_TEST.test(path);
}
function safeJson3(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function stripScriptAndStyle(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
}
function detectCssDesignTells(styleEntries, markupEntries) {
  const signals = [];
  const hairlineShadowFiles = styleEntries.filter(
    ([, text]) => /border(?:-width)?\s*:\s*1px\b/i.test(text) && /box-shadow\s*:[^;]*\b(?:3\d|[4-9]\d|\d{3,})px\b/i.test(text)
  ).map(([path]) => path);
  if (hairlineShadowFiles.length > 0) {
    signals.push({
      id: "ui-hairline-shadow",
      title: "Hairline borders paired with wide blurred shadows",
      severity: "low",
      files: hairlineShadowFiles.slice(0, 5),
      detail: "1px borders combined with 30px+ box-shadow blurs read as generic template chrome.",
      fix: "Replace wide blurred shadows with crisp border contrast or subtle surface elevation."
    });
  }
  const eyebrowFiles = [];
  for (const [path, text] of markupEntries) {
    if (/(?:class|className)\s*=\s*["'][^"']*\b(?:eyebrow|kicker)\b[^"']*["']/i.test(text)) {
      eyebrowFiles.push(path);
    }
  }
  if (eyebrowFiles.length > 0) {
    signals.push({
      id: "ui-eyebrow-kicker",
      title: "Eyebrow or kicker labels placed above headings",
      severity: "low",
      files: eyebrowFiles.slice(0, 5),
      detail: `${eyebrowFiles.length} UI file(s) use .eyebrow or .kicker labels above headings.`,
      fix: "Remove decorative kickers and let each heading carry its own hierarchy."
    });
  }
  const pulseFiles = styleEntries.filter(([, text]) => /@keyframes\s+pulse\b/i.test(text) && /\binfinite\b/i.test(text)).map(([path]) => path);
  if (pulseFiles.length > 0) {
    signals.push({
      id: "ui-pulsing-dot",
      title: "Infinite pulsing status animation",
      severity: "low",
      files: pulseFiles.slice(0, 5),
      detail: "An infinite @keyframes pulse animation runs continuously in CSS.",
      fix: "Replace pulsing dots with static labels or a determinate progress indicator."
    });
  }
  const thickSideBorderFiles = styleEntries.filter(([, text]) => /border-(?:left|right)(?:-width)?\s*:\s*(?:[3-9]|\d{2,})px\b/i.test(text)).map(([path]) => path);
  if (thickSideBorderFiles.length > 0) {
    signals.push({
      id: "ui-thick-accent-stripe",
      title: "Thick colored left/right accent borders on cards",
      severity: "low",
      files: thickSideBorderFiles.slice(0, 5),
      detail: "Thick (>= 3px) border-left/border-right stripes mimic stock alert templates.",
      fix: "Use clean uniform borders paired with explicit semantic status pills."
    });
  }
  const tinyTextFiles = styleEntries.filter(([, text]) => /font-size\s*:\s*(?:0\.(?:[0-6]\d?)|[1-9]|10)px|font-size\s*:\s*0\.(?:[0-6]\d?|7[01])rem/i.test(text)).map(([path]) => path);
  if (tinyTextFiles.length > 0) {
    signals.push({
      id: "ui-undersized-text",
      title: "Functional UI text sized below 11.5px / 0.72rem",
      severity: "medium",
      files: tinyTextFiles.slice(0, 5),
      detail: "Sub-11px labels and badges fail legibility and accessibility floors.",
      fix: "Raise badges, metadata labels, and fine print to at least 0.75rem (12px)."
    });
  }
  const hiddenMobileNavFiles = styleEntries.filter(([, text]) => /@media\s*\([^)]*max-width[\s\S]{0,200}?nav\s*\{\s*display\s*:\s*none\b/i.test(text)).map(([path]) => path);
  if (hiddenMobileNavFiles.length > 0) {
    signals.push({
      id: "ui-hidden-mobile-nav",
      title: "Primary navigation hidden on mobile viewports",
      severity: "medium",
      files: hiddenMobileNavFiles.slice(0, 5),
      detail: "A max-width media query sets nav { display: none }, removing navigation on phones.",
      fix: "Keep navigation links visible and wrapped on small viewports or provide a toggle."
    });
  }
  return signals;
}
function extractHrefList2(fragment) {
  const hrefs = [];
  for (const m of fragment.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] ?? m[2] ?? "").trim();
    if (val) hrefs.push(val);
  }
  return hrefs.join("|");
}
function detectLayoutConsistency(markupEntries) {
  const htmlPages = markupEntries.filter(
    ([path, text]) => /\.html?$/i.test(path) && !/<meta[^>]+http-equiv=["']refresh["']/i.test(text)
  );
  if (htmlPages.length < 3) return [];
  const navSignatures = /* @__PURE__ */ new Map();
  const footerSignatures = /* @__PURE__ */ new Map();
  for (const [path, html] of htmlPages) {
    const headerMatch = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/i);
    if (headerMatch) {
      const navMatch = headerMatch[1].match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);
      const sig = extractHrefList2(navMatch ? navMatch[1] : headerMatch[1]);
      if (sig) {
        if (!navSignatures.has(sig)) navSignatures.set(sig, []);
        navSignatures.get(sig).push(path);
      }
    }
    const footerMatch = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i);
    if (footerMatch) {
      const sig = extractHrefList2(footerMatch[1]);
      if (sig) {
        if (!footerSignatures.has(sig)) footerSignatures.set(sig, []);
        footerSignatures.get(sig).push(path);
      }
    }
  }
  const navDiverges = navSignatures.size >= 2;
  const footerDiverges = footerSignatures.size >= 2;
  if (!navDiverges && !footerDiverges) return [];
  const divergentFiles = /* @__PURE__ */ new Set();
  const pickRepresentatives = (map) => {
    const groups = [...map.values()].sort((a, b) => b.length - a.length);
    for (const group of groups.slice(0, 4)) {
      divergentFiles.add(group[0]);
    }
  };
  if (navDiverges) pickRepresentatives(navSignatures);
  if (footerDiverges) pickRepresentatives(footerSignatures);
  const parts = [];
  if (navDiverges) parts.push(`${navSignatures.size} distinct header navigation sets`);
  if (footerDiverges) parts.push(`${footerSignatures.size} distinct footer link sets`);
  return [
    {
      id: "ui-inconsistent-chrome",
      title: "Navigation or footer markup diverges across HTML pages",
      severity: "medium",
      files: [...divergentFiles].slice(0, 5),
      detail: `Across ${htmlPages.length} HTML pages, static inspection found ${parts.join(" and ")}. Duplicated layout chrome drifts across routes.`,
      fix: "Render header navigation and footer from one shared layout template at build time or runtime so every route shares one source of truth."
    }
  ];
}
function detectCopyTells(proseEntries) {
  const signals = [];
  const emDashFiles = [];
  let totalEmDashes = 0;
  for (const [path, raw] of proseEntries) {
    const cleaned = path.endsWith(".html") || path.endsWith(".htm") ? stripScriptAndStyle(raw) : raw;
    const count = (cleaned.match(/&mdash;|\u2014/g) || []).length;
    if (count > 0) {
      totalEmDashes += count;
      emDashFiles.push(path);
    }
  }
  if (totalEmDashes >= 3) {
    signals.push({
      id: "copy-em-dashes",
      title: "Heavy em-dash usage across user-facing copy",
      severity: "low",
      files: emDashFiles.slice(0, 5),
      detail: `Found ${totalEmDashes} em-dash occurrences across ${emDashFiles.length} file(s).`,
      fix: "Replace em-dashes with periods, commas, colons, or parentheses."
    });
  }
  const contrastRe = /\b(?:it's\s+not\s+[^.!?\n]{2,40},\s*it's|not\s+just\s+[^.!?\n]{2,40},\s*but)\b/i;
  const contrastFiles = proseEntries.filter(([path, raw]) => {
    const cleaned = path.endsWith(".html") || path.endsWith(".htm") ? stripScriptAndStyle(raw) : raw;
    return contrastRe.test(cleaned);
  }).map(([path]) => path);
  if (contrastFiles.length > 0) {
    signals.push({
      id: "copy-contrast-reveals",
      title: "Manufactured 'not X, but Y' contrast reveals in prose",
      severity: "low",
      files: contrastFiles.slice(0, 5),
      detail: "Formulaic contrast framing adds drama without adding facts.",
      fix: "State the concrete claim directly using plain, active prose."
    });
  }
  const stockAiRe = /\b(?:delve|tapestry|testament|game-changing|revolutionary|unlock\s+the\s+power|in\s+today's\s+fast-paced|let's\s+dive\s+in|seamless(?:ly)?)\b/i;
  const stockAiFiles = proseEntries.filter(([path, raw]) => {
    const cleaned = path.endsWith(".html") || path.endsWith(".htm") ? stripScriptAndStyle(raw) : raw;
    return stockAiRe.test(cleaned);
  }).map(([path]) => path);
  if (stockAiFiles.length > 0) {
    signals.push({
      id: "copy-stock-ai-phrases",
      title: "Stock AI buzzwords in product copy",
      severity: "low",
      files: stockAiFiles.slice(0, 5),
      detail: "Overused phrases ('delve', 'testament', 'game-changing', 'seamless') signal generic copy.",
      fix: "Replace abstract buzzwords with specific mechanisms, numbers, or outcomes."
    });
  }
  const weakCtaRe = />(?:\s*(?:Submit|Click\s+here|Learn\s+more|Get\s+started)\s*)</i;
  const weakCtaFiles = proseEntries.filter(([path]) => UI_MARKUP_EXT.test(path)).filter(([, raw]) => weakCtaRe.test(raw)).map(([path]) => path);
  if (weakCtaFiles.length > 0) {
    signals.push({
      id: "copy-weak-cta",
      title: "Generic call-to-action labels ('Submit' / 'Learn more')",
      severity: "low",
      files: weakCtaFiles.slice(0, 5),
      detail: "Generic button or link text hides what the user receives on click.",
      fix: "Use action + deliverable labels such as 'Scan repo' or 'Buy the report (A$79)'."
    });
  }
  return signals;
}
function detectGrowthReadiness(paths, files, markupEntries) {
  const pkg = typeof files["package.json"] === "string" ? safeJson3(files["package.json"]) : null;
  const allDeps = {
    ...pkg && pkg.dependencies,
    ...pkg && pkg.devDependencies
  };
  const hasWebDeps = Object.keys(allDeps).some((name) => WEB_FRAMEWORK_DEPS.has(name));
  const htmlEntries = markupEntries.filter(([path]) => /\.html?$/i.test(path));
  const applicable = htmlEntries.length > 0 || hasWebDeps;
  if (!applicable) {
    return { applicable: false, checks: [], signals: [] };
  }
  const nonRedirectHtml = htmlEntries.filter(
    ([, text]) => !/<meta[^>]+http-equiv=["']refresh["']/i.test(text)
  );
  const entryPool = nonRedirectHtml.length > 0 ? nonRedirectHtml : htmlEntries;
  const indexHtml = entryPool.find(([path]) => /(?:^|\/)index\.html?$/i.test(path)) || entryPool[0];
  const hasRobots = paths.some((p) => /(?:^|\/)robots\.txt$/i.test(p));
  const hasSitemap = paths.some((p) => /(?:^|\/)sitemap\.xml$/i.test(p));
  const hasLlms = paths.some((p) => /(?:^|\/)llms\.txt$/i.test(p));
  const hasPricingMd = paths.some((p) => /(?:^|\/)pricing\.md$/i.test(p));
  const checks = [];
  const signals = [];
  if (indexHtml) {
    const [indexPath, html] = indexHtml;
    const hasTitle = /<title>[\s\S]+?<\/title>/i.test(html);
    const hasMetaDesc = /<meta\s+[^>]*name=["']description["'][^>]*content=["'][^"']{10,}["']/i.test(html);
    const hasCanonical = /<link\s+[^>]*rel=["']canonical["'][^>]*>/i.test(html);
    const hasSchema = /<script\s+[^>]*type=["']application\/ld\+json["'][^>]*>/i.test(html);
    checks.push(
      { control: "Title and meta description", status: hasTitle && hasMetaDesc ? "Pass" : "Gap", detail: indexPath },
      { control: "Canonical link tag", status: hasCanonical ? "Pass" : "Gap", detail: indexPath },
      { control: "Structured data (JSON-LD)", status: hasSchema ? "Pass" : "Gap", detail: indexPath }
    );
    if (!hasTitle || !hasMetaDesc || !hasCanonical) {
      signals.push({
        id: "growth-missing-meta",
        title: "Missing canonical link or core SEO metadata",
        severity: "medium",
        files: [indexPath],
        detail: "Entry HTML lacks a canonical link, title, or meta description.",
        fix: 'Add unique <title>, 140-160 character meta description, and self-referencing <link rel="canonical">.'
      });
    }
    if (!hasSchema) {
      signals.push({
        id: "growth-missing-schema",
        title: "No JSON-LD structured data on entry page",
        severity: "low",
        files: [indexPath],
        detail: "Search engines and AI answer systems lack machine-readable Offer/Product or WebSite markup.",
        fix: "Add valid JSON-LD (@graph with Organization, WebSite, SoftwareApplication/Product Offers)."
      });
    }
  } else {
    const hasNextMetadata = Object.entries(files).some(
      ([path, text]) => /\.(?:ts|tsx|js|jsx)$/i.test(path) && /\bexport\s+(?:const\s+metadata|async\s+function\s+generateMetadata)\b/.test(text)
    );
    checks.push({
      control: "Framework metadata export",
      status: hasNextMetadata ? "Pass" : "Unknown",
      detail: hasNextMetadata ? "Found metadata export in app files" : "No static index.html or metadata export found"
    });
  }
  checks.push(
    { control: "robots.txt and sitemap.xml", status: hasRobots && hasSitemap ? "Pass" : "Gap", detail: `${hasRobots ? "robots.txt" : "no robots.txt"} / ${hasSitemap ? "sitemap.xml" : "no sitemap.xml"}` },
    { control: "AI discovery (llms.txt / pricing.md)", status: hasLlms || hasPricingMd ? "Pass" : "Gap", detail: `${hasLlms ? "llms.txt" : "no llms.txt"} / ${hasPricingMd ? "pricing.md" : "no pricing.md"}` }
  );
  if (!hasRobots || !hasSitemap) {
    signals.push({
      id: "growth-missing-crawl-files",
      title: "Missing robots.txt or sitemap.xml",
      severity: "low",
      files: [hasRobots ? "robots.txt" : "public/robots.txt"],
      detail: "Crawler discovery files are incomplete for a public web application.",
      fix: "Publish robots.txt referencing sitemap.xml with all canonical indexable routes."
    });
  }
  if (!hasLlms && !hasPricingMd) {
    signals.push({
      id: "growth-missing-ai-discovery",
      title: "Missing machine-readable AI discovery files (llms.txt / pricing.md)",
      severity: "low",
      files: ["public/llms.txt"],
      detail: "AI search and buying agents have no plain-text summary or structured pricing sheet.",
      fix: "Add /llms.txt and /pricing.md with exact pricing, limits, and canonical URLs."
    });
  }
  return { applicable: true, checks, signals };
}
function analyseSurfaces(tree) {
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const files = tree && tree.files || {};
  const styleEntries = [];
  const markupEntries = [];
  const proseEntries = [];
  for (const path of paths) {
    if (isExcluded(path)) continue;
    const text = files[path];
    if (typeof text !== "string") continue;
    if (UI_STYLE_EXT.test(path)) styleEntries.push([path, text]);
    if (UI_MARKUP_EXT.test(path)) markupEntries.push([path, text]);
    if (PROSE_EXT.test(path) || /^readme\.md$/i.test(path)) proseEntries.push([path, text]);
  }
  const designSignals = [
    ...detectCssDesignTells(styleEntries, markupEntries),
    ...detectLayoutConsistency(markupEntries)
  ];
  const copySignals = detectCopyTells(proseEntries);
  const growth = detectGrowthReadiness(paths, files, markupEntries);
  return {
    design: {
      applicable: styleEntries.length > 0 || markupEntries.length > 0,
      scannedFiles: styleEntries.length + markupEntries.length,
      signals: designSignals
    },
    copy: {
      applicable: proseEntries.length > 0,
      scannedFiles: proseEntries.length,
      signals: copySignals
    },
    growth,
    limitations: [
      "Static source scan only: computed contrast, rendered layout overflow, and live crawler headers require a headless browser check.",
      "Copy heuristics flag structural tells in text files and do not evaluate domain accuracy."
    ]
  };
}

// src/report/inventory.js
var PERMISSIVE = /* @__PURE__ */ new Set([
  "mit",
  "mit-0",
  "isc",
  "bsd-2-clause",
  "bsd-3-clause",
  "bsd",
  "0bsd",
  "apache-2.0",
  "apache 2.0",
  "unlicense",
  "cc0-1.0",
  "blueoak-1.0.0",
  "python-2.0",
  "wtfpl",
  "zlib",
  "artistic-2.0",
  "psf-2.0",
  "bsl-1.0"
]);
var WEAK_COPYLEFT = /* @__PURE__ */ new Set([
  "lgpl-2.1",
  "lgpl-2.1-only",
  "lgpl-2.1-or-later",
  "lgpl-3.0",
  "lgpl-3.0-only",
  "lgpl-3.0-or-later",
  "mpl-2.0",
  "epl-2.0",
  "epl-1.0",
  "cddl-1.0",
  "cddl-1.1"
]);
var STRONG_COPYLEFT = /* @__PURE__ */ new Set([
  "gpl-2.0",
  "gpl-2.0-only",
  "gpl-2.0-or-later",
  "gpl-3.0",
  "gpl-3.0-only",
  "gpl-3.0-or-later",
  "agpl-3.0",
  "agpl-3.0-only",
  "agpl-3.0-or-later",
  "sspl-1.0",
  "osl-3.0",
  "eupl-1.2",
  "cc-by-sa-4.0"
]);
var LICENCE_KINDS = {
  PERMISSIVE: "permissive",
  WEAK_COPYLEFT: "weak copyleft",
  STRONG_COPYLEFT: "strong copyleft",
  UNKNOWN: "unknown"
};
function normaliseLicence(value) {
  if (!value) return null;
  if (typeof value === "object") {
    if (typeof value.type === "string") return value.type.trim();
    return null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  return text.replace(/^\(|\)$/g, "");
}
function licenceKind(licence) {
  if (!licence) return LICENCE_KINDS.UNKNOWN;
  const first = licence.replace(/^[\(\[]+/, "").split(/\s+OR\s+|\s+AND\s+|\//i)[0].trim().toLowerCase();
  if (PERMISSIVE.has(first)) return LICENCE_KINDS.PERMISSIVE;
  if (WEAK_COPYLEFT.has(first)) return LICENCE_KINDS.WEAK_COPYLEFT;
  if (STRONG_COPYLEFT.has(first)) return LICENCE_KINDS.STRONG_COPYLEFT;
  return LICENCE_KINDS.UNKNOWN;
}
function safeJSON2(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
var LOCKFILE_MANAGERS2 = [
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"]
];
function findManifest(files, paths) {
  if (typeof files["package.json"] === "string") return "package.json";
  if (typeof files["pyproject.toml"] === "string") return "pyproject.toml";
  const nested = paths.filter((path) => path.endsWith("/package.json")).filter((path) => !path.includes("node_modules/") && !path.includes("/test/") && !path.includes("/fixtures/")).sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
  return nested[0] || null;
}
function walkV1(deps, rows, depth) {
  if (!deps || typeof deps !== "object" || depth > 10) return;
  for (const [name, entry] of Object.entries(deps)) {
    if (!entry || typeof entry !== "object") continue;
    rows.push({
      name,
      version: typeof entry.version === "string" ? entry.version : null,
      licence: normaliseLicence(entry.license ?? entry.licences),
      scope: "resolved"
    });
    if (entry.dependencies) walkV1(entry.dependencies, rows, depth + 1);
  }
}
function readResolved(lockText) {
  const lock = safeJSON2(lockText);
  if (!lock || typeof lock !== "object") return null;
  const rows = [];
  if (lock.packages && typeof lock.packages === "object") {
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!entry || typeof entry !== "object") continue;
      if (!path.startsWith("node_modules/")) continue;
      const segments = path.split("node_modules/");
      const name = segments[segments.length - 1];
      if (!name || name.includes("/node_modules")) continue;
      rows.push({
        name,
        version: typeof entry.version === "string" ? entry.version : null,
        licence: normaliseLicence(entry.license ?? entry.licenses),
        scope: entry.dev ? "dev" : entry.optional ? "optional" : "prod"
      });
    }
    if (rows.length) return rows;
  }
  if (lock.dependencies && typeof lock.dependencies === "object") {
    walkV1(lock.dependencies, rows, 0);
    return rows;
  }
  return rows;
}
function readPnpmResolved(lockText) {
  if (typeof lockText !== "string") return [];
  const lines = lockText.split(/\r?\n/);
  const rows = [];
  let inPackages = false;
  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^[a-zA-Z0-9_-]+:/.test(line)) {
      inPackages = false;
      continue;
    }
    if (!inPackages) continue;
    const match = line.match(/^  ['"]?\/?((?:@[^/'"]+\/)?[^@/'"]+)[@/]([0-9][^:'"( ]*)/);
    if (match) {
      rows.push({ name: match[1], version: match[2], licence: null, scope: "resolved" });
    }
  }
  return rows;
}
function readYarnResolved(lockText) {
  if (typeof lockText !== "string") return [];
  const lines = lockText.split(/\r?\n/);
  const rows = [];
  let currentName = null;
  for (const line of lines) {
    if (!line.startsWith(" ") && !line.startsWith("#") && line.endsWith(":")) {
      const firstSpec = line.split(",")[0].trim().replace(/^['"]|['"]:$/g, "").replace(/:$/, "");
      const atIdx = firstSpec.lastIndexOf("@");
      currentName = atIdx > 0 ? firstSpec.slice(0, atIdx) : null;
      continue;
    }
    if (currentName) {
      const verMatch = line.match(/^\s{2,4}version(?::\s*|\s+)["']?([^"'\s]+)["']?/);
      if (verMatch) {
        rows.push({ name: currentName, version: verMatch[1], licence: null, scope: "resolved" });
        currentName = null;
      }
    }
  }
  return rows;
}
var WILDCARD = /^(?:\*|latest|next|workspace:\*)$/i;
function buildInventory(tree) {
  const files = tree && tree.files || {};
  const paths = Array.isArray(tree && tree.paths) ? tree.paths : [];
  const manifestPath = findManifest(files, paths);
  const manifestText = manifestPath ? files[manifestPath] : null;
  const manifest = manifestPath?.endsWith("package.json") && manifestText ? safeJSON2(manifestText) : null;
  const scopes = {
    prod: [],
    dev: [],
    peer: [],
    optional: []
  };
  if (manifest) {
    const add = (field, bucket) => {
      const deps = manifest[field];
      if (!deps || typeof deps !== "object") return;
      for (const [name, range] of Object.entries(deps)) {
        bucket.push({ name, range: typeof range === "string" ? range : String(range) });
      }
    };
    add("dependencies", scopes.prod);
    add("devDependencies", scopes.dev);
    add("peerDependencies", scopes.peer);
    add("optionalDependencies", scopes.optional);
  }
  const manifestDir = manifestPath && manifestPath.includes("/") ? manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1) : "";
  const isFixturePath = (p) => /(?:^|\/)(?:node_modules|test|tests|__tests__|fixtures)\//i.test(p);
  const manifestInFixture = manifestPath ? isFixturePath(manifestPath) : false;
  const findMatchingLockfile = (candidatePaths) => {
    for (const [name] of LOCKFILE_MANAGERS2) {
      const found = candidatePaths.find((p) => p === name || p.endsWith(`/${name}`));
      if (found) return found;
    }
    return null;
  };
  const sameDirCandidates = paths.filter((p) => {
    if (!manifestDir) return !p.includes("/");
    return p.startsWith(manifestDir) && !p.slice(manifestDir.length).includes("/");
  });
  const nonFixtureCandidates = manifestInFixture ? paths : paths.filter((p) => !isFixturePath(p));
  const lockPath = findMatchingLockfile(sameDirCandidates) || findMatchingLockfile(nonFixtureCandidates) || null;
  const managerEntry = lockPath ? LOCKFILE_MANAGERS2.find(([name]) => lockPath === name || lockPath.endsWith(`/${name}`)) : null;
  const manager = managerEntry ? managerEntry[1] : "none";
  let resolvedRows = null;
  let lockParsed = false;
  if (lockPath && typeof files[lockPath] === "string") {
    if (manager === "npm") {
      resolvedRows = readResolved(files[lockPath]);
    } else if (manager === "pnpm") {
      resolvedRows = readPnpmResolved(files[lockPath]);
    } else if (manager === "yarn") {
      resolvedRows = readYarnResolved(files[lockPath]);
    }
    lockParsed = Array.isArray(resolvedRows) && resolvedRows.length > 0;
  }
  const declaredNames = /* @__PURE__ */ new Map();
  for (const bucket of ["prod", "dev", "peer", "optional"]) {
    for (const dep of scopes[bucket]) {
      if (!declaredNames.has(dep.name)) declaredNames.set(dep.name, { ...dep, scope: bucket });
    }
  }
  const byName = /* @__PURE__ */ new Map();
  if (lockParsed) {
    for (const row of resolvedRows) {
      const existing = byName.get(row.name);
      if (!existing || existing.scope !== "prod" && row.scope === "prod") byName.set(row.name, row);
    }
  }
  const licenceCounts = /* @__PURE__ */ new Map();
  const flags = [];
  let unknown = 0;
  const record = (licence) => {
    const key = licence || "not declared";
    licenceCounts.set(key, (licenceCounts.get(key) || 0) + 1);
  };
  if (lockParsed && byName.size) {
    for (const row of byName.values()) {
      record(row.licence);
      if (!row.licence) unknown++;
      const kind = licenceKind(row.licence);
      if (kind === LICENCE_KINDS.STRONG_COPYLEFT && row.scope === "prod") {
        flags.push({
          severity: "high",
          name: row.name,
          version: row.version,
          licence: row.licence,
          reason: "Strong copyleft licence in a production dependency. If this code is distributed or served to customers, the licence may require you to release your own source. Get legal advice before shipping."
        });
      } else if (kind === LICENCE_KINDS.WEAK_COPYLEFT && row.scope === "prod") {
        flags.push({
          severity: "low",
          name: row.name,
          version: row.version,
          licence: row.licence,
          reason: "Weak copyleft licence. Usually acceptable when the library is used unmodified, but changes to the library itself carry obligations."
        });
      }
    }
  } else {
    for (const dep of declaredNames.values()) {
      record(null);
      unknown++;
    }
  }
  for (const dep of declaredNames.values()) {
    if (WILDCARD.test(dep.range)) {
      flags.push({
        severity: "medium",
        name: dep.name,
        version: dep.range,
        licence: null,
        reason: `Declared as "${dep.range}". Any release, including a broken or compromised one, satisfies this range on the next install.`
      });
    }
  }
  const rootLicence = normaliseLicence(manifest && (manifest.license ?? manifest.licences));
  if (manifest && !rootLicence) {
    flags.push({
      severity: "medium",
      name: "(package.json)",
      version: null,
      licence: null,
      reason: "The project's own licence is not declared. A repository without a licence is all-rights-reserved by default, which blocks some customers from using it at all."
    });
  }
  const licenceRows = [...licenceCounts.entries()].map(([licence, count]) => ({
    licence,
    count,
    kind: licence === "not declared" ? LICENCE_KINDS.UNKNOWN : licenceKind(licence)
  })).sort((a, b) => b.count - a.count || (a.licence < b.licence ? -1 : 1));
  const prodCount = scopes.prod.length;
  const devCount = scopes.dev.length;
  return {
    manager,
    manifestPath,
    manifestParsed: Boolean(manifest),
    lockfilePath: lockPath || null,
    declared: {
      prod: prodCount,
      dev: devCount,
      peer: scopes.peer.length,
      optional: scopes.optional.length,
      total: declaredNames.size
    },
    resolved: {
      parsed: lockParsed,
      count: lockParsed ? byName.size : 0
    },
    licences: licenceRows,
    unknownCount: unknown,
    rootLicence,
    flags: flags.sort((a, b) => severityRank2(b.severity) - severityRank2(a.severity) || (a.name < b.name ? -1 : 1)),
    limits: manifestPath === "pyproject.toml" ? "Python project metadata is present. This inventory does not enumerate Python package licences. See the dependency advisory evidence for checked versions and development scope." : lockParsed ? manager === "npm" ? "Versions and licences come from the lockfile as committed. Transitive packages are counted once each, and a package with no licence field in the lockfile is reported as not declared." : `Resolved package versions come from ${lockPath}. ${manager} lockfiles do not embed SPDX licence metadata, so package licences are reported as not declared.` : manager === "none" ? "No lockfile was present, so only declared ranges could be read. Installed versions and licences are unknown for this project." : `A ${manager} lockfile is present, but no resolved packages could be read from it (this report only parses npm lockfiles with full licence metadata, or populated pnpm/yarn lockfiles).`
  };
}
function severityRank2(severity) {
  return severity === "high" ? 3 : severity === "medium" ? 2 : 1;
}

// src/report/backlog.js
var WAVE_TITLES = {
  1: "Wave 1: Fix confirmed problems",
  2: "Wave 2: Check open concerns and verification seams",
  3: "Wave 3: Simplify after a behavior check"
};
var AREA_LABELS = {
  engineering: "Engineering quality",
  design: "Interface design",
  copywriting: "Copywriting",
  product: "Product simplicity and journeys"
};
function cleanDashes(text) {
  return String(text || "").replace(/\s*[\u2013\u2014]\s*/g, ", ");
}
function areaForDimension(dim) {
  if (dim === "interface_design" || dim === "web_surfaces") return "design";
  if (dim === "copywriting") return "copywriting";
  if (dim === "product_journeys") return "product";
  return "engineering";
}
function effortSum(tickets) {
  return tickets.reduce(
    (sum, t) => ({ min: sum.min + t.effort.min, max: sum.max + t.effort.max }),
    { min: 0, max: 0 }
  );
}
function formatGitHubUrl(loc, repoName, ref = "HEAD") {
  if (ref?.startsWith("snapshot-") || !repoName || repoName.startsWith("local/") || !repoName.includes("/")) return null;
  const str = String(loc || "").trim();
  if (!str || str.startsWith("(")) return null;
  const m = str.match(/^([^:\s]+)(?::(\d+))?$/);
  if (!m) return null;
  const cleanPath = m[1].replace(/^\/+/, "");
  const encodedPath = cleanPath.split("/").map(encodeURIComponent).join("/");
  const cleanRef = !ref || ref === "default branch" || ref === "default-branch" ? "HEAD" : encodeURIComponent(ref);
  return `https://github.com/${repoName}/blob/${cleanRef}/${encodedPath}${m[2] ? `#L${m[2]}` : ""}`;
}
function makeTicket(draft, repoName, ref) {
  const evidenceList = Array.isArray(draft.evidence) ? draft.evidence.slice(0, 8) : [];
  const locations = evidenceList.map((loc) => ({
    label: loc,
    githubUrl: formatGitHubUrl(loc, repoName, ref)
  }));
  const issue = cleanDashes(draft.issue || draft.whatToChange || draft.title);
  const consequence = cleanDashes(draft.consequence || "Increases maintenance effort or introduces user-facing risk.");
  const action = cleanDashes(draft.action || draft.whatToChange);
  return {
    id: draft.id,
    wave: draft.wave,
    waveTitle: WAVE_TITLES[draft.wave],
    area: draft.area || "engineering",
    areaLabel: AREA_LABELS[draft.area || "engineering"] || "Engineering quality",
    kind: draft.kind || "remediation",
    requiresOperatorAuthorisation: Boolean(draft.requiresOperatorAuthorisation),
    title: cleanDashes(draft.title),
    severity: draft.severity,
    tools: Array.isArray(draft.tools) ? [...new Set(draft.tools)] : [],
    blockedBy: draft.blockedBy || [],
    effort: draft.effort,
    evidence: evidenceList,
    evidenceIds: Array.isArray(draft.evidenceIds) ? [...new Set(draft.evidenceIds)] : [],
    locations,
    issue,
    consequence,
    action,
    whatToChange: cleanDashes(draft.whatToChange || (action && action !== issue ? `${issue} ${action}` : issue)),
    acceptanceCriteria: (draft.acceptanceCriteria || []).map(cleanDashes),
    agentPrompt: cleanDashes(draft.agentPrompt),
    copyItems: Array.isArray(draft.copyItems) ? draft.copyItems : null
  };
}
function uniq2(list) {
  return [...new Set(list.filter(Boolean))];
}
function buildBacklog({
  assessment = null,
  findings = [],
  architecture = null,
  quality = null,
  surfaces = null,
  inventory = null,
  repoName = "repository",
  ref = "default-branch"
}) {
  const raw = [];
  const keyToId = /* @__PURE__ */ new Map();
  const add = (key, spec) => raw.push({ key, ...spec });
  if (assessment && assessment.triaged) {
    const { confirmedDefects, recommendedSimplifications = [], inferredRisks } = assessment.triaged;
    const allActionable = [...confirmedDefects, ...inferredRisks];
    const findBy = (pred) => allActionable.filter(pred);
    const confirmedSecrets = confirmedDefects.filter((e) => e.dimension === "secrets_security" && e.tool.name === "gitleaks");
    if (confirmedSecrets.length > 0) {
      const locs = uniq2(confirmedSecrets.map(formatLocation));
      add("confirmed-secrets", {
        wave: 1,
        kind: "remediation",
        requiresOperatorAuthorisation: true,
        title: "Verify and rotate confirmed credential patterns in production source",
        severity: "high",
        tools: confirmedSecrets.map((e) => `${e.tool.name} (${e.ruleId})`),
        effort: { min: 2, max: 6, assumption: "Operator verifies live credentials, rotates at provider, then schedules history purge if needed." },
        evidence: locs,
        issue: "GitLeaks matched provider-formatted secret patterns inside tracked production files.",
        consequence: "Committed credentials allow unauthorised third-party API or infrastructure access.",
        action: "Verify whether matched strings are live, rotate active secrets at the provider first, then request operator approval before scrubbing history.",
        whatToChange: "Operator pre-flight required: confirm whether each flagged pattern is an active credential, revoke and replace it in environment secrets first, then request explicit operator sign-off before running any destructive git history rewrite (git filter-repo).",
        acceptanceCriteria: [
          "Operator verifies status of every flagged token and rotates active secrets at the provider.",
          "Hardcoded secret literals are removed from source and read via runtime configuration.",
          "History scrub (git filter-repo) executed only after explicit operator authorisation."
        ],
        agentPrompt: `Inspect ${locs.join(", ")}. Replace literal credential assignments with runtime secret lookups, update .env.example, and do NOT rewrite git history without explicit operator approval.`
      });
    }
    const inferredSecrets = inferredRisks.filter((e) => e.dimension === "secrets_security" && e.tool.name === "gitleaks");
    if (inferredSecrets.length > 0 && confirmedSecrets.length === 0) {
      const locs = uniq2(inferredSecrets.map(formatLocation));
      add("investigate-secrets", {
        wave: 1,
        kind: "investigation",
        requiresOperatorAuthorisation: true,
        title: "Investigate generic credential patterns in non-test source files",
        severity: "medium",
        tools: inferredSecrets.map((e) => `${e.tool.name} (${e.ruleId})`),
        effort: { min: 1, max: 2, assumption: "Review matched lines and confirm whether tokens are synthetic or live before taking action." },
        evidence: locs,
        issue: "A generic credential pattern matched in non-test code without clear usage context.",
        consequence: "If live, exposed keys permit unauthorised access; if synthetic, unnecessary key rotation disrupts production.",
        action: "Inspect the flagged file line in read-only mode to confirm whether the string is a live secret or benign identifier before taking action.",
        whatToChange: "Review the flagged generic credential assignments to confirm whether they are test tokens or live secrets. Only rotate or rewrite history if live usage is confirmed.",
        acceptanceCriteria: [
          "Each flagged location is classified as live credential or benign constant.",
          "Any confirmed live credential is rotated at the provider with operator sign-off."
        ],
        agentPrompt: `Inspect ${locs.slice(0, 5).join(", ")} (read-only verification). Confirm whether each token is synthetic or loaded dynamically, and flag live keys to an operator.`
      });
    }
    const sastConfirmed = confirmedDefects.filter(
      (e) => e.dimension === "secrets_security" && e.tool.name !== "gitleaks" && e.tool.name !== "trivy-config" && e.tool.name !== "ruff"
    );
    if (sastConfirmed.length > 0) {
      const locs = uniq2(sastConfirmed.map(formatLocation));
      add("prod-sast", {
        wave: 1,
        kind: "remediation",
        title: "Eliminate unsafe HTML injection or dynamic execution in production code",
        severity: sastConfirmed.some((e) => e.severity === "high") ? "high" : "medium",
        tools: sastConfirmed.map((e) => `${e.tool.name} (${e.ruleId})`),
        effort: { min: 3, max: 12, assumption: "Replace innerHTML/dangerouslySetInnerHTML/eval patterns with safe rendering or sanitisation." },
        evidence: locs,
        issue: "Static AST/SAST scans found unsafe DOM HTML injection, dynamic eval, or high-severity taint sinks in production modules.",
        consequence: "Attackers can run arbitrary script or inject commands through untrusted inputs.",
        action: "Replace raw HTML injection or eval patterns with text binding, parameterised APIs, or tested sanitisers.",
        whatToChange: "Replace raw HTML DOM injection or eval execution in production modules with safe framework bindings or strict HTML sanitisation.",
        acceptanceCriteria: [
          "Flagged sinks in production source are replaced or wrapped with a tested sanitiser.",
          "Regression test confirms hostile <script> payloads are escaped."
        ],
        agentPrompt: `Inspect ${locs.slice(0, 6).join(", ")} and replace unsafe HTML or eval calls with safe rendering and regression tests.`
      });
    }
    const sastInvestigate = inferredRisks.filter(
      (e) => e.dimension === "secrets_security" && e.tool.name !== "gitleaks" && e.tool.name !== "trivy-config"
    );
    if (sastInvestigate.length > 0) {
      const locs = uniq2(sastInvestigate.map(formatLocation));
      const byRule = /* @__PURE__ */ new Map();
      for (const e of sastInvestigate) {
        const list = byRule.get(e.ruleId) || { title: e.title, locs: [] };
        const loc = formatLocation(e);
        if (loc && !list.locs.includes(loc)) list.locs.push(loc);
        byRule.set(e.ruleId, list);
      }
      const dedupedLines = [...byRule.values()].slice(0, 4).map((r) => `${r.locs.slice(0, 4).join(", ")}: ${r.title}`);
      add("investigate-sast", {
        wave: 2,
        kind: "investigation",
        title: "Check which flagged inputs reach sensitive code",
        severity: sastInvestigate.some((e) => e.severity === "high") ? "high" : "medium",
        tools: uniq2(sastInvestigate.map((e) => `${e.tool.name} (${e.ruleId.split(".").pop()})`)).slice(0, 5),
        effort: { min: 1, max: 3, assumption: "Review SAST rule matches to distinguish real sinks from benign DOM or client checks." },
        evidence: locs,
        issue: dedupedLines.join("; "),
        consequence: "Depending on dataflow reachability, unvalidated sinks or timing checks could expose secrets or injection vectors.",
        action: "Verify whether inputs at flagged lines are attacker-controlled; record the existing guard or make a focused fix when the behavior is unsafe.",
        whatToChange: dedupedLines.join("; "),
        acceptanceCriteria: [
          "For each distinct behavior, record which input reaches it and whether existing controls are sufficient.",
          "Automated regression test covers any modified security boundary."
        ],
        agentPrompt: `Inspect ${locs.slice(0, 6).join(", ")} flagged by SAST (${uniq2(sastInvestigate.map((e) => e.ruleId.split(".").pop())).slice(0, 3).join(", ")}) and remediate any real sink.`
      });
    }
    const trivyIssues = findBy((e) => e.tool.name === "trivy-config");
    if (trivyIssues.length > 0) {
      const hasConfirmed = trivyIssues.some((e) => e.classification === "confirmed_defect");
      const hasHigh = trivyIssues.some((e) => e.severity === "high");
      const locs = uniq2(trivyIssues.map(formatLocation));
      add("trivy-iac", {
        wave: hasConfirmed || hasHigh ? 1 : 2,
        kind: hasConfirmed ? "remediation" : "investigation",
        title: hasConfirmed ? "Fix confirmed deployment configuration issues" : "Check which permissions the service actually uses",
        severity: hasHigh ? "high" : "medium",
        tools: uniq2(trivyIssues.map((e) => `trivy-config (${e.ruleId})`)),
        effort: { min: 1, max: 3, assumption: "Update Dockerfile, Compose, or workflow permissions." },
        evidence: locs,
        issue: trivyIssues.slice(0, 4).map((e) => `${formatLocation(e)}: ${e.title}`).join("; "),
        consequence: "Permissive container or workflow settings widen privilege escalation or supply-chain blast radius.",
        action: hasConfirmed ? "Apply the smallest configuration fix that addresses the confirmed behavior." : "Check the deployed configuration and runtime service identity before changing image users or permissions.",
        whatToChange: trivyIssues.slice(0, 4).map((e) => e.summary).join(" "),
        acceptanceCriteria: [
          "Record the effective service user and any startup privileges that are required.",
          "Verify startup and health checks after any configuration change."
        ],
        agentPrompt: `Verify the operational impact of configuration at ${locs.slice(0, 5).join(", ")}. Change only a confirmed issue and verify startup.`
      });
    }
    const highVulns = confirmedDefects.filter((e) => e.tool.name === "osv-scanner" && e.severity === "high");
    if (highVulns.length > 0) {
      const pkgs = uniq2(highVulns.map((e) => `${e.evidence.advisory.packageName}@${e.evidence.advisory.installedVersion} (${e.ruleId})`));
      const locs = uniq2(highVulns.map(formatLocation));
      add("osv-high", {
        wave: 1,
        kind: "remediation",
        title: `Upgrade ${highVulns.length} high-severity vulnerable dependencies`,
        severity: "high",
        tools: uniq2(highVulns.map((e) => `osv-scanner (${e.ruleId})`)),
        effort: { min: 2, max: 8, assumption: "Bump affected direct or transitive packages in lockfile and run regression tests." },
        evidence: locs,
        issue: `OSV-Scanner matched ${highVulns.length} high-severity dependency vulnerabilities: ${pkgs.slice(0, 6).join(", ")}.`,
        consequence: "Known upstream vulnerabilities may permit remote code execution, prototype pollution, or denial of service.",
        action: "Upgrade affected dependencies to patched releases in the lockfile and run tests to verify compatibility.",
        whatToChange: `Update packages flagged by OSV-Scanner to fixed releases: ${pkgs.slice(0, 6).join(", ")}.`,
        acceptanceCriteria: [
          "Lockfile resolves non-vulnerable versions for all listed high-severity advisories.",
          "osv-scanner re-run reports zero high-severity findings and test suite passes."
        ],
        agentPrompt: `Review OSV advisories (${pkgs.slice(0, 4).join(", ")}) in ${locs.join(", ")}, upgrade packages cleanly in lockfile, and verify tests pass.`
      });
    }
    const copyleftFlags = findBy((e) => e.ruleId === "strong-copyleft-prod");
    if (copyleftFlags.length > 0) {
      add("copyleft-prod", {
        wave: 1,
        kind: "investigation",
        title: "Verify legal obligations for strong-copyleft production dependencies",
        severity: "high",
        tools: ["inventory"],
        effort: { min: 2, max: 6, assumption: "Obtain legal review or substitute permissive package." },
        evidence: uniq2(copyleftFlags.map(formatLocation)),
        issue: copyleftFlags.map((c) => `${c.title}: ${c.summary}`).join(" "),
        consequence: "Strong-copyleft production licences can trigger source disclosure obligations depending on distribution model.",
        action: "Obtain legal sign-off for your distribution model or replace flagged packages behind existing interfaces.",
        whatToChange: copyleftFlags.map((c) => `${c.title}: ${c.summary}`).join(" "),
        acceptanceCriteria: [
          "Legal sign-off is documented OR strong-copyleft package is replaced behind existing interface.",
          "Lockfile is regenerated and tests pass after dependency changes."
        ],
        agentPrompt: `Check call sites for flagged copyleft dependencies in ${repoName} and propose permissive alternatives if distribution obligations do not fit.`
      });
    }
    const ciGap = allActionable.find((e) => e.ruleId === "missing-ci-gates");
    if (ciGap) {
      add("ci-gates", {
        wave: 2,
        kind: ciGap.classification === "confirmed_defect" ? "remediation" : "investigation",
        title: ciGap.title,
        severity: ciGap.severity,
        tools: ["ci-audit"],
        effort: { min: 1, max: 3, assumption: "Add or extend GitHub Actions CI workflow." },
        evidence: [formatLocation(ciGap)],
        issue: ciGap.summary,
        consequence: "Broken tests, unpinned lockfile drifts, or type regressions can merge silently into the main branch.",
        action: "Check existing PR workflows and reusable jobs. Add only the relevant coverage that is missing.",
        whatToChange: ciGap.summary,
        acceptanceCriteria: [
          "Record where the applicable checks run on pull requests.",
          "CI fails on any non-zero test or compiler exit code."
        ],
        agentPrompt: `Verify the checks at ${ciGap.path}, including reusable or indirect commands, before proposing a change.`
      });
    }
    const noTests = inferredRisks.find((e) => e.ruleId === "no-tests");
    const untestedCrit = inferredRisks.filter((e) => e.ruleId === "untested-critical-path");
    if (noTests) {
      add("baseline-tests", {
        wave: 2,
        kind: "investigation",
        title: "Check verification for the main application workflow",
        severity: noTests.severity,
        tools: ["slopcheck-classifier"],
        effort: { min: 1, max: 3, assumption: "Identify existing verification and scope a single missing behavior." },
        evidence: [formatLocation(noTests)],
        issue: noTests.summary,
        consequence: "A missing check can let regressions in the main workflow go unnoticed.",
        action: "Find any existing verification of the primary interface. If it is missing, add a focused regression test for the main workflow.",
        whatToChange: noTests.summary,
        acceptanceCriteria: [
          "Record how the main workflow is verified.",
          "Cover a user-visible failure or data-handling behavior where a check is missing."
        ],
        agentPrompt: `Check existing verification for the primary workflow in ${repoName}. Add a focused regression test if coverage is missing.`
      });
    } else if (untestedCrit.length > 0) {
      const locs = uniq2(untestedCrit.map(formatLocation));
      add("investigate-critical-tests", {
        wave: 2,
        kind: "investigation",
        title: "Verify test coverage across critical endpoints and middleware",
        severity: "medium",
        tools: ["test-seam-audit"],
        effort: { min: 4, max: 16, assumption: "Verify whether E2E tests already cover routes; add targeted seam tests where uncovered." },
        evidence: locs,
        issue: "Direct filename and import matching found no unit tests referencing these critical endpoints or middleware.",
        consequence: "Unverified route boundaries can regress silently unless already exercised by end-to-end tests.",
        action: "Confirm existing E2E coverage or add focused request/response seam tests for uncovered auth and validation branches.",
        whatToChange: "Critical middleware and API endpoints lacked direct filename or import links from unit tests. Verify coverage via E2E integration suites or add focused request/response seam tests.",
        acceptanceCriteria: [
          "Each listed endpoint/middleware is verified by either an integration suite or dedicated interface test.",
          "Tests assert observable HTTP/state outcomes without mocking internal helpers."
        ],
        agentPrompt: `Check existing test coverage for ${locs.slice(0, 5).join(", ")} and add seam tests for any uncovered auth or validation branch.`
      });
    }
    const strictOff = confirmedDefects.find((e) => e.ruleId === "ts-strict-off");
    const strictUnknown = inferredRisks.find((e) => e.ruleId === "ts-strict-inherited-unknown");
    if (strictOff) {
      add("strict-off", {
        wave: 2,
        kind: "remediation",
        title: "Enable TypeScript strict mode in tsconfig.json",
        severity: "medium",
        tools: ["typescript-ast"],
        effort: { min: 2, max: 8, assumption: "Set strict: true and resolve compiler errors without suppressions." },
        evidence: ["tsconfig.json"],
        issue: strictOff.summary,
        consequence: "Implicit `any` values and nullable dereferences bypass compiler verification and fail at runtime.",
        action: "Enable `strict: true` in `tsconfig.json` and narrow reported type boundaries cleanly.",
        whatToChange: strictOff.summary,
        acceptanceCriteria: [
          "tsconfig.json sets compilerOptions.strict: true cleanly.",
          "tsc --noEmit exits with 0 errors across the codebase."
        ],
        agentPrompt: "Set strict: true in tsconfig.json, run typecheck, and narrow null/implicit-any boundaries cleanly."
      });
    } else if (strictUnknown) {
      add("strict-verify", {
        wave: 2,
        kind: "investigation",
        title: "Confirm inherited TypeScript strict mode preset resolves cleanly in CI",
        severity: "low",
        tools: ["typescript-ast"],
        effort: { min: 1, max: 2, assumption: "Install dependencies and confirm tsc --noEmit enforces strict checks." },
        evidence: ["tsconfig.json"],
        whatToChange: strictUnknown.summary,
        acceptanceCriteria: [
          "Verified that inherited tsconfig preset enables strict null checks and noImplicitAny.",
          "CI executes type checking on every pull request."
        ],
        agentPrompt: "Inspect installed node_modules tsconfig preset referenced in tsconfig.json and verify CI runs strict type checking."
      });
    }
    const oxlintCorrectness = confirmedDefects.filter((e) => e.tool.name === "oxlint");
    if (oxlintCorrectness.length > 0) {
      const locs = uniq2(oxlintCorrectness.map(formatLocation)).slice(0, 8);
      add("oxlint-correctness", {
        wave: 2,
        kind: "remediation",
        title: `Fix ${oxlintCorrectness.length} static correctness issues flagged by Oxlint`,
        severity: "medium",
        tools: uniq2(oxlintCorrectness.map((e) => `oxlint (${e.ruleId})`)),
        effort: { min: 2, max: 8, assumption: "Resolve definite correctness errors in production code." },
        evidence: locs,
        issue: oxlintCorrectness.slice(0, 5).map((e) => `${formatLocation(e)}: ${e.title}`).join("; "),
        consequence: "Static correctness bugs cause unexpected runtime failures or bypass DOM execution safeguards.",
        action: "Resolve the listed Oxlint correctness errors cleanly and confirm tests pass.",
        whatToChange: oxlintCorrectness.slice(0, 5).map((e) => `${formatLocation(e)}: ${e.title}`).join("; "),
        acceptanceCriteria: [
          "All listed Oxlint correctness errors resolve cleanly.",
          "Typecheck and automated tests pass."
        ],
        agentPrompt: `Fix Oxlint correctness diagnostics at ${locs.join(", ")} and verify tests pass.`
      });
    }
    const medVulns = confirmedDefects.filter((e) => e.tool.name === "osv-scanner" && e.severity !== "high");
    if (medVulns.length > 0) {
      const locs = uniq2(medVulns.map(formatLocation));
      add("osv-medium", {
        wave: 2,
        kind: "remediation",
        title: `Update ${uniq2(medVulns.map((e) => e.evidence.advisory.packageName)).join(" and ")}`,
        severity: "medium",
        tools: uniq2(medVulns.map((e) => `osv-scanner (${e.ruleId})`)),
        effort: { min: 1, max: 4, assumption: "Lockfile bump and regression test run." },
        evidence: locs,
        issue: `OSV-Scanner matched ${medVulns.length} medium/low advisories (${uniq2(medVulns.map((e) => `${e.evidence.advisory.packageName}@${e.evidence.advisory.installedVersion}`)).slice(0, 6).join(", ")}).`,
        consequence: "Outdated transitive framework packages expose known low or moderate vulnerabilities until bumped.",
        action: "Update the declared packages where needed, regenerate the lockfile, then run the build and tests.",
        whatToChange: `Affected packages: ${uniq2(medVulns.map((e) => `${e.evidence.advisory.packageName}@${e.evidence.advisory.installedVersion}`)).slice(0, 8).join(", ")}.`,
        acceptanceCriteria: [
          "Patched package versions committed in lockfile.",
          "Test suite passes after upgrade."
        ],
        agentPrompt: `Update affected dependencies in ${locs.join(", ")} to non-vulnerable versions.`
      });
    }
    const runtimeCycles = confirmedDefects.filter(
      (e) => e.ruleId === "runtime-circular-dependency" || e.ruleId === "no-circular"
    );
    if (runtimeCycles.length > 0) {
      const locs = uniq2(runtimeCycles.flatMap((e) => e.evidence.cycle || [e.path]));
      add("runtime-cycles", {
        wave: 3,
        kind: "remediation",
        blockedByKeys: raw.some((t) => t.key === "baseline-tests") ? ["baseline-tests"] : [],
        title: `Break ${runtimeCycles.length} runtime circular module dependencies`,
        severity: "medium",
        tools: uniq2(runtimeCycles.map((e) => e.tool.name)),
        effort: { min: 3, max: 10, assumption: "Move shared runtime helpers/interfaces to a leaf module so dependency graph stays acyclic." },
        evidence: locs,
        whatToChange: runtimeCycles.map((c) => c.summary).join(" "),
        acceptanceCriteria: [
          "dependency-cruiser with tsPreCompilationDeps=false reports zero circular violations.",
          "Typecheck and tests pass."
        ],
        agentPrompt: `Refactor runtime import cycle (${locs.slice(0, 6).join(", ")}) by extracting shared runtime code into a leaf module.`
      });
    }
    const surfaceConfirmed = confirmedDefects.filter((e) => e.dimension === "web_surfaces");
    const surfaceInferred = inferredRisks.filter((e) => e.dimension === "web_surfaces");
    if (surfaceConfirmed.length > 0 || surfaceInferred.length > 0) {
      const surfaceItems = [...surfaceConfirmed, ...surfaceInferred];
      const locs = uniq2(surfaceItems.map(formatLocation)).slice(0, 6);
      add("web-surfaces", {
        wave: 3,
        area: "design",
        kind: surfaceConfirmed.length > 0 ? "remediation" : "investigation",
        title: "Resolve static UI consistency and web surface gaps",
        severity: surfaceItems.some((e) => e.severity === "medium") ? "medium" : "low",
        tools: ["surface-audit"],
        effort: { min: 2, max: 6, assumption: "Refine stylesheet tokens, chrome consistency, or metadata tags." },
        evidence: locs,
        evidenceIds: surfaceItems.map((e) => e.id),
        issue: surfaceItems.map((e) => `${e.title}: ${e.detail || e.summary}`).slice(0, 3).join(" "),
        consequence: "Generic UI chrome or sub-12px labels weaken legibility and accessibility.",
        action: "Open the affected control and check its label, keyboard behavior and how assistive technology announces it. Change only the behavior shown to be wrong.",
        whatToChange: surfaceItems.map((e) => `${e.title}: ${e.summary}`).slice(0, 4).join(" "),
        acceptanceCriteria: [
          "The affected control can be used by keyboard and has a clear accessible name."
        ],
        agentPrompt: `Fix flagged web surface items in ${locs.join(", ")}.`
      });
    }
    const copyConfirmed = confirmedDefects.filter((e) => e.dimension === "copywriting");
    if (copyConfirmed.length > 0) {
      const locs = uniq2(copyConfirmed.map(formatLocation)).slice(0, 8);
      add("copy-placeholders", {
        wave: 1,
        area: "copywriting",
        kind: "remediation",
        title: "Replace unfinished placeholder copy visible to users",
        severity: "high",
        tools: uniq2(copyConfirmed.map((e) => e.tool.name)),
        effort: { min: 1, max: 2, assumption: "Replace placeholder text with accurate user-facing wording." },
        evidence: locs,
        evidenceIds: copyConfirmed.map((e) => e.id),
        issue: `Found ${copyConfirmed.length} unfinished placeholder text occurrence(s) in visible UI copy.`,
        consequence: "Unfinished labels or Lorem ipsum text erode customer trust and leave screens unusable.",
        action: "Replace each placeholder with clear, accurate copy or remove unfinished sections before launch.",
        acceptanceCriteria: [
          "No Lorem ipsum, TBD, TODO, or Coming soon placeholders remain in user-facing templates."
        ],
        copyItems: copyConfirmed.slice(0, 6).map((e) => e.evidence?.copy).filter(Boolean),
        agentPrompt: `Replace placeholder copy at ${locs.join(", ")} with accurate user-facing wording.`
      });
    }
    const silentCatches = inferredRisks.filter((e) => e.ruleId === "silent-catch-block");
    if (silentCatches.length > 0) {
      const locs = uniq2(silentCatches.map(formatLocation)).slice(0, 8);
      add("silent-catches", {
        wave: 2,
        area: "engineering",
        kind: "investigation",
        title: "Review catch blocks that silently swallow errors",
        severity: "medium",
        tools: uniq2(silentCatches.map((e) => e.tool.name)),
        effort: { min: 1, max: 3, assumption: "Inspect flagged catch blocks and log or handle unexpected errors." },
        evidence: locs,
        evidenceIds: silentCatches.map((e) => e.id),
        issue: `Found ${silentCatches.length} empty catch or pass-only exception block(s) with no error handling or comment.`,
        consequence: "Swallowed errors hide broken workflows and make production failures hard to diagnose.",
        action: "Handle expected errors explicitly, log unexpected failures, or document why ignoring the error is safe.",
        acceptanceCriteria: [
          "Each flagged catch block either handles/logs the error or carries an explicit explanation.",
          "Existing tests pass after adding error handling."
        ],
        agentPrompt: `Inspect silent error handlers at ${locs.join(", ")} and handle or log failures explicitly.`
      });
    }
    const uiInvestigate = inferredRisks.filter((e) => e.dimension === "interface_design");
    if (uiInvestigate.length > 0) {
      const byRule = /* @__PURE__ */ new Map();
      for (const item of uiInvestigate) {
        if (!byRule.has(item.ruleId)) byRule.set(item.ruleId, []);
        byRule.get(item.ruleId).push(item);
      }
      for (const [ruleId, items] of byRule) {
        const first = items[0];
        const locs = uniq2(items.flatMap((i) => [formatLocation(i), ...(i.evidence?.related || []).map(formatLocation)])).slice(0, 8);
        add(`ui-inv-${ruleId}`, {
          wave: 2,
          area: "design",
          kind: "investigation",
          title: first.title,
          severity: items.some((i) => i.severity === "medium") ? "medium" : "low",
          tools: uniq2(items.map((i) => i.tool.name)),
          effort: { min: 1, max: 3, assumption: "Verify rendered interface behaviour and fix confirmed accessibility or layout gaps." },
          evidence: locs,
          evidenceIds: items.map((i) => i.id),
          issue: items.slice(0, 3).map((i) => i.summary).join(" "),
          consequence: first.evidence?.consequence || "Visitors using assistive technology, keyboards, or small screens may encounter barriers.",
          action: first.evidence?.recommendedAction || "Inspect the rendered component in a browser and resolve accessibility or layout defects.",
          acceptanceCriteria: first.evidence?.verificationCriteria || [
            "Rendered component passes keyboard navigation, contrast, and responsive checks."
          ],
          agentPrompt: `Inspect ${locs.join(", ")} in the browser or component source and fix: ${first.evidence?.recommendedAction || first.title}`
        });
      }
    }
    const journeyInvestigate = inferredRisks.filter((e) => e.dimension === "product_journeys");
    if (journeyInvestigate.length > 0) {
      const byRule = /* @__PURE__ */ new Map();
      for (const item of journeyInvestigate) {
        if (!byRule.has(item.ruleId)) byRule.set(item.ruleId, []);
        byRule.get(item.ruleId).push(item);
      }
      for (const [ruleId, items] of byRule) {
        const first = items[0];
        const locs = uniq2(items.map(formatLocation)).slice(0, 8);
        add(`journey-inv-${ruleId}`, {
          wave: 2,
          area: "product",
          kind: "investigation",
          title: items.length > 1 ? `${first.title} (${items.length} routes)` : first.title,
          severity: items.some((i) => i.severity === "medium") ? "medium" : "low",
          tools: ["product-journeys"],
          effort: { min: 1, max: 3, assumption: "Verify user route reachability and navigation paths." },
          evidence: locs,
          evidenceIds: items.map((i) => i.id),
          issue: items.slice(0, 3).map((i) => i.summary).join(" "),
          consequence: first.evidence?.consequence || "Users may get stuck or miss important screens.",
          action: first.evidence?.recommendedAction || "Verify how users enter and exit each flagged screen.",
          acceptanceCriteria: first.evidence?.verificationCriteria || [
            "Every intended page is reachable from navigation and leads cleanly to a next step."
          ],
          agentPrompt: `Check route reachability and navigation for ${locs.join(", ")} without removing intentional safeguards.`
        });
      }
    }
    const simpGroups = /* @__PURE__ */ new Map();
    for (const item of recommendedSimplifications) {
      const area = areaForDimension(item.dimension);
      const groupKey = item.ruleId === "redundant-override" || area === "copywriting" || area === "design" || item.ruleId === "journey-competing-actions" || item.ruleId === "journey-verbose-task-wrapper" ? `${area}:${item.ruleId}` : item.ruleId === "duplicate-implementation" ? `${area}:${item.ruleId}:${item.title}` : `${area}:${item.id}`;
      if (!simpGroups.has(groupKey)) {
        simpGroups.set(groupKey, { key: groupKey, area, ruleId: item.ruleId, items: [] });
      }
      simpGroups.get(groupKey).items.push(item);
    }
    for (const grp of simpGroups.values()) {
      const first = grp.items[0];
      const locs = uniq2(
        grp.items.flatMap((i) => [formatLocation(i), ...(i.evidence?.related || []).map(formatLocation)])
      ).slice(0, 8);
      const isRepeatedOverride = grp.ruleId === "redundant-override";
      const copyItems = grp.area === "copywriting" ? grp.items.map((i) => i.evidence?.copy).filter(Boolean).slice(0, 8) : null;
      const title = isRepeatedOverride ? "Remove overrides that only call the base method" : grp.items.length > 1 ? `${first.title} (${grp.items.length} locations)` : first.title;
      const consequenceText = first.evidence?.consequence || (grp.area === "copywriting" ? "Redundant or inflated wording slows users down and hides what matters." : grp.area === "design" ? "Extra visual layers crowd the interface and distract from primary tasks." : grp.area === "product" ? "Extra steps or repeated questions create avoidable friction." : "Keeping redundant code or wrappers increases maintenance cost and drift.");
      const actionText = first.evidence?.deletion || first.evidence?.recommendedAction || "Verify current behaviour, then simplify or consolidate the flagged pattern.";
      let issueText = isRepeatedOverride ? "Each override repeats a call that the class already inherits." : grp.items.slice(0, 3).map((i) => i.summary).join(" ");
      if (issueText.trim() === actionText.trim() && locs.length > 0) {
        issueText = `Found matching pattern at ${locs.slice(0, 4).join(", ")}.`;
      }
      const criteria = first.evidence?.verificationCriteria || [
        isRepeatedOverride ? "Exercise the affected classes through their public entry points." : "Verify the same inputs and user journeys work as expected after simplifying."
      ];
      add(`simp-${grp.key}`, {
        wave: 3,
        area: grp.area,
        kind: "simplification",
        blockedByKeys: raw.some((t) => t.key === "baseline-tests") ? ["baseline-tests"] : [],
        title,
        severity: first.severity || "low",
        tools: uniq2(grp.items.map((i) => i.tool.name)),
        effort: { min: 1, max: 3, assumption: "Verify existing behaviour, apply focused simplification, and re-run checks." },
        evidence: locs,
        evidenceIds: grp.items.map((i) => i.id),
        issue: issueText,
        consequence: consequenceText,
        action: actionText,
        acceptanceCriteria: criteria,
        copyItems: copyItems && copyItems.length > 0 ? copyItems : null,
        agentPrompt: grp.area === "copywriting" ? `Review and simplify user-facing wording at ${locs.join(", ")} while preserving essential instructions and user safeguards.` : grp.area === "design" ? `Simplify the flagged interface elements at ${locs.join(", ")} and check desktop and mobile layouts.` : grp.area === "product" ? `Simplify the user flow around ${locs.join(", ")} while preserving all auth, consent, payment, and confirmation safeguards.` : `Verify callers and tests around ${locs.join(", ")}, then apply the focused code simplification.`,
        _simpMeta: {
          status: first.evidence?.proof === "source" ? "unused-in-source" : "candidate",
          why: isRepeatedOverride ? "Each override repeats a call that the class already inherits." : first.ruleId === "unused-private-function" ? "The compiler found no reference to this private function in the file. Deleting it can make the surrounding code easier to read." : first.ruleId === "repeated-search-fields" ? "Adding a searchable field in one place can leave the other search returning different results." : first.ruleId === "duplicate-implementation" ? "Both copies currently behave the same way. A change in one can leave the other behind." : first.ruleId === "overwritten-result" ? "The second call replaces the first result before any caller reads it." : consequenceText,
          verify: criteria[0]
        }
      });
    }
  } else {
    const byFindingId = new Map(findings.map((f) => [f.id, f]));
    if (byFindingId.has("secret-pattern")) {
      const f = byFindingId.get("secret-pattern");
      add("secret-pattern", {
        wave: 1,
        kind: "remediation",
        requiresOperatorAuthorisation: true,
        title: "Verify and rotate exposed credentials with operator sign-off",
        severity: "high",
        tools: ["slopcheck-static"],
        effort: { min: 1, max: 4, assumption: "Confirm keys are live, rotate at provider first, then purge commits if needed." },
        evidence: f.evidence,
        whatToChange: "Operator pre-flight required: verify whether flagged values are live secrets, revoke active keys at the provider, read from runtime env, and seek explicit operator authorisation before rewriting git history.",
        acceptanceCriteria: [
          "Confirmed live credentials are revoked at each provider and loaded from runtime env.",
          "Zero live key literals remain in tracked files; history scrub performed only after operator sign-off."
        ],
        agentPrompt: `Inspect ${f.evidence.join(", ")}. Replace hardcoded key-shaped strings with environment variable reads without rewriting git history unless authorised.`
      });
    }
    if (byFindingId.has("committed-env")) {
      const f = byFindingId.get("committed-env");
      add("committed-env", {
        wave: 1,
        kind: "remediation",
        requiresOperatorAuthorisation: true,
        title: "Remove committed .env files and rotate contained secrets",
        severity: "high",
        tools: ["slopcheck-static"],
        effort: { min: 1, max: 5, assumption: "Remove file, update .gitignore, create .env.example and rotate values." },
        evidence: f.evidence,
        whatToChange: "Copy variable names into .env.example, untrack committed .env files, add .env* to .gitignore, and rotate any live secrets that were committed.",
        acceptanceCriteria: [
          "git ls-files reports zero .env files other than .env.example or test fixtures.",
          ".gitignore ignores .env files cleanly."
        ],
        agentPrompt: `Untrack ${f.evidence.join(", ")}, move variable names into .env.example, and update .gitignore.`
      });
    }
    if (byFindingId.has("unsafe-html")) {
      const f = byFindingId.get("unsafe-html");
      add("unsafe-html", {
        wave: 1,
        kind: "remediation",
        title: "Remove raw HTML injection and dynamic eval execution",
        severity: f.severity,
        tools: ["slopcheck-static"],
        effort: { min: 4, max: 16, assumption: "Replace innerHTML/eval patterns with safe rendering or explicit parsers." },
        evidence: f.evidence,
        whatToChange: "Replace direct innerHTML, outerHTML, document.write and eval/new Function calls with safe framework binding or HTML sanitisation.",
        acceptanceCriteria: [
          "No unguarded innerHTML, dangerouslySetInnerHTML, eval or new Function calls remain in production source.",
          "Automated test confirms hostile input containing <script> is escaped."
        ],
        agentPrompt: `Audit ${f.evidence.join(", ")} for innerHTML, dangerouslySetInnerHTML, eval and new Function and replace with safe rendering.`
      });
    }
    const highCopyleftFlags = inventory && Array.isArray(inventory.flags) ? inventory.flags.filter((flag) => flag.severity === "high") : [];
    if (highCopyleftFlags.length > 0) {
      add("copyleft-prod", {
        wave: 1,
        kind: "investigation",
        title: "Review or replace strong copyleft dependencies in production",
        severity: "high",
        tools: ["inventory"],
        effort: { min: 2, max: 8, assumption: "Verify licence obligation with counsel or swap to a permissive package." },
        evidence: [inventory.manifestPath || "package.json", inventory.lockfilePath].filter(Boolean),
        whatToChange: `Review production dependencies flagged for strong copyleft (${highCopyleftFlags.map((x) => x.name).join(", ")}).`,
        acceptanceCriteria: [
          "Written legal sign-off is recorded OR flagged copyleft packages are removed from production dependencies.",
          "Lockfile is regenerated and tests pass after changes."
        ],
        agentPrompt: `Inspect ${highCopyleftFlags.map((x) => `${x.name} (${x.licence})`).join(", ")} usage in ${repoName}.`
      });
    }
    if (byFindingId.has("no-tests")) {
      const f = byFindingId.get("no-tests");
      add("baseline-tests", {
        wave: 2,
        kind: "remediation",
        title: "Build a baseline test suite across customer-critical seams",
        severity: "high",
        tools: ["slopcheck-static"],
        effort: { min: 16, max: 40, assumption: "Cover critical revenue, auth and persistence seams." },
        evidence: f.evidence.length ? f.evidence : ["package.json"],
        whatToChange: "Choose a test runner matching the stack and cover core workflows with behaviour tests.",
        acceptanceCriteria: [
          "Test runner exits 0 deterministically in CI.",
          "Core workflows have behaviour tests covering happy and error paths."
        ],
        agentPrompt: `Set up an automated test suite for core modules in ${repoName}.`
      });
    }
    if (byFindingId.has("strict-off")) {
      const f = byFindingId.get("strict-off");
      add("strict-off", {
        wave: 2,
        kind: "remediation",
        title: "Enable TypeScript strict mode in tsconfig.json",
        severity: "medium",
        tools: ["slopcheck-static"],
        effort: { min: 2, max: 8, assumption: "Enable strict: true and resolve resulting null/any errors." },
        evidence: f.evidence,
        whatToChange: "Set compilerOptions.strict to true in tsconfig.json and resolve compiler errors.",
        acceptanceCriteria: [
          "tsconfig.json sets strict: true cleanly.",
          "tsc --noEmit exits 0 across the repository."
        ],
        agentPrompt: "Set compilerOptions.strict to true in tsconfig.json and fix resulting errors cleanly."
      });
    }
    const ci = quality && quality.ciGates;
    if (ci && (!ci.hasWorkflows || !ci.runsTests)) {
      add("ci-gates", {
        wave: 2,
        kind: "remediation",
        title: "Enforce automated tests in GitHub Actions CI",
        severity: "high",
        tools: ["ci-audit"],
        effort: { min: 1, max: 3, assumption: "Add CI workflow." },
        evidence: ci.workflowFiles.length ? ci.workflowFiles : ["package.json"],
        whatToChange: "Add a pull-request CI workflow running tests and locked install.",
        acceptanceCriteria: [
          "PRs run automated tests cleanly.",
          "Failing tests block merges into the default branch."
        ],
        agentPrompt: `Add .github/workflows/ci.yml to run tests on pull requests in ${repoName}.`
      });
    }
    if (byFindingId.has("type-escapes")) {
      const f = byFindingId.get("type-escapes");
      add("type-escapes", {
        wave: 3,
        kind: "remediation",
        blockedByKeys: raw.some((t) => t.key === "strict-off") ? ["strict-off"] : [],
        title: "Replace TypeScript suppressions and any casts with narrowed types",
        severity: f.severity,
        tools: ["slopcheck-static"],
        effort: { min: 2, max: 12, assumption: "Narrow unknown inputs with guards." },
        evidence: f.evidence,
        whatToChange: "Remove @ts-ignore and `as any` casts in production code.",
        acceptanceCriteria: [
          "Production TS files clear @ts-ignore and `as any` suppressions.",
          "tsc --noEmit and test suite pass."
        ],
        agentPrompt: `Inspect ${f.evidence.join(", ")} and replace suppressions with real types.`
      });
    }
  }
  const SEV_ORDER = { high: 0, medium: 1, low: 2 };
  const KIND_ORDER = { remediation: 0, investigation: 1, simplification: 2 };
  raw.sort((a, b) => {
    const wa = a.wave ?? 9;
    const wb = b.wave ?? 9;
    if (wa !== wb) return wa - wb;
    const ka = KIND_ORDER[a.kind] ?? 9;
    const kb = KIND_ORDER[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    return (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9);
  });
  raw.forEach((item, index) => {
    const id = `SLOP-${String(index + 1).padStart(2, "0")}`;
    keyToId.set(item.key, id);
    item.id = id;
  });
  const tickets = raw.map((item) => {
    const blockedBy = (item.blockedByKeys || []).map((k) => keyToId.get(k)).filter((id) => id && id !== item.id);
    return makeTicket({ ...item, blockedBy }, repoName, ref);
  });
  const simplifications = raw.filter((item) => item.kind === "simplification" && item._simpMeta).map((item) => {
    const ticket = tickets.find((t) => t.id === item.id);
    return {
      ticketId: item.id,
      area: item.area,
      title: item.title,
      status: item._simpMeta.status,
      why: cleanDashes(item._simpMeta.why),
      action: cleanDashes(item.action),
      verify: cleanDashes(item._simpMeta.verify),
      evidenceIds: item.evidenceIds || [],
      locations: ticket ? ticket.locations : []
    };
  });
  const waves = [1, 2, 3].map((wave) => {
    const items = tickets.filter((t) => t.wave === wave);
    return {
      wave,
      title: WAVE_TITLES[wave],
      tickets: items,
      effort: effortSum(items)
    };
  });
  const frontier = tickets.filter((t) => t.blockedBy.length === 0).map((t) => t.id);
  return {
    tickets,
    simplifications,
    waves,
    frontier,
    totalEffort: effortSum(tickets)
  };
}

// src/report/executive.js
var APPLICATION_PURPOSE = {
  "commercial-saas-web": "This web app has a place where customers can pay or subscribe.",
  "cli-application": "People open this app from a command window to carry out tasks.",
  "developer-library-cli": "Other projects can use this software for common tasks.",
  "api-service": "This software receives requests and sends results to other apps.",
  "static-content-site": "People visit this site to find and read information.",
  "web-app": "People use this app in a web browser."
};
function cleanPlain(text) {
  return String(text || "").replace(/\s*[\u2013\u2014]\s*/g, ", ").replace(/\b(?:TypeScript|typescript|static analysis|scanner|compiler|CVE|CI workflow|dependency|dependencies|regex|lockfile|complexity|AST|SAST|linter|oxlint|opengrep|gitleaks|lizard|ruff|trivy|osv-scanner|impeccable|vale)\b/gi, (m) => {
    const low = m.toLowerCase();
    if (low === "dependencies" || low === "dependency") return "third-party packages";
    if (low === "lockfile") return "package list";
    if (low === "compiler") return "automatic type check";
    if (low === "complexity") return "nested logic";
    if (low === "scanner" || low === "linter") return "automated check";
    return "check";
  });
}
function purposeOf(classification, productModel) {
  const features = classification?.documentedFeatures || [];
  if (classification?.applicationType === "civic-governance-app") {
    const actions = [
      [/proposal/i, "take part in proposals"],
      [/policy/i, "find published policies"],
      [/member/i, "manage their membership"],
      [/branches/i, "get involved with a branch"]
    ].filter(([pattern]) => features.some((feature) => pattern.test(feature))).map(([, action]) => action);
    if (actions.length > 1) {
      return `People can ${actions.slice(0, -1).join(", ")} and ${actions.at(-1)}.`;
    }
    return "This app helps a group take part in decisions and share their outcomes.";
  }
  if (productModel?.candidatePurpose?.summary) {
    return cleanPlain(productModel.candidatePurpose.summary);
  }
  return APPLICATION_PURPOSE[classification?.applicationType] || "This assessment covers the software in the supplied repository.";
}
function plainAction(ticket) {
  if (!ticket) return null;
  if (Array.isArray(ticket.tools) && ticket.tools.some((tool) => tool.startsWith("osv-scanner"))) {
    return {
      title: "Update the software this app relies on",
      why: "The app uses versions with known security problems. Updating them can reduce the chance those problems affect people using the app.",
      action: "Ask your coding agent to make the updates listed in the backlog and run the app's existing checks."
    };
  }
  if (Array.isArray(ticket.tools) && ticket.tools.some((tool) => tool.startsWith("gitleaks"))) {
    return {
      title: "Check whether any access keys still work",
      why: "A key that still works can let someone use an account or service without permission.",
      action: "Ask the person who manages those accounts to check the flagged keys. Replace any that still work."
    };
  }
  if (ticket.area === "copywriting" && ticket.kind === "remediation") {
    return {
      title: "Replace unfinished placeholder wording",
      why: "Visitors can see unfinished placeholder text on screen, which makes the product feel incomplete.",
      action: "Ask your coding agent to replace the flagged wording using the attached backlog."
    };
  }
  if (ticket.kind === "investigation") {
    return {
      title: "Check the first concern before making changes",
      why: "The code shows a possible issue. The backlog explains what to check to see whether it affects people who use the app.",
      action: "Give your coding agent the backlog and ask it to check the first item."
    };
  }
  return {
    title: "Make the first repair in the backlog",
    why: "A focused repair is easier to check and less likely to change a feature people already use.",
    action: "Ask your coding agent to make that repair and report what it checked."
  };
}
function plainSimplification(group) {
  const title = group.title || "";
  if (title === "Searches repeat the same field list") {
    return {
      title: "Make both searches look in the same places",
      why: "The two searches list the same places to look. If someone adds a place to just one list, a person may get different results depending on which page they search from.",
      keep: "Ask whether both searches should stay in step. Keep each page's rules about who can see the results."
    };
  }
  if (title.includes("first result") && title.includes("discarded")) {
    return {
      title: "Check whether the app does work it throws away",
      why: "It asks for one result and then replaces it with another. Removing the first step may make the screen easier to maintain.",
      keep: "Keep the checks for invalid choices and show the same results on screen."
    };
  }
  if (group.status === "unused-in-source") {
    return {
      title: "Remove work the app appears to have stopped using",
      why: "One part of the app is still written down, but the surrounding code never asks for it.",
      keep: "Ask your coding agent to check that nothing else uses it. Run the existing checks after removing it."
    };
  }
  if (title.includes("override") || title.includes("forwards directly")) {
    return {
      title: "Remove a step that only passes work along",
      why: "One step hands the same work to another. The app may be able to go straight to the step that does the work.",
      keep: "Check that the feature still works the same way."
    };
  }
  if (group.area === "design") {
    return {
      title: cleanPlain(title),
      why: cleanPlain(group.why || "Extra visual boxes, gradients, or inconsistent styles crowd the screen and hide what matters."),
      keep: "Keep every control legible, keyboard-accessible, and easy to reach on small screens."
    };
  }
  if (group.area === "copywriting") {
    return {
      title: cleanPlain(title),
      why: cleanPlain(group.why || "Wordy or generic phrasing takes up space without helping the reader act."),
      keep: "Keep the real product facts, prices, and required user instructions intact."
    };
  }
  if (group.area === "product") {
    return {
      title: cleanPlain(title),
      why: cleanPlain(group.why || "Extra steps or repeated questions slow people down before they finish their task."),
      keep: "Keep sign-in, consent, payment disclosures, and delete confirmations untouched."
    };
  }
  return {
    title: "Check whether two copies can share one set of rules",
    why: "Updating just one copy can make two parts of the app behave differently.",
    keep: "Keep the copies separate if the two parts are meant to work differently."
  };
}
function buildAreaHighlights(backlog) {
  const tickets = backlog?.tickets || [];
  const byArea = (area) => tickets.filter((t) => t.area === area);
  const summarize = (list, emptyText) => {
    if (list.length === 0) return emptyText;
    return list.slice(0, 3).map((t) => `${t.id}: ${cleanPlain(t.title)} (${cleanPlain(t.consequence)})`);
  };
  return {
    engineering: summarize(byArea("engineering"), []),
    design: summarize(byArea("design"), []),
    copywriting: summarize(byArea("copywriting"), []),
    product: summarize(byArea("product"), [])
  };
}
function buildExecutiveOverview({ classification, adjudicated, backlog, productModel = null }) {
  const first = (backlog?.tickets || [])[0] || null;
  const startingPrompt = [
    "Read the attached SlopCheck Markdown backlog and check it against this version of the app.",
    first ? `Start with the first ${first.kind === "remediation" ? "confirmed fix" : first.kind === "simplification" ? "simplification" : "investigation"}${first.id ? ` (${first.id})` : ""}. Explain who it affects and what you will check.` : "Pick the first suggested simplification. Explain how you will check that the feature still works.",
    "Work through the remaining items one small change at a time after verifying the evidence. Keep working features, sign-in, consent, and safety checks intact, avoid unnecessary rewrites, run the existing checks after each change, and tell me what changed, what passed and what still needs a decision."
  ].join(" ");
  const imm = adjudicated?.immediateActions || [];
  const simps = backlog?.simplifications || [];
  const invs = adjudicated?.investigations || [];
  let judgement;
  if (imm.length > 0) {
    judgement = `The review found ${imm.length} confirmed problem${imm.length === 1 ? "" : "s"} to fix first${simps.length ? ` and ${simps.length} way${simps.length === 1 ? "" : "s"} to simplify the product` : ""}. Keep the parts of the app people already rely on.`;
  } else if (invs.length > 0 || simps.length > 0) {
    judgement = `No urgent breakage stood out, though ${invs.length ? `${invs.length} question${invs.length === 1 ? "" : "s"} need checking` : "the app looks steady"}${simps.length ? ` and ${simps.length} area${simps.length === 1 ? "" : "s"} can be simplified` : ""}. Check what relies on each part before removing anything.`;
  } else {
    judgement = "The app looks tidy across the checks we ran. No urgent repairs or big rewrites are needed.";
  }
  const keep = (adjudicated?.workingWell || []).flatMap((note) => {
    if (note.startsWith("TypeScript strict")) return ["Keep the automatic checks that catch data mismatches while changes are being made."];
    if (note.startsWith("CI workflows")) return ["Keep running the automatic checks whenever you change the app."];
    if (/Keep edits in/.test(note)) return ["Keep editing the original file and let the build make its own copy."];
    if (/No confirmed production credentials/i.test(note)) return ["Keep secret keys out of source files and stored in runtime settings."];
    if (/No runtime import cycles/i.test(note)) return ["Keep the clean one-way structure between parts of the code."];
    if (/automated test file/i.test(note)) return ["Keep the existing test suite and run it before publishing changes."];
    return [];
  });
  return {
    purpose: purposeOf(classification, productModel),
    judgement,
    keep: [...new Set(keep)],
    first: plainAction(first),
    simplifications: [...simps].sort((a, b) => Number(b.title === "Searches repeat the same field list") - Number(a.title === "Searches repeat the same field list")).map(plainSimplification),
    highlights: buildAreaHighlights(backlog),
    startingPrompt
  };
}

// src/engine/browser-assessment.js
var BROWSER_SAMPLE_BUDGET = Object.freeze({
  maxFiles: 120,
  maxBytes: 1.5 * 1024 * 1024,
  batchSize: 6
});
var PRIORITY_PATHS = [
  "package.json",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "README.md",
  "index.html",
  "vite.config.ts",
  "next.config.js"
];
var SOURCE_RE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|swift|vue|svelte|astro|css|scss)$/i;
function pathDepth(path) {
  return path.split("/").length;
}
function pickBrowserFiles(paths, limit = BROWSER_SAMPLE_BUDGET.maxFiles) {
  const unique = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of Array.isArray(paths) ? paths : []) {
    if (typeof raw !== "string") continue;
    const path = raw.replace(/^\.?\//, "");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    unique.push(path);
  }
  const rank = (path) => {
    const priority = PRIORITY_PATHS.indexOf(path);
    if (priority !== -1) return priority;
    if (/^\.github\/workflows\//i.test(path)) return PRIORITY_PATHS.length;
    if (/(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING)(?:\.md)?$/i.test(path) || /(?:^|\/)docs\//i.test(path)) return PRIORITY_PATHS.length + 1;
    if (SOURCE_RE.test(path) && !/(?:^|\/)(?:node_modules|vendor|dist|build)\//i.test(path)) return PRIORITY_PATHS.length + 2;
    return PRIORITY_PATHS.length + 3;
  };
  return unique.map((path, index) => ({ path, index })).sort((a, b) => {
    const ra = rank(a.path);
    const rb = rank(b.path);
    if (ra !== rb) return ra - rb;
    const da = pathDepth(a.path);
    const db = pathDepth(b.path);
    if (da !== db) return da - db;
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : a.index - b.index;
  }).slice(0, Math.max(0, Number(limit) || 0)).map((entry) => entry.path);
}
var LEGACY_DIMENSIONS = {
  "no-tests": DIMENSIONS.TESTING_CI,
  "thin-tests": DIMENSIONS.TESTING_CI,
  "type-escapes": DIMENSIONS.TYPE_CORRECTNESS,
  "strict-off": DIMENSIONS.TYPE_CORRECTNESS,
  "committed-env": DIMENSIONS.SECRETS_SECURITY,
  "secret-pattern": DIMENSIONS.SECRETS_SECURITY,
  "committed-build": DIMENSIONS.ARCHITECTURE_COMPLEXITY,
  "no-lockfile": DIMENSIONS.DEPENDENCIES_LICENCES,
  "mixed-lockfiles": DIMENSIONS.DEPENDENCIES_LICENCES,
  "unsafe-html": DIMENSIONS.WEB_SURFACES,
  "huge-file": DIMENSIONS.ARCHITECTURE_COMPLEXITY
};
function normaliseStructuralFindings(structural, commitSha = "default-branch") {
  const findings = Array.isArray(structural?.findings) ? structural.findings : [];
  return findings.map((finding) => {
    const paths = Array.isArray(finding.evidence) ? finding.evidence.filter((p) => typeof p === "string") : [];
    return makeEvidenceItem({
      tool: { name: "browser-structural", version: "4.0.0" },
      ruleId: String(finding.id || "structural"),
      commitSha,
      path: paths[0] || "",
      dimension: LEGACY_DIMENSIONS[finding.id] || DIMENSIONS.ARCHITECTURE_COMPLEXITY,
      classification: finding.severity === "high" ? CLASSIFICATIONS.CONFIRMED_DEFECT : CLASSIFICATIONS.INFERRED_RISK,
      severity: finding.severity || "medium",
      confidence: finding.confidence || "medium",
      title: String(finding.title || "Structural check"),
      summary: String(finding.why || finding.checked || ""),
      evidence: {
        snippet: null,
        related: paths.slice(1, 6).map((path) => ({ path })),
        detail: String(finding.checked || ""),
        consequence: String(finding.why || ""),
        recommendedAction: String(finding.checked || "Verify this finding against the sampled files."),
        verificationCriteria: [String(finding.limitation || "Confirm the finding in the full repository before acting.")]
      }
    });
  });
}
function minimalAdjudicated({ triaged, backlog }) {
  const tickets = Array.isArray(backlog?.tickets) ? backlog.tickets : [];
  return {
    verdict: {
      label: triaged.confirmedDefects.length > 0 ? "Fix what is confirmed" : "Review the sample",
      summary: `Browser sample: ${triaged.confirmedDefects.length} confirmed item(s) and ${triaged.inferredRisks.length} open question(s).`
    },
    immediateActions: tickets.filter((ticket) => ticket.kind === "remediation"),
    investigations: tickets.filter((ticket) => ticket.kind === "investigation"),
    workingWell: Array.isArray(triaged.workingWell) ? triaged.workingWell : []
  };
}
function runBrowserAssessment({
  tree,
  meta = {},
  commitSha = "default-branch",
  repoName = "repository",
  rawEvidence: extraEvidence = [],
  scannerRuns: extraRuns = [],
  ts = null
} = {}) {
  const safeTree = tree && typeof tree === "object" ? tree : {};
  const paths = Array.isArray(safeTree.paths) ? safeTree.paths.filter((p) => typeof p === "string") : [];
  const files = safeTree.files && typeof safeTree.files === "object" ? safeTree.files : {};
  const normalisedTree = { paths, files };
  const profile = classifyRepository(normalisedTree);
  const ui = runUiDesignScanner({ tree: normalisedTree, profile, commitSha });
  const copy = runCopywritingStructuralAudit({ tree: normalisedTree, profile, commitSha, ts });
  const journeys = runProductJourneysAnalysis({ tree: normalisedTree, profile, commitSha });
  const scannerRuns = [ui.scannerRun, copy.scannerRun, journeys.scannerRun, ...extraRuns].filter(Boolean);
  const rawEvidence = [ui.evidence, copy.evidence, journeys.evidence, extraEvidence].flatMap((list) => Array.isArray(list) ? list : []).filter(Boolean);
  const structural = analyse({
    meta: { ...meta, fullTree: false },
    paths,
    files
  });
  const structuralEvidence = normaliseStructuralFindings(structural, commitSha);
  rawEvidence.push(...structuralEvidence);
  scannerRuns.push({
    tool: "browser-structural",
    version: "4.0.0",
    status: structuralEvidence.length > 0 ? SCANNER_STATUS.OK : SCANNER_STATUS.NOT_APPLICABLE,
    durationMs: 0,
    findingsCount: structuralEvidence.length
  });
  const architecture = analyseArchitecture(normalisedTree);
  const quality = analyseQuality(normalisedTree);
  if (quality?.typeIntegrity && profile.tsconfig?.present) {
    quality.typeIntegrity.strict = profile.tsconfig.effectiveStrict === true;
    quality.typeIntegrity.effectiveStrict = profile.tsconfig.effectiveStrict;
  }
  const surfaces = analyseSurfaces(normalisedTree);
  const inventory = buildInventory(normalisedTree);
  const fileRoles = profile.fileRoles || {};
  const testsSummary = {
    testFiles: paths.filter((p) => fileRoles[p] === "test").length,
    sourceFiles: paths.filter((p) => fileRoles[p] === "production" || fileRoles[p] === "framework-entrypoint").length,
    truncated: Boolean(meta.truncated || safeTree.truncated)
  };
  const assessment = triageAssessment({
    profile,
    scannerRuns,
    rawEvidence,
    files,
    quality,
    inventory,
    architecture,
    surfaces,
    testsSummary,
    commitSha,
    ts
  });
  const productModel = journeys.productModel || null;
  const backlog = buildBacklog({
    assessment,
    architecture,
    quality,
    surfaces,
    inventory,
    repoName,
    ref: commitSha
  });
  const executive = buildExecutiveOverview({
    classification: profile,
    adjudicated: minimalAdjudicated({ triaged: assessment, backlog }),
    backlog,
    productModel
  });
  return {
    version: "4.0.0",
    mode: "browser",
    commitSha,
    repoName,
    profile,
    tree: {
      paths,
      filesRead: Object.keys(files).length,
      bytesRead: Number(meta.bytesRead) || 0,
      truncated: Boolean(meta.truncated || safeTree.truncated),
      budget: BROWSER_SAMPLE_BUDGET
    },
    structural: {
      findings: structural.findings,
      score: structural.score,
      grade: structural.grade || gradeFor(structural.score),
      coverage: structural.coverage
    },
    scannerRuns,
    assessment,
    evidence: assessment.items,
    architecture,
    quality,
    surfaces,
    inventory,
    productModel,
    backlog,
    executive,
    limitations: [
      "The browser scan reads a prioritised sample of public source files; it does not execute repository code or scanners.",
      "TypeScript AST declaration lookup is unavailable in the browser; secret adjudication uses line context instead.",
      "Runtime behaviour, deployed configuration and rendered layout cannot be verified from static files."
    ]
  };
}
var browser_assessment_default = runBrowserAssessment;
export {
  BROWSER_SAMPLE_BUDGET,
  browser_assessment_default as default,
  normaliseStructuralFindings,
  pickBrowserFiles,
  runBrowserAssessment
};
