/** Customer summary. Use the backlog and evidence as inputs, never scanner messages. */

const APPLICATION_PURPOSE = {
  "commercial-saas-web": "This web app has a place where customers can pay or subscribe.",
  "cli-application": "People open this app from a command window to carry out tasks.",
  "developer-library-cli": "Other projects can use this software for common tasks.",
  "api-service": "This software receives requests and sends results to other apps.",
  "static-content-site": "People visit this site to find and read information.",
  "web-app": "People use this app in a web browser.",
};

function purposeOf(classification) {
  const features = classification.documentedFeatures || [];
  if (classification.applicationType === "civic-governance-app") {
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
  return APPLICATION_PURPOSE[classification.applicationType] || "This assessment covers the software in the supplied repository.";
}

function plainAction(ticket) {
  if (!ticket) return null;
  if (ticket.tools.some((tool) => tool.startsWith("osv-scanner"))) {
    return {
      title: "Update the software this app relies on",
      why: "The app uses versions with known security problems. Updating them can reduce the chance those problems affect people using the app.",
      action: "Ask your coding agent to make the updates listed in the backlog and run the app's existing checks.",
    };
  }
  if (ticket.tools.some((tool) => tool.startsWith("gitleaks"))) {
    return {
      title: "Check whether any access keys still work",
      why: "A key that still works can let someone use an account or service without permission.",
      action: "Ask the person who manages those accounts to check the flagged keys. Replace any that still work.",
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
  const title = group.title;
  if (title === "Searches repeat the same field list") return {
    title: "Make both searches look in the same places",
    why: "The two searches list the same places to look. If someone adds a place to just one list, a person may get different results depending on which page they search from.",
    keep: "Ask whether both searches should stay in step. Keep each page's rules about who can see the results.",
  };
  if (title.includes("first result") && title.includes("discarded")) return {
    title: "Check whether the app does work it throws away",
    why: "It asks for one result and then replaces it with another. Removing the first step may make the screen easier to maintain.",
    keep: "Keep the checks for invalid choices and show the same results on screen.",
  };
  if (group.status === "unused-in-source") return {
    title: "Remove work the app appears to have stopped using",
    why: "One part of the app is still written down, but the surrounding code never asks for it.",
    keep: "Ask your coding agent to check that nothing else uses it. Run the existing checks after removing it.",
  };
  if (title.includes("override") || title.includes("forwards directly")) return {
    title: "Remove a step that only passes work along",
    why: "One step hands the same work to another. The app may be able to go straight to the step that does the work.",
    keep: "Check that the feature still works the same way.",
  };
  return {
    title: "Check whether two copies can share one set of rules",
    why: "Updating just one copy can make two parts of the app behave differently.",
    keep: "Keep the copies separate if the two parts are meant to work differently.",
  };
}

export function buildExecutiveOverview({ classification, adjudicated, backlog }) {
  const first = backlog.tickets[0] || null;
  const startingPrompt = [
    "Read the attached SlopCheck Markdown backlog and check it against this version of the app.",
    first ? `Start with the first ${first.kind === "remediation" ? "confirmed fix" : "investigation"}. Explain who it affects and what you will check.`
      : "Pick the first suggested simplification. Explain how you will check that the feature still works.",
    "Make one small change only if the evidence supports it. Run the existing checks and tell me what changed, what passed and what still needs a decision.",
  ].join(" ");

  return {
    purpose: purposeOf(classification),
    judgement: adjudicated.immediateActions.length
      ? "The review found a change you can make now. Start there and keep the parts of the app people already rely on."
      : backlog.simplifications.length
        ? "The review found parts you may be able to simplify. Check what depends on them before you remove anything."
        : "The review did not identify a reason to rebuild the app. Work through the specific checks in the backlog.",
    keep: adjudicated.workingWell.flatMap((note) => {
      if (note.startsWith("TypeScript strict")) return ["Keep the checks that catch mistakes while changes are being made."];
      if (note.startsWith("CI workflows")) return ["Keep running the automatic tests when you change the app."];
      if (/Keep edits in/.test(note)) return ["Keep editing the original file and let the build make its own copy."];
      return [];
    }),
    first: plainAction(first),
    simplifications: [...backlog.simplifications]
      .sort((a, b) => Number(b.title === "Searches repeat the same field list") - Number(a.title === "Searches repeat the same field list"))
      .map(plainSimplification),
    startingPrompt,
  };
}
