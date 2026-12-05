/* Assessment profile definitions and deterministic scanner selection policy. */

import { SCANNER_CATALOGUE } from "./catalogue.js";

export const ASSESSMENT_PROFILES = {
  "free-browser": {
    id: "free-browser",
    label: "Free Browser Quick Check (40 files)",
    description: "In-browser structural sampling over up to 40 public GitHub files with zero server execution.",
    priceAud: 0,
    maxWallSeconds: 10,
    scanners: ["browser-heuristics"],
  },
  "standard-79": {
    id: "standard-79",
    label: "Automated Engineering, Design, Copy & Product Assessment (A$79)",
    description:
      "Containerised full-tree assessment combining engineering scanners (Gitleaks, Opengrep MIT SAST, OSV-Scanner, TypeScript AST, Oxlint, dependency-cruiser, Lizard, Ruff, Trivy), Impeccable UI design checks, Vale copywriting analysis, and product user-journey review.",
    priceAud: 79,
    maxWallSeconds: 120,
    scanners: [
      "typescript-ast",
      "gitleaks",
      "opengrep",
      "osv-scanner",
      "oxlint",
      "dependency-cruiser",
      "lizard",
      "trivy-config",
      "ruff",
      "impeccable",
      "vale-copywriting",
    ],
  },
  "deep-security": {
    id: "deep-security",
    label: "Deep Security & Architecture Review",
    description:
      "Extended tier enabling duplication analysis and optional runtime URL checks on top of the complete standard scanner suite.",
    priceAud: 490,
    maxWallSeconds: 600,
    scanners: [
      "typescript-ast",
      "gitleaks",
      "opengrep",
      "osv-scanner",
      "oxlint",
      "dependency-cruiser",
      "lizard",
      "trivy-config",
      "ruff",
      "impeccable",
      "vale-copywriting",
      "jscpd",
      "axe-playwright",
    ],
  },
};

const CHECK_MAP = {
  "typescript-ast": (profile) =>
    profile.applicableChecks && (profile.applicableChecks.oxlint.applicable || profile.applicableChecks.typeSafety.applicable)
      ? { applicable: true, reason: "JavaScript/TypeScript files present" }
      : { applicable: false, reason: "No JS/TS files in repository" },
  gitleaks: (profile) =>
    profile.applicableChecks && profile.applicableChecks.secrets
      ? profile.applicableChecks.secrets
      : { applicable: true, reason: "Applies to every repository" },
  opengrep: () => ({ applicable: true, reason: "Multi-language SAST rule pack" }),
  "osv-scanner": (profile) =>
    profile.applicableChecks && profile.applicableChecks.osv
      ? profile.applicableChecks.osv
      : { applicable: false, reason: "No lockfiles detected" },
  oxlint: (profile) =>
    profile.applicableChecks && profile.applicableChecks.oxlint
      ? profile.applicableChecks.oxlint
      : { applicable: false, reason: "No JS/TS files in repository" },
  "dependency-cruiser": (profile) =>
    profile.applicableChecks && profile.applicableChecks.depcruise
      ? profile.applicableChecks.depcruise
      : { applicable: false, reason: "No JS/TS modules present" },
  lizard: (profile) =>
    profile.applicableChecks && profile.applicableChecks.lizard
      ? profile.applicableChecks.lizard
      : { applicable: true, reason: "Multi-language complexity measurement" },
  "trivy-config": (profile) =>
    profile.applicableChecks && profile.applicableChecks.trivyConfig
      ? profile.applicableChecks.trivyConfig
      : { applicable: false, reason: "No Dockerfile, IaC, or workflow files detected" },
  ruff: (profile) =>
    profile.applicableChecks && profile.applicableChecks.ruff
      ? profile.applicableChecks.ruff
      : { applicable: false, reason: "No Python files detected" },
  impeccable: (profile) =>
    profile.applicableChecks && profile.applicableChecks.impeccable
      ? profile.applicableChecks.impeccable
      : { applicable: false, reason: "No user-facing web UI detected" },
  "vale-copywriting": (profile) =>
    profile.applicableChecks && profile.applicableChecks.copywriting
      ? profile.applicableChecks.copywriting
      : { applicable: false, reason: "No user-facing copy surface detected" },
  jscpd: () => ({ applicable: true, reason: "Cross-file duplication analysis" }),
  "axe-playwright": () => ({ applicable: false, reason: "Requires live deployed URL target" }),
};

/**
 * Resolve which scanners run for a classified repository under an entitlement tier.
 */
export function selectScanners({ repoProfile, assessmentProfile = "standard-79", policy = {} } = {}) {
  const profileDef = ASSESSMENT_PROFILES[assessmentProfile] || ASSESSMENT_PROFILES["standard-79"];
  const disabledSet = new Set(policy.disabledTools || []);
  const selected = [];
  const skipped = [];

  for (const scannerId of profileDef.scanners) {
    const entry = SCANNER_CATALOGUE[scannerId];
    if (!entry) continue;

    if (disabledSet.has(scannerId)) {
      skipped.push({ id: scannerId, status: "skipped", reason: "Disabled by caller policy" });
      continue;
    }

    if (policy.offlineOnly && entry.executionMode === "static_network_advisory") {
      skipped.push({ id: scannerId, status: "skipped", reason: "Skipped under offlineOnly policy" });
      continue;
    }

    const checkFn = CHECK_MAP[scannerId];
    const applicability = checkFn ? checkFn(repoProfile || {}) : { applicable: true, reason: "Default" };
    if (!applicability.applicable) {
      skipped.push({ id: scannerId, status: "not_applicable", reason: applicability.reason });
      continue;
    }

    selected.push({
      id: scannerId,
      name: entry.name,
      executionMode: entry.executionMode,
      resourceClass: entry.resourceClass,
      required: entry.requiredForProfiles.includes(profileDef.id),
      reason: applicability.reason,
    });
  }

  return {
    profile: profileDef,
    selected,
    skipped,
  };
}
