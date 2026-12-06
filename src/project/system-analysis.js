/* Combined multi-repository system-level analysis and assessment consolidation.
 *
 * Performs genuine cross-repository analysis (dependency drift, extension/host
 * contracts, API contract mismatches, duplicated business logic, auth/CORS posture,
 * shared data model drift, architectural DB coupling, and CI/deployment parity)
 * and merges per-repo assessments into one consolidated v4.0.0 assessment object
 * preserving exact `<repo>/<path>:<line>` attribution.
 */

import { runReasoningLayer } from "../engine/reasoning.js";
import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../engine/schema.js";
import { triageAssessment } from "../engine/triage.js";
import { analyseArchitecture } from "../report/architecture.js";
import { buildInventory } from "../report/inventory.js";
import { analyseQuality } from "../report/quality.js";
import { analyseSurfaces } from "../report/surfaces.js";

function parseMajorVersion(raw) {
  const m = String(raw || "").match(/(\d+)(?:\.\d+)?/);
  return m ? Number.parseInt(m[1], 10) : null;
}

function jaccardSet(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Analyse cross-repository contracts, drift, coupling, and integration gaps.
 */
export function runCombinedSystemAnalysis({
  repositories = [],
  featureProfiles = [],
  relationships = null,
  commitSha = "default-branch",
}) {
  const start = Date.now();
  const items = [];
  if (repositories.length < 2) {
    return {
      scannerRun: {
        tool: "system-analysis",
        version: "4.1.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "Single repository assessment.",
      },
      evidence: [],
    };
  }

  const profileByName = new Map(featureProfiles.map((p) => [p.name, p]));
  const repoByName = new Map(repositories.map((r) => [r.name, r]));

  // 1. Cross-repository dependency major-version drift across shared runtime deps
  const depVersionsByPkg = new Map();
  for (const prof of featureProfiles) {
    for (const [dep, ver] of prof.externalDeps.entries()) {
      const major = parseMajorVersion(ver);
      if (major === null) continue;
      if (!depVersionsByPkg.has(dep)) depVersionsByPkg.set(dep, []);
      depVersionsByPkg.get(dep).push({ repo: prof.name, ver, major });
    }
  }
  for (const [dep, entries] of depVersionsByPkg.entries()) {
    if (entries.length < 2) continue;
    const majors = [...new Set(entries.map((e) => e.major))];
    if (majors.length >= 2) {
      const first = entries[0];
      const summary = entries.map((e) => `${e.repo} (${e.ver})`).join(" vs ");
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.1.0" },
          ruleId: "system-cross-repo-dep-drift",
          dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
          commitSha,
          path: `${first.repo}/package.json`,
          startLine: 1,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "medium",
          confidence: "high",
          title: `Shared dependency \`${dep}\` diverges by major version across the system`,
          summary: `Repositories in the same system declare incompatible major versions of \`${dep}\`: ${summary}.`,
          evidence: {
            related: entries.slice(1).map((e) => ({ path: `${e.repo}/package.json`, line: 1 })),
            consequence: "Runtime extension loading or shared host modules can break at ABI or API boundaries when dependencies drift across major versions.",
            recommendedAction: `Align \`${dep}\` onto a single compatible major version range across ${entries.map((e) => e.repo).join(" and ")}.`,
          },
        })
      );
    }
  }

  // 2. Extension / manifest contract alignment & host-stub parity
  for (const edge of relationships?.edges || []) {
    if (edge.status !== "confirmed" && edge.status !== "probable") continue;
    const pa = profileByName.get(edge.source);
    const pb = profileByName.get(edge.target);
    if (!pa || !pb) continue;

    // 2a. Verify API contract compatibility (method & endpoint path)
    const checkContracts = (caller, server) => {
      for (const call of caller.clientCalls) {
        const pathMatches = server.serverRoutes.filter((r) => r.route === call.route);
        if (pathMatches.length > 0 && pathMatches.every((r) => r.method !== "ANY" && r.method !== call.method)) {
          items.push(
            makeEvidenceItem({
              tool: { name: "system-analysis", version: "4.1.0" },
              ruleId: "system-api-contract-mismatch",
              dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
              commitSha,
              path: `${caller.name}/${call.path}`,
              startLine: call.line,
              classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
              severity: "high",
              confidence: "high",
              title: `HTTP method mismatch calling ${call.route} across repositories`,
              summary: `${caller.name}/${call.path}:${call.line} calls ${call.method} ${call.route}, whereas ${server.name} handles ${pathMatches[0].method} ${pathMatches[0].route}.`,
              evidence: {
                related: [{ path: `${server.name}/${pathMatches[0].path}`, line: pathMatches[0].line }],
                consequence: "Client requests fail at runtime with 404/405 responses across the frontend-backend boundary.",
                recommendedAction: `Align the HTTP method and route definition for \`${call.route}\` between ${caller.name} and ${server.name}.`,
              },
            })
          );
        }
      }
    };
    checkContracts(pa, pb);
    checkContracts(pb, pa);

    // 2b. Verify host-stub / extension manifest contract surface & broken alias references
    for (const [extProf, hostProf] of [[pa, pb], [pb, pa]]) {
      const extRepo = repoByName.get(extProf.name);
      if (!extRepo || extProf.aliasImports.length === 0) continue;
      const missingExports = extProf.aliasImports.filter((imp) => !hostProf.aliasExports.includes(imp));
      if (missingExports.length > 0 && hostProf.aliasExports.length > 0) {
        items.push(
          makeEvidenceItem({
            tool: { name: "system-analysis", version: "4.1.0" },
            ruleId: "system-extension-contract-drift",
            dimension: DIMENSIONS.TYPE_CORRECTNESS,
            commitSha,
            path: `${extProf.name}/tsconfig.json`,
            startLine: 1,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "medium",
            confidence: "medium",
            title: "Extension alias imports missing from host repository exports",
            summary: `${extProf.name} imports host aliases (${missingExports.slice(0, 4).join(", ")}) that were not resolved in ${hostProf.name}'s tsconfig alias root.`,
            evidence: {
              related: [{ path: `${hostProf.name}/tsconfig.json`, line: 1 }],
              consequence: "Extensions typecheck against local stubs cleanly but fail module resolution inside the live host runtime.",
              recommendedAction: `Verify exported runtime module paths in ${hostProf.name} match ${extProf.name}'s stubbed \`tsconfig.json\` aliases.`,
            },
          })
        );
      }
    }

    // 2c. Shared data model field drift across repositories
    for (const ma of pa.dataModels) {
      for (const mb of pb.dataModels) {
        if (ma.name !== mb.name) continue;
        const overlap = ma.fields.filter((f) => mb.fields.includes(f));
        const onlyA = ma.fields.filter((f) => !mb.fields.includes(f));
        const onlyB = mb.fields.filter((f) => !ma.fields.includes(f));
        if (overlap.length >= 2 && (onlyA.length >= 2 || onlyB.length >= 2)) {
          items.push(
            makeEvidenceItem({
              tool: { name: "system-analysis", version: "4.1.0" },
              ruleId: "system-data-model-drift",
              dimension: DIMENSIONS.TYPE_CORRECTNESS,
              commitSha,
              path: `${pa.name}/${ma.path}`,
              startLine: 1,
              classification: CLASSIFICATIONS.INFERRED_RISK,
              severity: "medium",
              confidence: "medium",
              title: `Shared data model \`${ma.rawName}\` has diverging fields across repositories`,
              summary: `${pa.name}/${ma.path} and ${pb.name}/${mb.path} share \`${ma.rawName}\` (${overlap.join(", ")}) but diverge on extra fields (${[...onlyA, ...onlyB].slice(0, 5).join(", ")}).`,
              evidence: {
                related: [{ path: `${pb.name}/${mb.path}`, line: 1 }],
                consequence: "Serialised payloads silently drop or misread fields across service boundaries.",
                recommendedAction: `Consolidate the shared \`${ma.rawName}\` contract definition or validate boundary DTO mapping cleanly.`,
              },
            })
          );
          break;
        }
      }
    }

    // 2d. Auth / CORS posture inconsistency across connected repositories
    if (pa.authMechanisms.length > 0 && pb.authMechanisms.length > 0) {
      const aSet = new Set(pa.authMechanisms);
      const bSet = new Set(pb.authMechanisms);
      if (aSet.has("cookie-session") && !bSet.has("cookie-session") && bSet.has("bearer-header")) {
        items.push(
          makeEvidenceItem({
            tool: { name: "system-analysis", version: "4.1.0" },
            ruleId: "system-auth-inconsistency",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            commitSha,
            path: `${pa.name}/package.json`,
            startLine: 1,
            classification: CLASSIFICATIONS.INFERRED_RISK,
            severity: "high",
            confidence: "medium",
            title: "Authentication transport mismatch across connected repositories (cookie vs bearer header)",
            summary: `${pa.name} uses cookie-based session transport while connected service ${pb.name} expects Bearer header auth.`,
            evidence: {
              related: [{ path: `${pb.name}/package.json`, line: 1 }],
              consequence: "Authenticated requests fail at integration boundaries or prompt insecure CORS workarounds.",
              recommendedAction: "Standardise authentication token forwarding across the connected repositories.",
            },
          })
        );
      }
    }
    const corsLocs = [...pa.corsWildcardLocations.map((l) => `${pa.name}/${l}`), ...pb.corsWildcardLocations.map((l) => `${pb.name}/${l}`)];
    if (corsLocs.length > 0 && (pa.authMechanisms.length > 0 || pb.authMechanisms.length > 0)) {
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.1.0" },
          ruleId: "system-auth-inconsistency",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path: corsLocs[0],
          startLine: 1,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "Wildcard CORS (`*`) enabled in an authenticated multi-repository system",
          summary: `Found wildcard Access-Control-Allow-Origin configuration alongside authenticated routes (${corsLocs[0]}).`,
          evidence: {
            consequence: "Permits arbitrary web origins to query API responses unless strictly token-gated and intentional.",
            recommendedAction: "Restrict CORS allowed origins to explicit deployed frontend hostnames.",
          },
        })
      );
    }

    // 2e. Shared DB table writes across independent services (architectural coupling)
    const sharedWrites = pa.dbTablesWritten.filter((t) => pb.dbTablesWritten.includes(t));
    if (sharedWrites.length > 0) {
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.1.0" },
          ruleId: "system-architectural-coupling",
          dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
          commitSha,
          path: `${pa.name}/package.json`,
          startLine: 1,
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          confidence: "medium",
          title: `Multiple services write directly to shared database tables (${sharedWrites.slice(0, 3).join(", ")})`,
          summary: `${pa.name} and ${pb.name} both issue direct SQL mutations against ${sharedWrites.join(", ")}.`,
          evidence: {
            related: [{ path: `${pb.name}/package.json`, line: 1 }],
            consequence: "Schema migrations or invariants enforced in one repository can be bypassed by direct table writes from the peer service.",
            recommendedAction: "Assign a single service to own mutations on shared tables and expose changes over a versioned interface.",
          },
        })
      );
    }

    // 2f. Duplicated non-boilerplate business logic
    if (!pa.isLibraryCandidate && !pb.isLibraryCandidate) {
      const blockOverlap = jaccardSet(pa.blockShingles, pb.blockShingles);
      if (blockOverlap >= 0.45 && pa.blockShingles.size >= 8 && pb.blockShingles.size >= 8) {
        items.push(
          makeEvidenceItem({
            tool: { name: "system-analysis", version: "4.1.0" },
            ruleId: "system-duplicated-business-logic",
            dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
            commitSha,
            path: `${pa.name}/package.json`,
            startLine: 1,
            classification: CLASSIFICATIONS.RECOMMENDED_SIMPLIFICATION,
            severity: "medium",
            confidence: "medium",
            title: `Substantial non-boilerplate logic overlap between ${pa.name} and ${pb.name}`,
            summary: `Normalised code-block fingerprinting measured ${Math.round(blockOverlap * 100)}% domain logic overlap between ${pa.name} and ${pb.name}.`,
            evidence: {
              related: [{ path: `${pb.name}/package.json`, line: 1 }],
              consequence: "Bug fixes and domain rule changes must be applied in duplicate across separate repositories.",
              recommendedAction: "Extract shared pure domain helpers or schemas into a versioned shared module.",
            },
          })
        );
      }
    }
  }

  // 3. System-wide CI & verification parity (e.g., extension runs CI + Vitest while host fails `npm test`)
  const ciStates = repositories.map((repo) => {
    const q = analyseQuality({ paths: repo.paths || [], files: repo.files || {} });
    const pkg = (() => {
      try {
        return JSON.parse(repo.files?.["package.json"] || "{}");
      } catch {
        return {};
      }
    })();
    const hasPlaceholderTest = /no test specified/i.test(pkg?.scripts?.test || "");
    const runsCiTests = Boolean(q.ciGates?.runsTests) && !hasPlaceholderTest;
    return { name: repo.name, runsCiTests, hasPlaceholderTest };
  });
  const passingCi = ciStates.filter((s) => s.runsCiTests);
  const weakCi = ciStates.filter((s) => !s.runsCiTests);
  if (passingCi.length > 0 && weakCi.length > 0) {
    items.push(
      makeEvidenceItem({
        tool: { name: "system-analysis", version: "4.1.0" },
        ruleId: "system-integration-env-gap",
        dimension: DIMENSIONS.TESTING_CI,
        commitSha,
        path: `${weakCi[0].name}/package.json`,
        startLine: 1,
        classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
        severity: "medium",
        confidence: "high",
        title: "Uneven CI test verification across repositories in the same software system",
        summary: `${passingCi.map((r) => r.name).join(", ")} run automated test gates cleanly, while ${weakCi.map((r) => r.name).join(", ")} lack working test execution or integration contract checks.`,
        evidence: {
          related: passingCi.map((r) => ({ path: `${r.name}/package.json`, line: 1 })),
          consequence: "Extension changes verified in isolation can still break host runtime loading or contract assumptions without system-level verification.",
          recommendedAction: `Add working automated test execution in ${weakCi.map((r) => r.name).join(", ")} and test shared host-extension contracts in CI.`,
        },
      })
    );
  }

  return {
    scannerRun: {
      tool: "system-analysis",
      version: "4.1.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - start,
      findingsCount: items.length,
    },
    evidence: items,
  };
}

