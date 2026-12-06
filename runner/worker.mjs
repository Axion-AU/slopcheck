/* Outbound-only authenticated poll daemon for the nexus-debian analysis host.
 *
 * Never binds inbound sockets or stores Stripe/Resend/R2 credentials.
 * Polls Cloudflare Worker:
 *   POST /internal/jobs/claim
 *   POST /internal/jobs/:id/heartbeat
 *   POST /internal/jobs/:id/complete
 *   POST /internal/jobs/:id/fail
 */

import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEALTH_FILE = join(tmpdir(), "runner-healthy");

async function markHealthy() {
  await writeFile(HEALTH_FILE, String(Date.now()), "utf8").catch(() => {});
}

function logEvent(event, fields = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

import { parseRepo } from "../src/analysis.js";
import { detectArchiveRepositories, buildRepoTreeFromEntries } from "../src/ingestion/source.js";
import { parseZipArchive } from "../src/ingestion/zip.js";
import { getEntitlement } from "../src/products/entitlements.js";
import { analyseProjectRelationships, evaluateCommercialEligibility } from "../src/project/relationships.js";
import { consolidateMultiRepoAssessment, runCombinedSystemAnalysis } from "../src/project/system-analysis.js";
import { fetchRepository, resolveRepositoryRevision, RepoError } from "../src/repo/tar.js";
import { checkCapabilities } from "./capabilities.mjs";
import { safeExtractTarGz } from "./safe-extract.js";
import { runIsolatedAssessment } from "./sandbox.mjs";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

export async function processSingleJob({
  job,
  baseUrl,
  authToken,
  workerId,
  githubToken = "",
  fetchImpl = fetch,
}) {
  const headers = {
    Authorization: `Bearer ${authToken}`,
    "Content-Type": "application/json",
  };

  const heartbeatTimer = setInterval(() => {
    fetchImpl(`${baseUrl}/internal/jobs/${encodeURIComponent(job.id)}/heartbeat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ workerId }),
    }).catch(() => {});
  }, 60_000);

  const complete = async (payload) => {
    const response = await fetchImpl(`${baseUrl}/internal/jobs/${encodeURIComponent(job.id)}/complete`, {
      method: "POST",
      headers,
      body: JSON.stringify({ workerId, ...payload }),
    });
    if (!response.ok) throw new Error(`Could not deliver the assessment (HTTP ${response.status}).`);
    return { ok: true, jobId: job.id };
  };
  let workDir;
  const jobStarted = Date.now();
  try {
    if (job.deliveryPrepared) return await complete({});
    if (job.exhausted) throw new RepoError("lease_exhausted", "The assessment could not finish after several attempts.");
    workDir = await mkdtemp(join(tmpdir(), "slopcheck-job-"));

    const profileId = job.assessmentProfile || "standard-79";
    const entitlement = getEntitlement(profileId);
    const repoUrls = Array.isArray(job.repositories) && job.repositories.length > 0
      ? job.repositories
      : (job.repository && !/^intake:/i.test(job.repository) ? [job.repository] : []);

    let clarificationNote = job.clarification || null;
    const loadedRepos = [];

    // 1. Fetch & delete private ZIP intake first if present (zero retention on control plane)
    if (job.intakeId) {
      const metaRes = await fetchImpl(`${baseUrl}/internal/intake/${encodeURIComponent(job.intakeId)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!metaRes.ok) {
        throw new RepoError("intake_missing", `Private intake ${job.intakeId} could not be loaded (HTTP ${metaRes.status}).`);
      }
      const metaBody = await metaRes.json();
      const intakeMeta = metaBody?.metadata;
      if (intakeMeta?.clarification && !clarificationNote) clarificationNote = intakeMeta.clarification;
      if (Array.isArray(intakeMeta?.urls)) {
        for (const u of intakeMeta.urls) {
          if (!repoUrls.includes(u)) repoUrls.push(u);
        }
      }
      if (intakeMeta?.hasArchive) {
        const binRes = await fetchImpl(`${baseUrl}/internal/intake/${encodeURIComponent(job.intakeId)}?part=archive`, {
          method: "GET",
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (!binRes.ok) {
          throw new RepoError("intake_missing", `Private archive for ${job.intakeId} was missing (HTTP ${binRes.status}).`);
        }
        const zipBytes = new Uint8Array(await binRes.arrayBuffer());
        await fetchImpl(`${baseUrl}/internal/intake/${encodeURIComponent(job.intakeId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${authToken}` },
        }).catch(() => {});

        const parsedZip = await parseZipArchive(zipBytes, {
          maxCompressedBytes: entitlement.limits.zipMaxCompressedBytes || 30 * 1024 * 1024,
        });
        const detected = detectArchiveRepositories(parsedZip, `intake-${job.intakeId}`);
        for (const grp of detected.groups) {
          const built = buildRepoTreeFromEntries({
            name: grp.name,
            paths: grp.paths,
            entries: grp.entries,
            limits: { maxFiles: 1500, maxTotalBytes: 8 * 1024 * 1024 },
          });
          loadedRepos.push({
            id: grp.id,
            name: grp.name,
            sourceKind: "zip",
            privateSource: true,
            workDir: null,
            commitSha: `zip-${job.intakeId}`,
            tree: { paths: built.paths, files: built.files, treeFiles: built.paths.length, bytesRead: built.bytesRead, truncated: built.truncated },
          });
        }
      } else {
        await fetchImpl(`${baseUrl}/internal/intake/${encodeURIComponent(job.intakeId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${authToken}` },
        }).catch(() => {});
      }
    }

    // 2. Fast-path single public GitHub repo vs multi-repo URL fetch
    if (repoUrls.length === 1 && loadedRepos.length === 0) {
      const repo = parseRepo(repoUrls[0]);
      if (!repo) {
        throw new RepoError("bad_repository", `Invalid repository identifier: ${repoUrls[0]}`);
      }
      const source = { ...repo, token: githubToken, fetchImpl };
      let commitSha = job.revision;
      if (!commitSha) {
        const revision = await resolveRepositoryRevision(source);
        const response = await fetchImpl(`${baseUrl}/internal/jobs/${encodeURIComponent(job.id)}/pin`, {
          method: "POST",
          headers,
          body: JSON.stringify({ workerId, revision }),
        });
        if (!response.ok) throw new Error("Could not save the repository revision.");
        ({ revision: commitSha } = await response.json());
      }
      logEvent("job_pinned", { jobId: job.id, repository: `${repo.owner}/${repo.repo}`, revision: commitSha });
      const compressed = await fetchRepository({ ...source, ref: commitSha });
      const tree = await safeExtractTarGz(compressed, {}, workDir);
      if (tree.archiveCommit && tree.archiveCommit !== commitSha) {
        throw new RepoError("corrupt_archive", "The archive revision differs from the resolved GitHub revision.");
      }
      const assessment = await runIsolatedAssessment({
        tree,
        workDir,
        commitSha,
        assessmentProfile: profileId,
      });

      const completed = await complete({
        assessment,
        tree: {
          paths: tree.paths,
          treeFiles: tree.treeFiles,
          snapshot: { kind: "GitHub commit", sha256: tree.archiveSha256 },
          omissions: tree.omissions,
          analysedFiles: Object.keys(tree.files).length,
          truncated: tree.truncated,
          bytesRead: tree.bytesRead,
        },
      });
      logEvent("job_completed", {
        jobId: job.id,
        durationMs: Date.now() - jobStarted,
        filesAnalysed: Object.keys(tree.files).length,
      });
      return completed;
    }

    // 3. Multi-repository (or ZIP + URL) system assessment
    for (const rawUrl of repoUrls) {
      const repo = parseRepo(rawUrl);
      if (!repo) throw new RepoError("bad_repository", `Invalid repository identifier: ${rawUrl}`);
      const source = { ...repo, token: githubToken, fetchImpl };
      const commitSha = await resolveRepositoryRevision(source);
      const compressed = await fetchRepository({ ...source, ref: commitSha });
      const subDir = await mkdtemp(join(workDir, "git-"));
      const tree = await safeExtractTarGz(compressed, {}, subDir);
      loadedRepos.push({
        id: `${repo.owner}/${repo.repo}`,
        name: `${repo.owner}/${repo.repo}`,
        sourceKind: "github",
        privateSource: false,
        workDir: subDir,
        commitSha,
        tree,
      });
    }

    if (loadedRepos.length === 0) {
      throw new RepoError("bad_repository", "No readable repositories were provided for this order.");
    }

    const clarifications = clarificationNote ? { [loadedRepos.map((r) => r.name).join("<->")]: clarificationNote } : {};
    // Also populate canonical per-pair clarification keys if the buyer provided a single note
    if (clarificationNote && loadedRepos.length >= 2) {
      for (let i = 0; i < loadedRepos.length; i++) {
        for (let j = i + 1; j < loadedRepos.length; j++) {
          const pk = [loadedRepos[i].name, loadedRepos[j].name].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())).join("<->");
          clarifications[pk] = clarificationNote;
        }
      }
    }
    const relationships = analyseProjectRelationships(
      loadedRepos.map((r) => ({ id: r.id, name: r.name, paths: r.tree.paths, files: r.tree.files })),
      { clarifications }
    );
    const eligibility = evaluateCommercialEligibility(relationships, { clarificationNote });
    if (!eligibility.eligible) {
      throw new RepoError(eligibility.code, eligibility.reason);
    }

    const perRepoAssessments = [];
    for (const entry of loadedRepos) {
      const ass = await runIsolatedAssessment({
        tree: entry.tree,
        workDir: entry.workDir,
        commitSha: entry.commitSha,
        assessmentProfile: profileId,
      });
      perRepoAssessments.push(ass);
    }

    const systemAnalysis = runCombinedSystemAnalysis({
      repositories: loadedRepos.map((r) => ({ id: r.id, name: r.name, paths: r.tree.paths, files: r.tree.files })),
      featureProfiles: relationships.profiles,
      relationships,
      commitSha: loadedRepos[0].commitSha,
    });

    const consolidated = await consolidateMultiRepoAssessment({
      submission: {
        repositories: loadedRepos.map((r) => ({
          id: r.id,
          name: r.name,
          sourceKind: r.sourceKind,
          commitSha: r.commitSha || null,
          archiveSha256: r.tree.archiveSha256 || null,
          paths: r.tree.paths,
          files: r.tree.files,
          bytesRead: r.tree.bytesRead || 0,
          truncated: Boolean(r.tree.truncated),
        })),
      },
      relationships,
      perRepoAssessments,
      systemAnalysis,
    });

    const allPaths = loadedRepos.flatMap((r) =>
      loadedRepos.length > 1 ? (r.tree.paths || []).map((p) => `${r.name}/${p}`) : r.tree.paths || []
    );
    const totalTreeFiles = loadedRepos.reduce((s, r) => s + (r.tree.treeFiles || (r.tree.paths || []).length), 0);
    const analysedFiles = loadedRepos.reduce((s, r) => s + Object.keys(r.tree.files || {}).length, 0);
    const bytesRead = loadedRepos.reduce((s, r) => s + (r.tree.bytesRead || 0), 0);

    const completed = await complete({
      assessment: consolidated,
      tree: {
        paths: allPaths,
        treeFiles: totalTreeFiles,
        snapshot: loadedRepos.length === 1 && loadedRepos[0].tree.archiveSha256
          ? { kind: "GitHub commit", sha256: loadedRepos[0].tree.archiveSha256 }
          : { kind: "Multi-repository system", sha256: consolidated.project?.snapshotSha256 || null },
        analysedFiles,
        truncated: loadedRepos.some((r) => r.tree.truncated),
        bytesRead,
      },
    });
    logEvent("job_completed", {
      jobId: job.id,
      durationMs: Date.now() - jobStarted,
      repositories: loadedRepos.length,
      filesAnalysed: analysedFiles,
    });
    return completed;
  } catch (error) {
    const code = error instanceof RepoError ? error.code : "runner_error";
    const retryable = !(
      error instanceof RepoError &&
      ["lease_exhausted", "not_found", "forbidden", "too_large", "bad_repository", "corrupt_archive", "unrelated_repositories", "clarification_required"].includes(error.code)
    );

    await fetchImpl(`${baseUrl}/internal/jobs/${encodeURIComponent(job.id)}/fail`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        workerId,
        code,
        message: error && error.message ? error.message : "Runner failed",
        retryable,
      }),
    }).catch(() => {});
    logEvent("job_failed", { jobId: job.id, code, retryable, durationMs: Date.now() - jobStarted });

    return { ok: false, jobId: job.id, code, retryable };
  } finally {
    clearInterval(heartbeatTimer);
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }
}

