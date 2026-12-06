/** Customer summary. Uses the backlog, product model, and triaged findings as inputs, never raw scanner messages. */

const APPLICATION_PURPOSE = {
  "commercial-saas-web": "This web app has a place where customers can pay or subscribe.",
  "cli-application": "People open this app from a command window to carry out tasks.",
  "developer-library-cli": "Other projects can use this software for common tasks.",
  "api-service": "This software receives requests and sends results to other apps.",
  "chat-bot-service": "This bot listens for messages or slash commands and replies inside a chat platform.",
  "modular-bot-platform": "This bot platform runs commands, handles events, and loads extension modules at runtime.",
  "extension-plugin-repo": "This extension repository provides plugin commands and events loaded by a host bot platform.",
  "static-content-site": "People visit this site to find and read information.",
  "web-app": "People use this app in a web browser.",
};

function cleanPlain(text) {
  return String(text || "")
    .replace(/\s*[\u2013\u2014]\s*/g, ", ")
    .replace(/\b(?:TypeScript|typescript|static analysis|scanner|compiler|CVE|CI workflow|dependency|dependencies|regex|lockfile|complexity|AST|SAST|linter|oxlint|opengrep|gitleaks|lizard|ruff|trivy|osv-scanner|impeccable|vale)\b/gi, (m) => {
      const low = m.toLowerCase();
      if (low === "dependencies" || low === "dependency") return "third-party packages";
      if (low === "lockfile") return "package list";
      if (low === "compiler") return "automatic type check";
      if (low === "complexity") return "nested logic";
      if (low === "scanner" || low === "linter") return "automated check";
      return "check";
    });
}

const CHAR_SUMMARY_CLAUSE = {
  "chat-bot-interface": "handles chat commands and events",
  "dynamic-plugin-host": "loads external plugin modules at runtime",
  "extension-module-pack": "provides pluggable extension modules for a host platform",
  "http-api-server": "runs a web server or API endpoint",
  "web-frontend": "serves browser screens",
  "database-persistence": "stores data in a database",
  "payment-integration": "takes payments or subscriptions",
  "cli-entrypoint": "runs tasks from the command line",
  "containerised-deployment": "packages the app in containers",
  "reusable-library": "exports shared code for other projects",
};

function purposeOf(classification, productModel) {
  const features = classification?.documentedFeatures || [];
  if (classification?.applicationType === "civic-governance-app") {
    const actions = [
      [/proposal/i, "take part in proposals"],
      [/policy/i, "find published policies"],
      [/member/i, "manage their membership"],
      [/branches/i, "get involved with a branch"],
    ].filter(([pattern]) => features.some((feature) => pattern.test(feature))).map(([, action]) => action);
    if (actions.length > 1) {
      return `People can ${actions.slice(0, -1).join(", ")} and ${actions.at(-1)}.`;
    }
    return "This app helps a group take part in decisions and share their outcomes.";
  }
  const charClauses = Array.isArray(classification?.characteristics)
    ? classification.characteristics.map((c) => CHAR_SUMMARY_CLAUSE[c.id]).filter(Boolean).slice(0, 4)
    : [];
  if (charClauses.length >= 2) {
    return `This software ${charClauses.slice(0, -1).join(", ")}, and ${charClauses.at(-1)}.`;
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
      action: "Ask your coding agent to make the updates listed in the backlog and run the app's existing checks.",
    };
  }
  if (Array.isArray(ticket.tools) && ticket.tools.some((tool) => tool.startsWith("gitleaks"))) {
    return {
      title: "Check whether any access keys still work",
      why: "A key that still works can let someone use an account or service without permission.",
      action: "Ask the person who manages those accounts to check the flagged keys. Replace any that still work.",
    };
  }
  if (ticket.area === "copywriting" && ticket.kind === "remediation") {
    return {
      title: "Replace unfinished placeholder wording",
      why: "Visitors can see unfinished placeholder text on screen, which makes the product feel incomplete.",
      action: "Ask your coding agent to replace the flagged wording using the attached backlog.",
    };
  }
  if (ticket.kind === "investigation") {
    return {
      title: "Check the first concern before making changes",
      why: "The code shows a possible issue. The backlog explains what to check to see whether it affects people who use the app.",
      action: "Give your coding agent the backlog and ask it to check the first item.",
    };
  }
  return {
    title: "Make the first repair in the backlog",
    why: "A focused repair is easier to check and less likely to change a feature people already use.",
    action: "Ask your coding agent to make that repair and report what it checked.",
  };
}