/**
 * Consolidate N per-repo assessments + system-level findings + relationship graph
 * into ONE unified v4.0.0 assessment object consumed by buildReport / renderReportPdf.
 */
export async function consolidateMultiRepoAssessment({
  submission,
  relationships,
  perRepoAssessments = [],
  systemAnalysis = null,
}) {
  const repos = submission?.repositories || [];
  const mergedPaths = [];
  const mergedFiles = {};
  const mergedFileRoles = {};
  const mergedLanguages = new Set();
  const mergedFrameworks = new Set();
  const mergedPackageManagers = new Set();
  const mergedScannerRuns = [];
  const mergedRawEvidence = [];
  let totalSourceFiles = 0;
  let totalTestFiles = 0;
  let totalBytes = 0;
  let anyTruncated = false;

  for (let idx = 0; idx < repos.length; idx++) {
    const repo = repos[idx];
    const prefix = repos.length > 1 ? `${repo.name}/` : "";
    const ass = perRepoAssessments[idx];
    for (const p of repo.paths || []) mergedPaths.push(`${prefix}${p}`);
    for (const [k, v] of Object.entries(repo.files || {})) mergedFiles[`${prefix}${k}`] = v;
    totalBytes += repo.bytesRead || 0;
    if (repo.truncated) anyTruncated = true;

    if (ass) {
      totalSourceFiles += ass.sourceFiles || 0;
      totalTestFiles += ass.testFiles || 0;
      for (const l of ass.profile?.languages || []) mergedLanguages.add(l);
      for (const f of ass.profile?.frameworks || []) mergedFrameworks.add(f);
      for (const pm of ass.profile?.packageManagers || []) mergedPackageManagers.add(pm);
      for (const [fp, role] of Object.entries(ass.profile?.fileRoles || {})) {
        mergedFileRoles[`${prefix}${fp}`] = role;
      }
      for (const run of ass.scannerRuns || []) {
        mergedScannerRuns.push({
          ...run,
          repository: repo.name,
        });
      }
      for (const item of ass.triaged?.items || []) {
        mergedRawEvidence.push({
          ...item,
          path: item.path ? `${prefix}${item.path}` : repo.name,
          evidence: {
            ...(item.evidence || {}),
            related: Array.isArray(item.evidence?.related)
              ? item.evidence.related.map((r) =>
                  typeof r === "string" ? `${prefix}${r}` : { ...r, path: `${prefix}${r.path}` }
                )
              : [],
          },
        });
      }
    }
  }

  if (systemAnalysis) {
    mergedScannerRuns.push(systemAnalysis.scannerRun);
    mergedRawEvidence.push(...(systemAnalysis.evidence || []));
  }

  const primary = perRepoAssessments[0];
  const mergedProfile = {
    ...(primary?.profile || {}),
    languages: [...mergedLanguages],
    frameworks: [...mergedFrameworks],
    packageManagers: [...mergedPackageManagers],
    fileRoles: mergedFileRoles,
    applicationType: primary?.profile?.applicationType || "web-app",
  };

  const mergedTree = { paths: mergedPaths, files: mergedFiles, bytesRead: totalBytes, truncated: anyTruncated };
  const quality = analyseQuality(mergedTree);
  const architecture = analyseArchitecture(mergedTree);
  const surfaces = analyseSurfaces(mergedTree);
  const inventory = buildInventory(mergedTree);

  const triaged = triageAssessment({
    profile: mergedProfile,
    scannerRuns: mergedScannerRuns,
    rawEvidence: mergedRawEvidence,
    files: mergedFiles,
    quality,
    inventory,
    architecture,
    surfaces,
    testsSummary: { testFiles: totalTestFiles, sourceFiles: totalSourceFiles, truncated: anyTruncated },
    commitSha: primary?.commitSha || "default-branch",
  });

  // Preserve per-repo positive workingWell plus multi-repo relationship confirmation
  if (repos.length > 1 && relationships?.systemCoherent) {
    triaged.workingWell.unshift(
      `Observable structural contracts link ${repos.map((r) => r.name).join(" and ")} cleanly into one software system.`
    );
  }

  const reasoning = await runReasoningLayer({ profile: mergedProfile, triaged, allowExternalLlm: false });

  // Build subsystem/repo-faithful diagram model for multi-repo systems
  const systemNodes = repos.map((r, idx) => ({
    id: r.name,
    label: r.name,
    detail: `${(r.paths || []).length} files (${perRepoAssessments[idx]?.profile?.applicationType || "component"})`,
    fileCount: (r.paths || []).length,
  }));
  const systemEdges = (relationships?.edges || [])
    .filter((e) => e.status === "confirmed" || e.status === "probable")
    .map((e) => [e.source, e.target]);

  const productModel = {
    ...(primary?.productModel || {}),
    responsibilities: repos.length > 1
      ? { nodes: systemNodes, edges: systemEdges }
      : primary?.productModel?.responsibilities,
  };

  return {
    version: "4.1.0",
    commitSha: primary?.commitSha || "default-branch",
    assessmentProfile: primary?.assessmentProfile || "standard-79",
    profile: mergedProfile,
    scannerRuns: mergedScannerRuns,
    triaged,
    reasoning,
    quality,
    inventory,
    architecture,
    surfaces,
    productModel,
    project: {
      isMultiRepo: repos.length > 1,
      repositoryCount: repos.length,
      repositories: repos.map((r, i) => ({
        name: r.name,
        sourceKind: r.sourceKind,
        commitSha: perRepoAssessments[i]?.commitSha || null,
        filesRead: Object.keys(r.files || {}).length,
        treeFiles: (r.paths || []).length,
      })),
      relationships,
      systemFindingsCount: systemAnalysis?.evidence?.length || 0,
    },
    sourceFiles: totalSourceFiles,
    testFiles: totalTestFiles,
    resourceMetrics: primary?.resourceMetrics || null,
  };
}
