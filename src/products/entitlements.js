/* Shared SlopCheck product portfolio & entitlement boundaries.
 *
 * All seven offerings describe capabilities within one shared system architecture
 * (common source ingestion, repository/project representation, feature index,
 * assessment engine, evidence schema, and reporting pipeline).
 */

export const PRODUCTS = {
  "slopcheck-free": {
    id: "slopcheck-free",
    name: "SlopCheck Free",
    status: "active",
    priceAud: 0,
    adSupported: true,
    limits: {
      maxRepositories: 1,
      allowMonorepo: true,
      allowUrl: true,
      allowZipUpload: true,
      browserOnlyPrivateSource: true,
      githubMaxFiles: 250,
      githubMaxBytes: 3 * 1024 * 1024,
      githubMaxFileBytes: 128 * 1024,
      zipMaxFiles: 500,
      zipMaxBytes: 6 * 1024 * 1024,
      zipMaxCompressedBytes: 25 * 1024 * 1024,
    },
    capabilities: {
      multiRepoSystemAnalysis: false,
      nativeContainerScanners: false,
      consolidatedPdf: false,
      waveBacklogExport: true, // copyable agent prompts + Markdown summary
      relationshipGraph: false,
      continuousMonitoring: false,
    },
  },

  "slopcheck-lite": {
    id: "slopcheck-lite",
    name: "SlopCheck Lite",
    status: "planned",
    priceAud: null, // Undecided: unit economics & tier differentiation documented in docs/product-portfolio-and-monetisation.md
    adSupported: false,
    limits: {
      maxRepositories: 6,
      allowMonorepo: true,
      allowUrl: true,
      allowZipUpload: true,
      browserOnlyPrivateSource: true,
      githubMaxFiles: 900,
      githubMaxBytes: 8 * 1024 * 1024,
      zipMaxFiles: 1200,
      zipMaxBytes: 10 * 1024 * 1024,
      zipMaxCompressedBytes: 30 * 1024 * 1024,
    },
    capabilities: {
      multiRepoSystemAnalysis: true,
      nativeContainerScanners: false,
      consolidatedPdf: false,
      waveBacklogExport: true,
      relationshipGraph: true,
      continuousMonitoring: false,
    },
  },

  slopcheck: {
    id: "slopcheck",
    profileId: "standard-79",
    name: "SlopCheck",
    status: "active",
    priceAud: 79,
    minDiscountedPriceAud: 0,
    adSupported: false,
    limits: {
      maxRepositories: 10,
      allowMonorepo: true,
      allowUrl: true,
      allowZipUpload: true,
      browserOnlyPrivateSource: false,
      singleRepoMaxFiles: 1500,
      singleRepoMaxBytes: 8 * 1024 * 1024,
      systemMaxFiles: 2500,
      systemMaxBytes: 14 * 1024 * 1024,
      zipMaxCompressedBytes: 30 * 1024 * 1024,
    },
    capabilities: {
      multiRepoSystemAnalysis: true,
      nativeContainerScanners: true,
      consolidatedPdf: true,
      waveBacklogExport: true,
      relationshipGraph: true,
      continuousMonitoring: false,
    },
  },

  "slopcheck-care": {
    id: "slopcheck-care",
    name: "SlopCheck Care",
    status: "planned",
    priceAud: null,
    adSupported: false,
    limits: { maxRepositories: 10, allowMonorepo: true, allowUrl: true, allowZipUpload: true },
    capabilities: {
      multiRepoSystemAnalysis: true,
      nativeContainerScanners: true,
      consolidatedPdf: true,
      waveBacklogExport: true,
      relationshipGraph: true,
      continuousMonitoring: true,
      dependencyWatch: true,
    },
  },

  "slopcheck-care-pro": {
    id: "slopcheck-care-pro",
    name: "SlopCheck Care Pro",
    status: "planned",
    priceAud: null,
    adSupported: false,
    limits: { maxRepositories: 20, allowMonorepo: true, allowUrl: true, allowZipUpload: true },
    capabilities: {
      multiRepoSystemAnalysis: true,
      nativeContainerScanners: true,
      consolidatedPdf: true,
      waveBacklogExport: true,
      relationshipGraph: true,
      continuousMonitoring: true,
      dependencyWatch: true,
      prVerification: true,
    },
  },

  "slopcheck-remediate": {
    id: "slopcheck-remediate",
    name: "SlopCheck Remediate",
    status: "planned",
    priceAud: null,
    adSupported: false,
    limits: { maxRepositories: 10, allowMonorepo: true, allowUrl: true, allowZipUpload: true },
    capabilities: {
      multiRepoSystemAnalysis: true,
      nativeContainerScanners: true,
      consolidatedPdf: true,
      waveBacklogExport: true,
      relationshipGraph: true,
      guidedPatchPreparation: true,
    },
  },

  "slopcheck-deep": {
    id: "slopcheck-deep",
    name: "SlopCheck Deep",
    status: "planned",
    priceAud: null,
    adSupported: false,
    limits: { maxRepositories: 25, allowMonorepo: true, allowUrl: true, allowZipUpload: true },
    capabilities: {
      multiRepoSystemAnalysis: true,
      nativeContainerScanners: true,
      consolidatedPdf: true,
      waveBacklogExport: true,
      relationshipGraph: true,
      deepArchitecturalAudit: true,
    },
  },
};

export function getEntitlement(tierId = "slopcheck-free") {
  if (tierId === "standard-79" || tierId === "paid") return PRODUCTS.slopcheck;
  if (tierId === "free") return PRODUCTS["slopcheck-free"];
  return PRODUCTS[tierId] || PRODUCTS["slopcheck-free"];
}

export function checkSubmissionEntitlement(tierId, { repositoryCount = 1, multiRepoZipDetected = false, selectedRepoId = null } = {}) {
  const entitlement = getEntitlement(tierId);
  const maxRepos = entitlement.limits.maxRepositories || 1;

  if (entitlement.id === "slopcheck-free" && multiRepoZipDetected && !selectedRepoId) {
    return {
      ok: false,
      code: "multi_repo_requires_selection",
      message:
        "This ZIP archive appears to contain multiple independent repositories. SlopCheck Free assesses one repository (including monorepos). Select one repository to scan free, or use SlopCheck (A$79) for multi-repository system analysis.",
      entitlement,
    };
  }

  if (repositoryCount > maxRepos) {
    return {
      ok: false,
      code: "repository_limit_exceeded",
      message: `${entitlement.name} supports up to ${maxRepos} repositor${maxRepos === 1 ? "y" : "ies"} per assessment (submitted: ${repositoryCount}). Use SlopCheck (A$79) to assess multi-repository software systems together.`,
      entitlement,
    };
  }

  return { ok: true, entitlement };
}