function plainSimplification(group) {
  const title = group.title || "";
  if (title === "Searches repeat the same field list") {
    return {
      title: "Make both searches look in the same places",
      why: "The two searches list the same places to look. If someone adds a place to just one list, a person may get different results depending on which page they search from.",
      keep: "Ask whether both searches should stay in step. Keep each page's rules about who can see the results.",
    };
  }
  if (title.includes("first result") && title.includes("discarded")) {
    return {
      title: "Check whether the app does work it throws away",
      why: "It asks for one result and then replaces it with another. Removing the first step may make the screen easier to maintain.",
      keep: "Keep the checks for invalid choices and show the same results on screen.",
    };
  }
  if (group.status === "unused-in-source") {
    return {
      title: "Remove work the app appears to have stopped using",
      why: "One part of the app is still written down, but the surrounding code never asks for it.",
      keep: "Ask your coding agent to check that nothing else uses it. Run the existing checks after removing it.",
    };
  }
  if (title.includes("override") || title.includes("forwards directly")) {
    return {
      title: "Remove a step that only passes work along",
      why: "One step hands the same work to another. The app may be able to go straight to the step that does the work.",
      keep: "Check that the feature still works the same way.",
    };
  }
  if (group.ruleId === "mutating-build-script" || /mutating auto-fix|auto-modifying/i.test(title)) {
    return {
      title: "Stop build commands from editing source files automatically",
      why: "The build command currently runs auto-fix formatting rules, which can silently edit tracked source files during builds.",
      keep: "Keep style checks read-only during builds and run auto-fixing only when explicitly requested.",
    };
  }
  if (group.ruleId === "unused-dependency" || /\bunused (?:package|dependency)\b/i.test(title)) {
    return {
      title: cleanPlain(title),
      why: cleanPlain(group.why || "Unused installed packages add clutter and expand what must be updated or reviewed."),
      keep: "Confirm no runtime script or extension loads the package dynamically before removing it.",
    };
  }
  if (group.area === "design") {
    return {
      title: cleanPlain(title),
      why: cleanPlain(group.why || "Extra visual boxes, gradients, or inconsistent styles crowd the screen and hide what matters."),
      keep: "Keep every control legible, keyboard-accessible, and easy to reach on small screens.",
    };
  }
  if (group.area === "copywriting") {
    return {
      title: cleanPlain(title),
      why: cleanPlain(group.why || "Wordy or generic phrasing takes up space without helping the reader act."),
      keep: "Keep the real product facts, prices, and required user instructions intact.",
    };
  }
  if (group.area === "product") {
    return {
      title: cleanPlain(title),
      why: cleanPlain(group.why || "Extra steps or repeated questions slow people down before they finish their task."),
      keep: "Keep sign-in, consent, payment disclosures, and delete confirmations untouched.",
    };
  }
  if (
    group.ruleId === "duplicate-implementation" ||
    group.ruleId === "system-duplicated-business-logic" ||
    /\b(?:duplicate|copies|copy|overlap|matching implementations)\b/i.test(title)
  ) {
    return {
      title: title ? cleanPlain(title) : "Check whether two copies can share one set of rules",
      why: cleanPlain(group.why || "Updating just one copy can make two parts of the app behave differently."),
      keep: "Keep the copies separate if the two parts are meant to work differently.",
    };
  }
  return {
    title: cleanPlain(title),
    why: cleanPlain(group.why || "Simplifying this pattern reduces clutter and lowers the chance of unintended edits."),
    keep: cleanPlain(group.verify || "Check that surrounding behaviour stays the same after making the change."),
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
    product: summarize(byArea("product"), []),
  };
}

export function buildExecutiveOverview({ classification, adjudicated, backlog, productModel = null }) {
  const first = (backlog?.tickets || [])[0] || null;
  const charIds = new Set((classification?.characteristics || []).map((c) => c.id));
  const hasAuthOrConsentFlow =
    ["commercial-saas-web", "civic-governance-app", "web-app"].includes(classification?.applicationType) ||
    charIds.has("payment-integration") ||
    Boolean(
      productModel?.journeyGraph?.nodes?.some((n) =>
        /\b(?:auth|login|sign-?in|consent|checkout|payment|signup)\b/i.test(`${n.id || ""} ${n.label || ""}`)
      )
    );
  const preserveClause = hasAuthOrConsentFlow
    ? "Keep working features, sign-in, consent, and safety checks intact"
    : "Keep working commands, permissions, and safety checks intact";

  const startingPrompt = [
    "Read the attached SlopCheck Markdown backlog and check it against this version of the app.",
    first
      ? `Start with the first ${first.kind === "remediation" ? "confirmed fix" : first.kind === "simplification" ? "simplification" : "investigation"}${first.id ? ` (${first.id})` : ""}. Explain who it affects and what you will check.`
      : "Pick the first suggested simplification. Explain how you will check that the feature still works.",
    `Work through the remaining items one small change at a time after verifying the evidence. ${preserveClause}, avoid unnecessary rewrites, run the existing checks after each change, and tell me what changed, what passed and what still needs a decision.`,
  ].join(" ");

  const imm = adjudicated?.immediateActions || [];
  const simps = backlog?.simplifications || [];
  const invs = adjudicated?.investigations || [];
  const confirmedSignals = adjudicated?.counts?.confirmedSignals ?? imm.length;
  const inferredSignals = adjudicated?.counts?.inferredSignals ?? invs.length;
  const totalTickets = (backlog?.tickets || []).length;

  let judgement;
  if (imm.length > 0) {
    judgement = totalTickets > 0
      ? `The review grouped ${confirmedSignals} confirmed finding${confirmedSignals === 1 ? "" : "s"}${inferredSignals > 0 ? ` and ${inferredSignals} item${inferredSignals === 1 ? "" : "s"} to check` : ""} into ${totalTickets} action ticket${totalTickets === 1 ? "" : "s"} (${imm.length} fix-first${invs.length ? `, ${invs.length} to check` : ""}${simps.length ? `, ${simps.length} to simplify` : ""}). Keep the parts of the app people already rely on.`
      : `The review found ${imm.length} confirmed problem${imm.length === 1 ? "" : "s"} to fix first${simps.length ? ` and ${simps.length} way${simps.length === 1 ? "" : "s"} to simplify the product` : ""}. Keep the parts of the app people already rely on.`;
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
    simplifications: (() => {
      const seenTitles = new Set();
      return [...simps]
        .sort((a, b) => Number(b.title === "Searches repeat the same field list") - Number(a.title === "Searches repeat the same field list"))
        .map(plainSimplification)
        .filter((s) => {
          if (seenTitles.has(s.title)) return false;
          seenTitles.add(s.title);
          return true;
        });
    })(),
    highlights: buildAreaHighlights(backlog),
    startingPrompt,
  };
}
