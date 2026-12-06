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

function findStructuralEdges(a, b) {
  const structural = [];
  let points = 0;

  // 1. Direct client API calls matching server routes in the peer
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
    points += Math.min(0.65, 0.35 + uniqueRoutes.length * 0.12);
  }

  // 2. Shared non-generic data models with overlapping fields (>= 2 fields in common)
  const modelMatches = [];
  for (const ma of a.dataModels) {
    for (const mb of b.dataModels) {
      if (ma.name === mb.name || ma.name.includes(mb.name) || mb.name.includes(ma.name)) {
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
    points += Math.min(0.55, 0.30 + uniqueModels.length * 0.12);
  }

  // 3. Custom non-generic environment variables / bucket or service names
  const sharedEnv = [...a.customEnvVars].filter((v) => b.customEnvVars.has(v));
  const sharedSvc = [...a.serviceRefs].filter((v) => b.serviceRefs.has(v));
  if (sharedEnv.length > 0 || sharedSvc.length > 0) {
    structural.push({
      kind: "shared_config",
      detail: `Shared custom config/service bindings: ${[...sharedEnv, ...sharedSvc].slice(0, 4).join(", ")}`,
    });
    points += Math.min(0.45, 0.25 + (sharedEnv.length + sharedSvc.length) * 0.1);
  }

  // 4. Direct internal package dependency (library -> consumer, distinguished from unrelated peer-consumers)
  const aPkgLower = new Set(a.packageNames.map((n) => n.toLowerCase()));
  const bPkgLower = new Set(b.packageNames.map((n) => n.toLowerCase()));
  const bDependsOnA = [...aPkgLower].filter((n) => b.externalDeps.has(n) || b.declaredInternalDeps.has(n));
  const aDependsOnB = [...bPkgLower].filter((n) => a.externalDeps.has(n) || a.declaredInternalDeps.has(n));
  if (bDependsOnA.length > 0 || aDependsOnB.length > 0) {
    structural.push({
      kind: "internal_dependency",
      detail: `Direct package dependency (${[...bDependsOnA, ...aDependsOnB].join(", ")})`,
    });
    points += 0.45;
  }

  // 5. Extension <-> Host aliased stub/runtime module contract (e.g. plugin imports `@/builders/EventBuilder` exposed by host `@/*`)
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
    points += Math.min(0.7, 0.45 + uniqMatches.length * 0.08);
  }

  // 6. Manifest contract matching (`info.json` / `plugin.json` schema provided by extension & consumed by host loader)
  const matchManifestContract = (provider, consumer) => {
    const hits = [];
    for (const prov of provider.manifestsProvided || []) {
      for (const cons of consumer.manifestsConsumed || []) {
        if (prov.filename !== cons.filename) continue;
        const provAllKeys = new Set([
          ...prov.topKeys,
          ...prov.nestedKeys.map((k) => k.split(".").pop()),
        ]);
        const sharedKeys = cons.keyRefs.filter((k) => provAllKeys.has(k));
        if (sharedKeys.length >= 2) {
          hits.push(`${provider.name}/${prov.path} matches ${consumer.name}/${cons.path} manifest contract (${sharedKeys.slice(0, 5).join(", ")})`);
        }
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
    points += Math.min(0.55, 0.38 + uniqManifests.length * 0.12);
  }

  return { structural, structuralScore: Math.min(1, points) };
}

/**
 * Analyse pairwise semantic + structural relationships across submitted repositories
 * and cluster them into coherent software systems vs unrelated submissions.
 */
export function analyseProjectRelationships(repositories = [], { clarifications = {} } = {}) {
  const profiles = repositories.map((repo) => extractRepoFeatures(repo));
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

      const { structural, structuralScore } = findStructuralEdges(a, b);
      const combinedScore = Number(Math.min(1, 0.42 * statisticalScore + 0.68 * structuralScore).toFixed(3));

      const pairKey = [a.name, b.name].sort().join("<->");
      const userClarification = clarifications[pairKey] || clarifications[a.name] || clarifications[b.name] || null;

      // Classification rules calibrated against cross-stack, same-stack, shared-lib, and unrelated benchmarks:
      // 1. Structural evidence >= 0.45 OR (structural >= 0.25 and statistical >= 0.22) => confirmed
      // 2. Structural >= 0.22 OR combinedScore >= 0.30 OR user-clarified ambiguous => probable
      // 3. Moderate statistical domain overlap without concrete structural proof (combined >= 0.14) => ambiguous
      // 4. Otherwise => unrelated
      let status = RELATIONSHIP_STATUS.UNRELATED;
      if (structuralScore >= 0.45 || (structuralScore >= 0.25 && statisticalScore >= 0.22)) {
        status = RELATIONSHIP_STATUS.CONFIRMED;
      } else if (structuralScore >= 0.22 || combinedScore >= 0.30) {
        status = RELATIONSHIP_STATUS.PROBABLE;
      } else if (combinedScore >= 0.14 || statisticalScore >= 0.20) {
        status = userClarification ? RELATIONSHIP_STATUS.PROBABLE : RELATIONSHIP_STATUS.AMBIGUOUS;
      }

      const evidence = structural.map((s) => s.detail);
      if (evidence.length === 0 && (status === RELATIONSHIP_STATUS.PROBABLE || status === RELATIONSHIP_STATUS.AMBIGUOUS)) {
        const sharedTop = a.topTerms.filter((t) => b.topTerms.includes(t)).slice(0, 5);
        if (sharedTop.length > 0) {
          evidence.push(`Shared domain terminology (${sharedTop.join(", ")}) without verified cross-repo API or config links`);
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
        structuralKinds: structural.map((s) => s.kind),
        evidence,
        clarificationPrompt:
          status === RELATIONSHIP_STATUS.AMBIGUOUS
            ? `Explain how "${a.name}" and "${b.name}" interact in production (for example API calls, shared database, or shared workspace) if they belong to the same application.`
            : null,
        userClarification,
      });
    }
  }

  // Cluster construction: do NOT transitively glue two independent non-library apps solely because
  // both consume a passive reusable utility library (isLibraryCandidate === true).
  const byName = new Map(profiles.map((p) => [p.name, p]));
  const parent = new Map(profiles.map((p) => [p.name, p.name]));
  const find = (x) => (parent.get(x) === x ? x : parent.set(x, find(parent.get(x))).get(x));
  const union = (x, y) => {
    const rx = find(x);
    const ry = find(y);
    if (rx !== ry) parent.set(ry, rx);
  };

  for (const edge of edges) {
    if (edge.status !== RELATIONSHIP_STATUS.CONFIRMED && edge.status !== RELATIONSHIP_STATUS.PROBABLE) continue;
    const srcProfile = byName.get(edge.source);
    const dstProfile = byName.get(edge.target);
    const onlyLibLink = edge.structuralKinds.length === 1 && edge.structuralKinds[0] === "internal_dependency";
    // Shared reusable libraries stay attached to their first/direct context or flagged separately rather than
    // silently merging two unrelated consumer apps into a single system cluster.
    if (onlyLibLink && (srcProfile?.isLibraryCandidate || dstProfile?.isLibraryCandidate)) {
      continue;
    }
    union(edge.source, edge.target);
  }

  // Attach any library repository that has a direct consumer to the largest consumer cluster (for reporting clarity),
  // while keeping independent consumer apps in distinct clusters!
  const clusterMap = new Map();
  for (const p of profiles) {
    const root = find(p.name);
    if (!clusterMap.has(root)) clusterMap.set(root, []);
    clusterMap.get(root).push(p.name);
  }

  const clusters = [...clusterMap.values()].map((members, idx) => ({
    id: `cluster-${idx + 1}`,
    members,
    coherence: members.length > 1 ? "connected" : "isolated",
  }));

  const largestCluster = clusters.slice().sort((a, b) => b.members.length - a.members.length)[0];
  const isolatedNonLib = clusters.filter((c) => c !== largestCluster && !byName.get(c.members[0])?.isLibraryCandidate);
  const unrelatedRepos = isolatedNonLib.flatMap((c) => c.members);
  const ambiguousPairs = edges.filter((e) => e.status === RELATIONSHIP_STATUS.AMBIGUOUS);
  const systemCoherent = unrelatedRepos.length === 0 && clusters.filter((c) => !byName.get(c.members[0])?.isLibraryCandidate).length <= 1;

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
