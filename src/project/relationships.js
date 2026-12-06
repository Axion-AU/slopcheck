/* Inference-free project relationship detection & connected cluster builder.
 *
 * Combines corpus TF-IDF cosine similarity, domain-normalised identifier overlap,
 * MinHash similarity, and concrete structural evidence (client->server API routes,
 * domain schema/entity overlap, custom service/env config, direct internal pkg refs).
 *
 * Explicitly avoids false positives from shared frameworks, external libraries,
 * owner names, or passive shared utility packages between otherwise unrelated apps.
 */

import { extractRepoFeatures } from "./features.js";

export const RELATIONSHIP_STATUS = {
  CONFIRMED: "confirmed",
  PROBABLE: "probable",
  AMBIGUOUS: "ambiguous",
  UNRELATED: "unrelated",
};

function buildCorpusIdf(profiles) {
  const N = Math.max(1, profiles.length);
  const df = new Map();
  for (const p of profiles) {
    for (const term of p.termFreq.keys()) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }
  const idf = new Map();
  for (const [term, count] of df.entries()) {
    // Smooth IDF that down-weights terms appearing across unrelated corpus docs too
    idf.set(term, Math.log((N + 1) / (count + 0.5)) + 1);
  }
  return idf;
}

function tfidfCosine(a, b, idf) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [term, tf] of a.termFreq.entries()) {
    const w = tf * (idf.get(term) || 1);
    normA += w * w;
    if (b.termFreq.has(term)) {
      const wb = b.termFreq.get(term) * (idf.get(term) || 1);
      dot += w * wb;
    }
  }
  for (const [term, tf] of b.termFreq.entries()) {
    const w = tf * (idf.get(term) || 1);
    normB += w * w;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function jaccard(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const item of setA) if (setB.has(item)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function minHashSimilarity(sigA, sigB) {
  if (!sigA?.length || !sigB?.length) return 0;
  let eq = 0;
  const n = Math.min(sigA.length, sigB.length);
  for (let i = 0; i < n; i++) {
    if (sigA[i] === sigB[i]) eq++;
  }
  return eq / n;
}

const GENERIC_MANIFEST_CONTRACT_KEYS = new Set([
  "name", "version", "description", "author", "license", "licence", "main", "scripts", "path",
]);

function compareNames(a, b) {
  const ka = String(a || "").toLowerCase();
  const kb = String(b || "").toLowerCase();
  if (ka < kb) return -1;
  if (ka > kb) return 1;
  return String(a || "").localeCompare(String(b || ""));
}

function findStructuralEdges(a, b) {
  const structural = [];
  let integrationPoints = 0;
  let reusableDepPoints = 0;

  // 1. Direct client API calls matching non-generic server routes in the peer
  const matchedRoutes = [];
  const checkCallAgainstServer = (caller, server) => {
    const serverPaths = new Set(server.serverRoutes.map((r) => r.route));
    for (const c of caller.clientCalls) {
      if (serverPaths.has(c.route)) {
        matchedRoutes.push(`${caller.name} calls ${c.route} served by ${server.name}`);
      }
    }
  };
  checkCallAgainstServer(a, b);
  checkCallAgainstServer(b, a);
  if (matchedRoutes.length > 0) {
    const uniqueRoutes = [...new Set(matchedRoutes)];
    structural.push({ kind: "api_contract", detail: uniqueRoutes.slice(0, 4).join("; ") });
    integrationPoints += Math.min(0.65, 0.35 + uniqueRoutes.length * 0.12);
  }

  // 2. Shared non-generic data models with overlapping fields (>= 2 fields in common)
  const modelMatches = [];
  for (const ma of a.dataModels) {
    for (const mb of b.dataModels) {
      if (ma.name === mb.name || (ma.name.length >= 6 && mb.name.length >= 6 && (ma.name.includes(mb.name) || mb.name.includes(ma.name)))) {
        const overlap = ma.fields.filter((f) => mb.fields.includes(f));
        if (overlap.length >= 2) {
          modelMatches.push(`Shared domain model "${ma.rawName}" / "${mb.rawName}" (${overlap.slice(0, 4).join(", ")})`);
        }
      }
    }
  }
  if (modelMatches.length > 0) {
    const uniqueModels = [...new Set(modelMatches)];
    structural.push({ kind: "shared_data_model", detail: uniqueModels.slice(0, 3).join("; ") });
    integrationPoints += Math.min(0.55, 0.28 + uniqueModels.length * 0.12);
  }

  // 3. Custom non-generic environment variables / bucket or service names
  const sharedEnv = [...a.customEnvVars].filter((v) => b.customEnvVars.has(v));
  const sharedSvc = [...a.serviceRefs].filter((v) => b.serviceRefs.has(v));
  if (sharedEnv.length > 0 || sharedSvc.length > 0) {
    structural.push({
      kind: "shared_config",
      detail: `Shared custom config/service bindings: ${[...sharedEnv, ...sharedSvc].slice(0, 4).join(", ")}`,
    });
    integrationPoints += Math.min(0.45, 0.25 + (sharedEnv.length + sharedSvc.length) * 0.1);
  }

  // 4. Direct workspace/local dependency vs published reusable library dependency
  const aPkgLower = new Set(a.packageNames.map((n) => n.toLowerCase()));
  const bPkgLower = new Set(b.packageNames.map((n) => n.toLowerCase()));
  const bLocalDepA = [...aPkgLower].filter((n) => b.localInternalDeps?.has(n));
  const aLocalDepB = [...bPkgLower].filter((n) => a.localInternalDeps?.has(n));
  const bReusableDepA = [...aPkgLower].filter((n) => !b.localInternalDeps?.has(n) && (b.externalDeps.has(n) || b.declaredInternalDeps.has(n)));
  const aReusableDepB = [...bPkgLower].filter((n) => !a.localInternalDeps?.has(n) && (a.externalDeps.has(n) || a.declaredInternalDeps.has(n)));

  if (bLocalDepA.length > 0 || aLocalDepB.length > 0) {
    structural.push({
      kind: "local_workspace_dependency",
      detail: `Direct workspace/local dependency (${[...bLocalDepA, ...aLocalDepB].join(", ")})`,
    });
    integrationPoints += 0.48;
  } else if (bReusableDepA.length > 0 || aReusableDepB.length > 0) {
    structural.push({
      kind: "reusable_package_dependency",
      detail: `Declared dependency on reusable package (${[...bReusableDepA, ...aReusableDepB].join(", ")}) without other integration links`,
    });
    reusableDepPoints += 0.20;
  }

  // 5. Extension <-> Host aliased stub/runtime module contract (excluding generic `@/utils`, `@/types`, etc.)
  const aExp = new Set(a.aliasExports || []);
  const bExp = new Set(b.aliasExports || []);
  const matchedAliasImports = [];
  for (const imp of b.aliasImports || []) {
    if (aExp.has(imp)) matchedAliasImports.push(`${b.name} imports ${imp} from ${a.name}`);
  }
  for (const imp of a.aliasImports || []) {
    if (bExp.has(imp)) matchedAliasImports.push(`${a.name} imports ${imp} from ${b.name}`);
  }
  if (matchedAliasImports.length >= 2) {
    const uniqMatches = [...new Set(matchedAliasImports)];
    structural.push({
      kind: "host_stub_contract",
      detail: `Extension host-module contract (${uniqMatches.length} matched alias exports: ${uniqMatches.slice(0, 3).join("; ")})`,
    });
    integrationPoints += Math.min(0.7, 0.45 + uniqMatches.length * 0.08);
  }

  // 6. Domain-specific manifest contract matching (generic keys excluded, aggregated per manifest filename)
  const matchManifestContract = (provider, consumer) => {
    const hits = [];
    const provByFile = new Map();
    for (const prov of provider.manifestsProvided || []) {
      const entry = provByFile.get(prov.filename) || { paths: [], keys: new Set() };
      entry.paths.push(prov.path);
      for (const k of prov.topKeys) entry.keys.add(k);
      for (const nk of prov.nestedKeys) entry.keys.add(nk.split(".").pop());
      provByFile.set(prov.filename, entry);
    }
    const consByFile = new Map();
    for (const cons of consumer.manifestsConsumed || []) {
      const entry = consByFile.get(cons.filename) || { paths: [], keys: new Set() };
      entry.paths.push(cons.path);
      for (const k of cons.keyRefs) entry.keys.add(k);
      consByFile.set(cons.filename, entry);
    }
    for (const [filename, prov] of provByFile.entries()) {
      const cons = consByFile.get(filename);
      if (!cons) continue;
      const sharedKeys = [...cons.keys].filter(
        (k) => !GENERIC_MANIFEST_CONTRACT_KEYS.has(k.toLowerCase()) && prov.keys.has(k)
      );
      if (sharedKeys.length >= 2) {
        hits.push(
          `${provider.name}/${prov.paths[0]} matches ${consumer.name}/${cons.paths[0]} manifest contract (${sharedKeys.slice(0, 5).join(", ")})`
        );
      }
    }
    return hits;
  };
  const manifestHits = [
    ...matchManifestContract(a, b),
    ...matchManifestContract(b, a),
  ];
  if (manifestHits.length > 0) {
    const uniqManifests = [...new Set(manifestHits)];
    structural.push({
      kind: "manifest_contract",
      detail: uniqManifests.slice(0, 2).join("; "),
    });
    integrationPoints += Math.min(0.55, 0.38 + uniqManifests.length * 0.12);
  }

  const integrationScore = Math.min(1, integrationPoints);
  const structuralScore = Math.min(1, integrationPoints + reusableDepPoints);
  return { structural, structuralScore, integrationScore, reusableDepPoints };
}

/**
 * Analyse pairwise semantic + structural relationships across submitted repositories
 * and cluster them into coherent software systems vs unrelated submissions.
 */
export function analyseProjectRelationships(repositories = [], { clarifications = {} } = {}) {
  const orderedRepos = [...repositories].sort((x, y) =>
    compareNames(x?.name || x?.id, y?.name || y?.id)
  );
  const profiles = orderedRepos.map((repo) => extractRepoFeatures(repo));
  if (profiles.length <= 1) {
    return {
      profiles,
      edges: [],
      clusters: profiles.map((p) => ({ id: p.id, members: [p.name], coherence: "single" })),
      unrelatedRepos: [],
      ambiguousPairs: [],
      systemCoherent: true,
      summary: profiles.length === 1 ? `Single repository assessment (${profiles[0].name}).` : "No repositories submitted.",
    };
  }

  const idf = buildCorpusIdf(profiles);
  const edges = [];

  for (let i = 0; i < profiles.length; i++) {
    for (let j = i + 1; j < profiles.length; j++) {
      const a = profiles[i];
      const b = profiles[j];

      const cosine = Number(tfidfCosine(a, b, idf).toFixed(3));
      const idJaccard = Number(jaccard(new Set(a.topTerms), new Set(b.topTerms)).toFixed(3));
      const minhash = Number(minHashSimilarity(a.minHash, b.minHash).toFixed(3));
      const statisticalScore = Number((0.55 * cosine + 0.35 * idJaccard + 0.1 * minhash).toFixed(3));

      const { structural, structuralScore, integrationScore, reusableDepPoints } = findStructuralEdges(a, b);
      const integrationKinds = structural.filter((s) => s.kind !== "reusable_package_dependency");
      const hasReusableDepOnly = integrationKinds.length === 0 && reusableDepPoints > 0;
      const combinedScore = Number(Math.min(1, 0.42 * statisticalScore + 0.68 * structuralScore).toFixed(3));

      const pairKey = [a.name, b.name].sort(compareNames).join("<->");
      const userClarification =
        clarifications[pairKey] ||
        clarifications[`${a.name}<->${b.name}`] ||
        clarifications[`${b.name}<->${a.name}`] ||
        clarifications["*"] ||
        null;

      // Calibration rules:
      // - Statistical similarity NEVER independently confirms system membership (max AMBIGUOUS).
      // - A single published/reusable dependency without workspace linking or shared contracts stays AMBIGUOUS until clarified.
      let status = RELATIONSHIP_STATUS.UNRELATED;
      if (
        integrationScore >= 0.48 ||
        (integrationKinds.length >= 2 && integrationScore >= 0.35) ||
        (integrationScore >= 0.30 && statisticalScore >= 0.25)
      ) {
        status = RELATIONSHIP_STATUS.CONFIRMED;
      } else if (integrationScore >= 0.25) {
        status = RELATIONSHIP_STATUS.PROBABLE;
      } else if (hasReusableDepOnly || integrationScore >= 0.15 || statisticalScore >= 0.22) {
        status = userClarification ? RELATIONSHIP_STATUS.PROBABLE : RELATIONSHIP_STATUS.AMBIGUOUS;
      }

      const evidence = structural.map((s) => s.detail);
      if (evidence.length === 0 && (status === RELATIONSHIP_STATUS.PROBABLE || status === RELATIONSHIP_STATUS.AMBIGUOUS)) {
        const sharedTop = a.topTerms.filter((t) => b.topTerms.includes(t)).slice(0, 5);
        if (sharedTop.length > 0) {
          evidence.push(`Shared domain terminology (${sharedTop.join(", ")}) without verified cross-repo integration contracts`);
        }
      }
      if (userClarification) {
        evidence.push(`Customer clarification: "${userClarification}"`);
      }

      edges.push({
        source: a.name,
        target: b.name,
        pairKey,
        status,
        score: combinedScore,
        statistical: { cosine, identifierJaccard: idJaccard, minhash, score: statisticalScore },
        structuralScore,
        integrationScore,
        structuralKinds: structural.map((s) => s.kind),
        evidence,
        clarificationPrompt:
          status === RELATIONSHIP_STATUS.AMBIGUOUS
            ? hasReusableDepOnly
              ? `Explain whether "${a.name}" and "${b.name}" are co-developed modules of the same system rather than an independent third-party library.`
              : `Explain how "${a.name}" and "${b.name}" interact in production (API calls, shared database, or runtime loading) if they belong to one system.`
            : null,
        userClarification,
      });
    }
  }

  // Cluster construction: do NOT transitively merge two independent apps solely via a shared reusable library.
  const byName = new Map(profiles.map((p) => [p.name, p]));
  const parent = new Map(profiles.map((p) => [p.name, p.name]));
  const find = (x) => (parent.get(x) === x ? x : parent.set(x, find(parent.get(x))).get(x));
  const union = (x, y) => {
    const rx = find(x);
    const ry = find(y);
    if (rx !== ry) {
      if (compareNames(rx, ry) <= 0) parent.set(ry, rx);
      else parent.set(rx, ry);
    }
  };

  for (const edge of edges) {
    if (edge.status !== RELATIONSHIP_STATUS.CONFIRMED && edge.status !== RELATIONSHIP_STATUS.PROBABLE) continue;
    const srcProfile = byName.get(edge.source);
    const dstProfile = byName.get(edge.target);
    const onlyLibLink = edge.structuralKinds.length === 1 && edge.structuralKinds[0] === "reusable_package_dependency";
    if (onlyLibLink && (srcProfile?.isLibraryCandidate || dstProfile?.isLibraryCandidate)) {
      continue;
    }
    union(edge.source, edge.target);
  }

  const clusterMap = new Map();
  for (const p of profiles) {
    const root = find(p.name);
    if (!clusterMap.has(root)) clusterMap.set(root, []);
    clusterMap.get(root).push(p.name);
  }

  const clusters = [...clusterMap.values()]
    .map((members) => members.sort(compareNames))
    .sort((a, b) => compareNames(a[0], b[0]))
    .map((members, idx) => ({
      id: `cluster-${idx + 1}`,
      members,
      coherence: members.length > 1 ? "connected" : "isolated",
    }));

  const largestCluster = clusters.slice().sort((a, b) => b.members.length - a.members.length || compareNames(a.members[0], b.members[0]))[0];
  const nonLibClusters = clusters.filter((c) => c !== largestCluster && !byName.get(c.members[0])?.isLibraryCandidate);
  const completelyUnrelatedLibs = clusters.filter(
    (c) =>
      c !== largestCluster &&
      c.members.length === 1 &&
      byName.get(c.members[0])?.isLibraryCandidate &&
      edges
        .filter((e) => e.source === c.members[0] || e.target === c.members[0])
        .every((e) => e.status === RELATIONSHIP_STATUS.UNRELATED)
  );
  const isolatedNonLib = [...nonLibClusters, ...completelyUnrelatedLibs];
  const unrelatedRepos = isolatedNonLib.flatMap((c) => c.members);
  const ambiguousPairs = edges.filter((e) => e.status === RELATIONSHIP_STATUS.AMBIGUOUS);
  const systemCoherent = unrelatedRepos.length === 0 && nonLibClusters.length === 0;

  let summary;
  if (!systemCoherent) {
    summary = `Detected ${clusters.length} disconnected project group(s): ${clusters.map((c) => c.members.join(" + ")).join(" vs ")}. Remove unrelated repositories before checkout so only one software system is assessed.`;
  } else if (ambiguousPairs.length > 0) {
    summary = `Relationships need brief clarification between ${ambiguousPairs.map((e) => `${e.source} and ${e.target}`).join("; ")}.`;
  } else {
    summary = `Confirmed coherent multi-repository software system across ${profiles.length} repositories.`;
  }

  return {
    profiles,
    edges,
    clusters,
    unrelatedRepos,
    ambiguousPairs,
    systemCoherent,
    summary,
  };
}

/**
 * Determine whether a submitted multi-repository relationship graph is commercially
 * eligible for one paid SlopCheck assessment.
 */
export function evaluateCommercialEligibility(relationships, { clarificationNote = "" } = {}) {
  if (!relationships || (relationships.profiles || []).length <= 1) {
    return { eligible: true, code: "ok", reason: "Single repository assessment." };
  }
  if (!relationships.systemCoherent) {
    return {
      eligible: false,
      code: "unrelated_repositories",
      reason: relationships.summary || "Submitted repositories belong to disconnected software projects and cannot be assessed under one single-system checkout.",
      unrelatedRepos: relationships.unrelatedRepos || [],
      clusters: relationships.clusters || [],
    };
  }
  const unresolvedAmbiguous = (relationships.ambiguousPairs || []).filter((p) => !p.userClarification);
  if (unresolvedAmbiguous.length > 0 && !String(clarificationNote || "").trim()) {
    return {
      eligible: false,
      code: "clarification_required",
      reason: `Ambiguous relationship requires brief clarification before multi-repository assessment (${unresolvedAmbiguous.map((p) => p.pairKey).join(", ")}).`,
      ambiguousPairs: unresolvedAmbiguous,
    };
  }
  return { eligible: true, code: "ok", reason: relationships.summary };
}