async function pollLoop() {
  const baseUrl = (process.env.WORKER_BASE_URL || process.env.CONTROL_PLANE_URL || "https://slopcheck.axionventures.com.au").replace(/\/+$/, "");
  const authToken = process.env.RUNNER_AUTH_TOKEN || "";
  const githubToken = process.env.GITHUB_TOKEN || "";
  const workerId = `${process.env.WORKER_ID || process.env.RUNNER_ID || "runner"}-${randomUUID()}`;
  const pollMs = Number.parseInt(process.env.POLL_INTERVAL_MS || "5000", 10);

  if (!authToken) {
    console.error("RUNNER_AUTH_TOKEN is required.");
    process.exit(1);
  }

  const requireProfiles = (process.env.RUNNER_REQUIRE_PROFILES || "standard-79")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const cap = await checkCapabilities({ requireProfiles });
  console.log("Runner startup capabilities:", JSON.stringify({
    supportedProfiles: cap.supportedProfiles,
    missingForRequired: cap.missingForRequired,
    tools: Object.fromEntries(Object.entries(cap.tools).map(([k, v]) => [k, `${v.ok ? "ok" : "missing"}(${v.version || "none"})`])),
  }));
  if (!cap.ok) {
    console.error("Runner cannot satisfy required profiles:", cap.missingForRequired.join(", "));
    process.exit(1);
  }

  await markHealthy();
  logEvent("runner_started", { workerId, baseUrl, pollMs });
  let running = true;
  process.on("SIGTERM", () => { running = false; });
  process.on("SIGINT", () => { running = false; });

  while (running) {
    await markHealthy();
    try {
      const claimRes = await fetch(`${baseUrl}/internal/jobs/claim`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          workerId,
          supportedProfiles: cap.supportedProfiles,
        }),
      });

      if (claimRes.ok) {
        const data = await claimRes.json();
        if (data && data.job) {
          logEvent("job_claimed", { jobId: data.job.id, repository: data.job.repository, attempt: data.job.attempt });
          await processSingleJob({ job: data.job, baseUrl, authToken, workerId, githubToken });
          continue;
        }
      } else {
        logEvent("poll_http_error", { status: claimRes.status, baseUrl });
      }
    } catch (err) {
      logEvent("poll_error", { message: err && err.message ? err.message : "unknown" });
    }
    await delay(pollMs);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  pollLoop().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
