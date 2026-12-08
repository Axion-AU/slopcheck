/* Combined multi-repository system-level analysis and assessment consolidation.
 *
 * Performs genuine cross-repository analysis (dependency drift, extension/host
 * contracts, API contract mismatches, duplicated business logic, auth/CORS posture,
 * shared data model drift, architectural DB coupling, and CI/deployment parity)
 * and merges per-repo assessments into one consolidated v4.0.0 assessment object
 * preserving exact `<repo>/<path>:<line>` attribution.
 */

import { computeLanguageCoverage } from "../engine/classify.js";
import { runReasoningLayer } from "../engine/reasoning.js";
import { CLASSIFICATIONS, DIMENSIONS, SCANNER_STATUS, makeEvidenceItem } from "../engine/schema.js";
import { triageAssessment } from "../engine/triage.js";
import { analyseArchitecture } from "../report/architecture.js";
import { buildInventory } from "../report/inventory.js";
import { analyseQuality } from "../report/quality.js";
import { analyseSurfaces } from "../report/surfaces.js";

function compareRepoNames(a, b) {
  const ka = String(a || "").toLowerCase();
  const kb = String(b || "").toLowerCase();
  if (ka < kb) return -1;
  if (ka > kb) return 1;
  return String(a || "").localeCompare(String(b || ""));
}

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
        version: "4.2.0",
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "Single repository assessment.",
      },
      evidence: [],
    };
  }

  const orderedRepos = [...repositories].sort((a, b) => compareRepoNames(a.name, b.name));
  const orderedProfiles = [...featureProfiles].sort((a, b) => compareRepoNames(a.name, b.name));
  const profileByName = new Map(orderedProfiles.map((p) => [p.name, p]));
  const repoByName = new Map(orderedRepos.map((r) => [r.name, r]));
  const edgeList = [...(relationships?.edges || [])].sort((a, b) => compareRepoNames(a.pairKey, b.pairKey));

  const sharedRuntimeBoundary = (e) =>
    Array.isArray(e?.structuralKinds) &&
    e.structuralKinds.some((k) => k === "host_stub_contract" || k === "manifest_contract" || k === "local_workspace_dependency");

  // 1. Cross-repository dependency major-version drift (scope-aware)
  // Distinguish runtime/peer dependencies from compile-time @types/* declarations and dev/build tooling.
  const depVersionsByPkg = new Map();
  for (const prof of orderedProfiles) {
    for (const dep of [...prof.externalDeps.keys()].sort()) {
      const ver = prof.externalDeps.get(dep);
      const meta = prof.externalDepsMeta?.get(dep);
      const scope = meta?.scope || (/^@types\//.test(dep) ? "types" : "runtime");
      const major = parseMajorVersion(ver);
      if (major === null) continue;
      if (!depVersionsByPkg.has(dep)) depVersionsByPkg.set(dep, []);
      depVersionsByPkg.get(dep).push({ repo: prof.name, ver, major, scope, field: meta?.field || "dependencies" });
    }
  }
  for (const dep of [...depVersionsByPkg.keys()].sort()) {
    const entries = depVersionsByPkg.get(dep).sort((a, b) => compareRepoNames(a.repo, b.repo));
    if (entries.length < 2) continue;
    const majors = [...new Set(entries.map((e) => e.major))];
    if (majors.length < 2) continue;

    const hasRuntimeOrPeer = entries.some((e) => e.scope === "runtime" || e.scope === "peer");
    const allTypes = entries.every((e) => e.scope === "types");
    const first = entries[0];
    const summary = entries.map((e) => `${e.repo} (${e.ver}, ${e.field})`).join(" vs ");

    if (allTypes) {
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.2.0" },
          ruleId: "system-cross-repo-types-drift",
          dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
          commitSha,
          path: `${first.repo}/package.json`,
          startLine: 1,
          classification: CLASSIFICATIONS.OBSERVATION,
          severity: "low",
          confidence: "high",
          title: `TypeScript declaration package \`${dep}\` differs by major version across repositories`,
          summary: `Compile-time type declarations for \`${dep}\` differ across repositories (${summary}). Type-only declaration packages do not ship runtime code or create native ABI incompatibility.`,
          evidence: {
            related: entries.slice(1).map((e) => ({ path: `${e.repo}/package.json`, line: 1 })),
            consequence: "Affects compile-time TypeScript type-checking only if host and extension source trees are compiled together; runtime execution is unaffected.",
            recommendedAction: `Align \`${dep}\` if compiling ${entries.map((e) => e.repo).join(" and ")} in a shared TypeScript build; no runtime action required.`,
          },
        })
      );
      continue;
    }

    if (!hasRuntimeOrPeer) {
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.2.0" },
          ruleId: "system-cross-repo-dev-dep-drift",
          dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
          commitSha,
          path: `${first.repo}/package.json`,
          startLine: 1,
          classification: CLASSIFICATIONS.OBSERVATION,
          severity: "low",
          confidence: "high",
          title: `Development/build tool \`${dep}\` differs by major version across repositories`,
          summary: `Non-runtime tooling dependency \`${dep}\` differs across repositories (${summary}); this does not alter production extension execution.`,
          evidence: {
            related: entries.slice(1).map((e) => ({ path: `${e.repo}/package.json`, line: 1 })),
            consequence: "Contributor build, lint, or test output may differ slightly between repositories without affecting runtime compatibility.",
            recommendedAction: `Optionally align \`${dep}\` across ${entries.map((e) => e.repo).join(" and ")} for consistent developer tooling.`,
          },
        })
      );
      continue;
    }

    const hasSharedRuntime = edgeList.some(
      (e) =>
        (e.status === "confirmed" || e.status === "probable") &&
        sharedRuntimeBoundary(e) &&
        entries.some((x) => x.repo === e.source) &&
        entries.some((x) => x.repo === e.target)
    );
    items.push(
      makeEvidenceItem({
        tool: { name: "system-analysis", version: "4.2.0" },
        ruleId: "system-cross-repo-dep-drift",
        dimension: DIMENSIONS.DEPENDENCIES_LICENCES,
        commitSha,
        path: `${first.repo}/package.json`,
        startLine: 1,
        classification: hasSharedRuntime ? CLASSIFICATIONS.CONFIRMED_DEFECT : CLASSIFICATIONS.OBSERVATION,
        severity: hasSharedRuntime ? "medium" : "low",
        confidence: hasSharedRuntime ? "high" : "medium",
        title: hasSharedRuntime
          ? `Shared runtime dependency \`${dep}\` diverges by major version across host/extension boundary`
          : `Connected services declare different major versions of runtime package \`${dep}\``,
        summary: hasSharedRuntime
          ? `Modules sharing an in-process/host runtime boundary declare incompatible major versions of \`${dep}\`: ${summary}.`
          : `Connected repositories declare different major versions of \`${dep}\` (${summary}); acceptable if deployed as independent processes/services.`,
        evidence: {
          related: entries.slice(1).map((e) => ({ path: `${e.repo}/package.json`, line: 1 })),
          consequence: hasSharedRuntime
            ? "In-process extension loading or shared host modules can fail or misbehave at runtime when shared package major APIs diverge."
            : "Usually benign across separate process boundaries, though shared helper behaviour may differ.",
          recommendedAction: hasSharedRuntime
            ? `Align \`${dep}\` onto one compatible major version range across ${entries.map((e) => e.repo).join(" and ")}.`
            : `Confirm ${entries.map((e) => e.repo).join(" and ")} run in separate processes rather than loading shared modules in-process.`,
        },
      })
    );
  }

  // 2. Contract, auth/CORS, model drift, coupling, and logic checks strictly along verified relationships
  for (const edge of edgeList) {
    if (edge.status !== "confirmed" && edge.status !== "probable") continue;
    const pa = profileByName.get(edge.source);
    const pb = profileByName.get(edge.target);
    if (!pa || !pb) continue;

    const kinds = new Set(edge.structuralKinds || []);
    const hasApiLink = kinds.has("api_contract");
    const hasHostExtLink = kinds.has("host_stub_contract") || kinds.has("manifest_contract");

    // 2a. API contract HTTP method verification (only where non-generic routes overlap)
    if (hasApiLink) {
      const checkContracts = (caller, server) => {
        for (const call of caller.clientCalls) {
          const pathMatches = server.serverRoutes.filter((r) => r.route === call.route);
          if (pathMatches.length > 0 && pathMatches.every((r) => r.method !== "ANY" && r.method !== call.method)) {
            items.push(
              makeEvidenceItem({
                tool: { name: "system-analysis", version: "4.2.0" },
                ruleId: "system-api-contract-mismatch",
                dimension: DIMENSIONS.ARCHITECTURE_COMPLEXITY,
                commitSha,
                path: `${caller.name}/${call.path}`,
                startLine: call.line,
                classification: CLASSIFICATIONS.INFERRED_RISK,
                severity: "high",
                confidence: "medium",
                title: `Potential HTTP method mismatch on ${call.route} between ${caller.name} and ${server.name}`,
                summary: `${caller.name}/${call.path}:${call.line} calls ${call.method} ${call.route}, whereas ${server.name} handles ${pathMatches[0].method} ${pathMatches[0].route} (verify base URL routing).`,
                evidence: {
                  related: [{ path: `${server.name}/${pathMatches[0].path}`, line: pathMatches[0].line }],
                  consequence: "If client calls route to this server endpoint without a gateway rewrite, requests will fail with 404/405.",
                  recommendedAction: `Verify gateway routing and align HTTP methods for \`${call.route}\` between ${caller.name} and ${server.name}.`,
                },
              })
            );
          }
        }
      };
      checkContracts(pa, pb);
      checkContracts(pb, pa);
    }

    // 2b. Extension alias resolution parity (only when host_stub_contract / manifest_contract exists)
    if (hasHostExtLink) {
      for (const [extProf, hostProf] of [[pa, pb], [pb, pa]]) {
        const extRepo = repoByName.get(extProf.name);
        if (!extRepo || extProf.aliasImports.length === 0 || hostProf.aliasExports.length === 0) continue;
        const missingExports = extProf.aliasImports.filter((imp) => !hostProf.aliasExports.includes(imp));
        if (missingExports.length > 0 && missingExports.length < extProf.aliasImports.length) {
          items.push(
            makeEvidenceItem({
              tool: { name: "system-analysis", version: "4.2.0" },
              ruleId: "system-extension-contract-drift",
              dimension: DIMENSIONS.TYPE_CORRECTNESS,
              commitSha,
              path: `${extProf.name}/tsconfig.json`,
              startLine: 1,
              classification: CLASSIFICATIONS.INFERRED_RISK,
              severity: "medium",
              confidence: "medium",
              title: "Some extension alias imports did not match host tsconfig alias files",
              summary: `${extProf.name} references alias path(s) (${missingExports.slice(0, 4).join(", ")}) not directly found in ${hostProf.name}'s tsconfig alias root; verify runtime loader mapping.`,
              evidence: {
                related: [{ path: `${hostProf.name}/tsconfig.json`, line: 1 }],
                consequence: "Extensions may typecheck against stubs cleanly yet fail module resolution if runtime loader aliases differ.",
                recommendedAction: `Verify runtime module resolution paths in ${hostProf.name} cover ${missingExports.slice(0, 3).join(", ")}.`,
              },
            })
          );
        }
      }
    }

    // 2c. Shared non-generic data model field drift across repositories
    for (const ma of pa.dataModels) {
      for (const mb of pb.dataModels) {
        if (ma.name !== mb.name) continue;
        const overlap = ma.fields.filter((f) => mb.fields.includes(f));
        const onlyA = ma.fields.filter((f) => !mb.fields.includes(f));
        const onlyB = mb.fields.filter((f) => !ma.fields.includes(f));
        if (overlap.length >= 2 && (onlyA.length >= 2 || onlyB.length >= 2)) {
          items.push(
            makeEvidenceItem({
              tool: { name: "system-analysis", version: "4.2.0" },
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
                consequence: "Serialised payloads may silently drop or misread fields across repository boundaries.",
                recommendedAction: `Check whether \`${ma.rawName}\` intentionally projects distinct DTO fields or should share a boundary schema.`,
              },
            })
          );
          break;
        }
      }
    }

    // 2d. Auth / CORS posture across connected repositories
    if (pa.authMechanisms.length > 0 && pb.authMechanisms.length > 0) {
      const aSet = new Set(pa.authMechanisms);
      const bSet = new Set(pb.authMechanisms);
      const hasCookieBearerSplit =
        (aSet.has("cookie-session") && !bSet.has("cookie-session") && bSet.has("bearer-header")) ||
        (bSet.has("cookie-session") && !aSet.has("cookie-session") && aSet.has("bearer-header"));
      if (hasCookieBearerSplit) {
        items.push(
          makeEvidenceItem({
            tool: { name: "system-analysis", version: "4.2.0" },
            ruleId: "system-auth-inconsistency",
            dimension: DIMENSIONS.SECRETS_SECURITY,
            commitSha,
            path: `${pa.name}/package.json`,
            startLine: 1,
            classification: hasApiLink ? CLASSIFICATIONS.INFERRED_RISK : CLASSIFICATIONS.OBSERVATION,
            severity: hasApiLink ? "medium" : "low",
            confidence: "medium",
            title: hasApiLink
              ? "Cookie session and Bearer token auth mechanisms span linked API boundary"
              : "Connected repositories use different auth mechanisms (cookie vs bearer)",
            summary: hasApiLink
              ? `${pa.name} and ${pb.name} appear linked by API calls while using different session/token transports; verify credential handoff.`
              : `${pa.name} and ${pb.name} implement both cookie sessions and bearer tokens, which commonly coexist when serving web UI and machine API clients separately.`,
            evidence: {
              related: [{ path: `${pb.name}/package.json`, line: 1 }],
              consequence: hasApiLink
                ? "Misaligned auth headers or cookie forwarding across client/server boundaries can break requests or weaken CSRF posture."
                : "Likely intentional dual-transport design; no boundary incompatibility proven.",
              recommendedAction: "Confirm expected token forwarding / BFF boundary between client and API.",
            },
          })
        );
      }
    }

    const credCorsLocs = [
      ...(pa.corsCredentialedWildcardLocations || []).map((l) => `${pa.name}/${l}`),
      ...(pb.corsCredentialedWildcardLocations || []).map((l) => `${pb.name}/${l}`),
    ];
    const plainCorsLocs = [
      ...(pa.corsWildcardLocations || []).map((l) => `${pa.name}/${l}`),
      ...(pb.corsWildcardLocations || []).map((l) => `${pb.name}/${l}`),
    ];
    if (credCorsLocs.length > 0) {
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.2.0" },
          ruleId: "system-auth-inconsistency",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path: credCorsLocs[0],
          startLine: 1,
          classification: CLASSIFICATIONS.CONFIRMED_DEFECT,
          severity: "high",
          confidence: "high",
          title: "Wildcard CORS (`*`) paired with credentialed requests",
          summary: `Found wildcard Access-Control-Allow-Origin configuration alongside credential/cookie configuration (${credCorsLocs[0]}).`,
          evidence: {
            consequence: "Allows arbitrary origins or violates browser credential CORS rules on authenticated endpoints.",
            recommendedAction: "Restrict CORS allowed origins to explicit trusted hostnames.",
          },
        })
      );
    } else if (plainCorsLocs.length > 0 && (pa.authMechanisms.length > 0 || pb.authMechanisms.length > 0)) {
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.2.0" },
          ruleId: "system-auth-inconsistency",
          dimension: DIMENSIONS.SECRETS_SECURITY,
          commitSha,
          path: plainCorsLocs[0],
          startLine: 1,
          classification: CLASSIFICATIONS.INFERRED_RISK,
          severity: "medium",
          confidence: "medium",
          title: "Wildcard CORS (`*`) configured in repository that also handles authentication",
          summary: `Found \`Access-Control-Allow-Origin: *\` (${plainCorsLocs[0]}). Verify whether authenticated endpoints share this CORS middleware or only public assets do.`,
          evidence: {
            consequence: "Over-broad CORS on private endpoints allows untrusted sites to read non-credentialed or bearer-fetched responses.",
            recommendedAction: "Scope wildcard CORS strictly to public routes and use an origin allowlist for authenticated routes.",
          },
        })
      );
    }

    // 2e. Shared DB table writes across services
    const sharedWrites = pa.dbTablesWritten.filter((t) => pb.dbTablesWritten.includes(t));
    if (sharedWrites.length > 0) {
      items.push(
        makeEvidenceItem({
          tool: { name: "system-analysis", version: "4.2.0" },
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
            tool: { name: "system-analysis", version: "4.2.0" },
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

  // 3. System-wide CI & verification parity
  const ciStates = orderedRepos.map((repo) => {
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
        tool: { name: "system-analysis", version: "4.2.0" },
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
      version: "4.2.0",
      status: SCANNER_STATUS.OK,
      durationMs: Date.now() - start,
      findingsCount: items.length,
    },
    evidence: items,
  };
}

function buildOrderIndependentSystemProfile(orderedEntries) {
  const mergedLanguages = new Set();
  const mergedFrameworks = new Set();
  const mergedPackageManagers = new Set();
  const mergedFileRoles = {};
  const mergedRoleCounts = {
    production: 0,
    test: 0,
    fixture: 0,
    "verification-script": 0,
    "docs-template": 0,
    "framework-entrypoint": 0,
    "data-static": 0,
    "generated-build": 0,
  };
  const charById = new Map();
  const docFeaturesSet = new Set();
  const mergedApplicable = {};
  let workspaces = false;

  for (const { repo, assessment, prefix } of orderedEntries) {
    const prof = assessment?.profile || {};
    for (const l of prof.languages || []) mergedLanguages.add(l);
    for (const f of prof.frameworks || []) mergedFrameworks.add(f);
    for (const pm of prof.packageManagers || []) mergedPackageManagers.add(pm);
    if (prof.workspaces) workspaces = true;
    for (const feat of prof.documentedFeatures || []) docFeaturesSet.add(feat);
    for (const [role, cnt] of Object.entries(prof.roleCounts || {})) {
      mergedRoleCounts[role] = (mergedRoleCounts[role] || 0) + Number(cnt || 0);
    }
    for (const [fp, role] of Object.entries(prof.fileRoles || {})) {
      mergedFileRoles[`${prefix}${fp}`] = role;
    }
    for (const c of prof.characteristics || []) {
      if (!charById.has(c.id)) {
        charById.set(c.id, { ...c, evidence: `${repo.name}: ${c.evidence}` });
      }
    }
    for (const [checkKey, checkVal] of Object.entries(prof.applicableChecks || {})) {
      if (!mergedApplicable[checkKey] || checkVal?.applicable) {
        mergedApplicable[checkKey] = checkVal;
      }
    }
  }

  const characteristics = [...charById.values()].sort((a, b) => compareRepoNames(a.id, b.id));
  const hasChar = (id) => charById.has(id);
  const memberTypes = new Set(orderedEntries.map((e) => e.assessment?.profile?.applicationType).filter(Boolean));

  let applicationType = "web-app";
  if (hasChar("chat-bot-interface") && (hasChar("dynamic-plugin-host") || memberTypes.has("modular-bot-platform") || memberTypes.has("extension-plugin-repo"))) {
    applicationType = "modular-bot-platform";
  } else if (hasChar("chat-bot-interface")) {
    applicationType = "chat-bot-service";
  } else if (memberTypes.has("civic-governance-app") && !hasChar("payment-integration")) {
    applicationType = "civic-governance-app";
  } else if (hasChar("payment-integration") && (hasChar("web-frontend") || hasChar("http-api-server"))) {
    applicationType = "commercial-saas-web";
  } else if (hasChar("web-frontend")) {
    applicationType = "web-app";
  } else if (hasChar("http-api-server")) {
    applicationType = "api-service";
  } else if (hasChar("extension-module-pack")) {
    applicationType = "extension-plugin-repo";
  } else if (hasChar("cli-entrypoint")) {
    applicationType = "cli-application";
  } else if (hasChar("reusable-library")) {
    applicationType = "developer-library-cli";
  }

  const languages = [...mergedLanguages].sort();
  const languageCoverage = computeLanguageCoverage(languages);

  return {
    languages,
    languageCoverage,
    frameworks: [...mergedFrameworks].sort(),
    packageManagers: [...mergedPackageManagers].sort(),
    workspaces,
    applicationType,
    characteristics,
    interfacePurpose: orderedEntries.length > 1 && applicationType === "modular-bot-platform"
      ? "bot-platform-with-extensions"
      : orderedEntries[0]?.assessment?.profile?.interfacePurpose || "web-app-workspace",
    documentedFeatures: [...docFeaturesSet].slice(0, 6),
    tsconfig: orderedEntries.find((e) => e.assessment?.profile?.tsconfig?.present)?.assessment?.profile?.tsconfig || {
      present: false,
      effectiveStrict: null,
      extendsChain: [],
      pathsAliases: {},
      baseUrl: null,
    },
    fileRoles: mergedFileRoles,
    roleCounts: mergedRoleCounts,
    applicableChecks: mergedApplicable,
  };
}

/**
 * Compute a canonical 64-hex SHA-256 digest over constituent repository revisions,
 * archive digests, and tree dimensions so multi-repository system snapshots have a real integrity hash.
 */
export async function computeSystemSnapshotDigest(repositories = []) {
  const canonical = [...repositories]
    .sort((a, b) => compareRepoNames(a?.name || a?.id, b?.name || b?.id))
    .map((r) => ({
      name: String(r?.name || r?.id || ""),
      sourceKind: String(r?.sourceKind || "github"),
      commitSha: String(r?.commitSha || ""),
      archiveSha256: String(r?.archiveSha256 || r?.tree?.archiveSha256 || ""),
      treeFiles: Number(r?.treeFiles ?? r?.paths?.length ?? r?.tree?.paths?.length ?? 0),
      bytesRead: Number(r?.bytesRead ?? r?.tree?.bytesRead ?? 0),
    }));
  const bytes = new TextEncoder().encode(JSON.stringify(canonical));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Consolidate N per-repo assessments + system-level findings + relationship graph
 * into ONE unified permutation-invariant v4.2.0 assessment object preserving `<repo>/<path>:<line>`.
 */
export async function consolidateMultiRepoAssessment({
  submission,
  relationships,
  perRepoAssessments = [],
  systemAnalysis = null,
}) {
  const rawRepos = submission?.repositories || [];
  const paired = rawRepos.map((repo, idx) => ({
    repo,
    assessment: perRepoAssessments[idx] || null,
  }));
  paired.sort((a, b) => compareRepoNames(a.repo?.name, b.repo?.name));

  const orderedEntries = paired.map(({ repo, assessment }) => ({
    repo,
    assessment,
    prefix: paired.length > 1 ? `${repo.name}/` : "",
  }));

  const mergedPaths = [];
  const mergedFiles = {};
  const mergedScannerRuns = [];
  const mergedRawEvidence = [];
  let totalSourceFiles = 0;
  let totalTestFiles = 0;
  let totalBytes = 0;
  let anyTruncated = false;

  for (const { repo, assessment, prefix } of orderedEntries) {
    for (const p of [...(repo.paths || [])].sort()) mergedPaths.push(`${prefix}${p}`);
    for (const k of Object.keys(repo.files || {}).sort()) mergedFiles[`${prefix}${k}`] = repo.files[k];
    totalBytes += repo.bytesRead || 0;
    if (repo.truncated) anyTruncated = true;

    if (assessment) {
      totalSourceFiles += assessment.sourceFiles || 0;
      totalTestFiles += assessment.testFiles || 0;
      for (const run of assessment.scannerRuns || []) {
        mergedScannerRuns.push({
          ...run,
          repository: repo.name,
        });
      }
      for (const item of assessment.triaged?.items || []) {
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

  mergedRawEvidence.sort((a, b) =>
    compareRepoNames(a.ruleId, b.ruleId) ||
    compareRepoNames(a.path, b.path) ||
    ((a.startLine || 0) - (b.startLine || 0))
  );

  const mergedProfile = buildOrderIndependentSystemProfile(orderedEntries);
  const revisionSummary = orderedEntries.length === 1
    ? orderedEntries[0]?.assessment?.commitSha || "default-branch"
    : orderedEntries
        .map((e) => `${e.repo.name}@${String(e.assessment?.commitSha || "default").slice(0, 7)}`)
        .join(" + ");

  const mergedTree = { paths: mergedPaths, files: mergedFiles, bytesRead: totalBytes, truncated: anyTruncated };
  const quality = analyseQuality(mergedTree);
  if (quality?.typeIntegrity && mergedProfile.tsconfig?.present) {
    quality.typeIntegrity.strict = mergedProfile.tsconfig.effectiveStrict === true;
    quality.typeIntegrity.effectiveStrict = mergedProfile.tsconfig.effectiveStrict;
  }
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
    commitSha: revisionSummary,
  });

  if (orderedEntries.length > 1 && relationships?.systemCoherent) {
    triaged.workingWell.unshift(
      `Observable structural contracts link ${orderedEntries.map((e) => e.repo.name).join(" and ")} cleanly into one software system.`
    );
  }

  const reasoning = await runReasoningLayer({ profile: mergedProfile, triaged, allowExternalLlm: false });

  const systemNodes = orderedEntries.map(({ repo, assessment }) => ({
    id: repo.name,
    label: repo.name,
    detail: `${(repo.paths || []).length} files (${assessment?.profile?.applicationType || "component"})`,
    fileCount: (repo.paths || []).length,
  }));
  const systemEdges = (relationships?.edges || [])
    .filter((e) => e.status === "confirmed" || e.status === "probable")
    .map((e) => [e.source, e.target]);

  const firstWithResp = orderedEntries.find((e) => e.assessment?.productModel?.responsibilities)?.assessment?.productModel;
  const productModel = {
    ...(firstWithResp ? { ...orderedEntries.find((e) => e.assessment?.productModel)?.assessment?.productModel } : {}),
    responsibilities: orderedEntries.length > 1
      ? { nodes: systemNodes, edges: systemEdges }
      : firstWithResp?.responsibilities,
  };

  return {
    version: "4.2.0",
    commitSha: revisionSummary,
    assessmentProfile: orderedEntries[0]?.assessment?.assessmentProfile || "standard-79",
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
      isMultiRepo: orderedEntries.length > 1,
      repositoryCount: orderedEntries.length,
      snapshotSha256: await computeSystemSnapshotDigest(
        orderedEntries.map(({ repo, assessment }) => ({
          name: repo.name,
          sourceKind: repo.sourceKind,
          commitSha: repo.commitSha || assessment?.commitSha || null,
          archiveSha256: repo.archiveSha256 || repo.tree?.archiveSha256 || null,
          treeFiles: (repo.paths || []).length,
          bytesRead: repo.bytesRead || 0,
        }))
      ),
      repositories: orderedEntries.map(({ repo, assessment }) => ({
        name: repo.name,
        sourceKind: repo.sourceKind,
        commitSha: assessment?.commitSha || null,
        applicationType: assessment?.profile?.applicationType || null,
        characteristics: (assessment?.profile?.characteristics || []).map((c) => c.id),
        filesRead: Object.keys(repo.files || {}).length,
        treeFiles: (repo.paths || []).length,
      })),
      relationships,
      systemFindingsCount: systemAnalysis?.evidence?.length || 0,
    },
    sourceFiles: totalSourceFiles,
    testFiles: totalTestFiles,
    resourceMetrics: orderedEntries[0]?.assessment?.resourceMetrics || null,
  };
}
