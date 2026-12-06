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
import { fetchRepository, resolveRepositoryRevision, RepoError } from "../src/repo/tar.js";
import { extractZip } from "../src/repo/zip.js";
import { parseSourceRequest, composeProjectTree, splitZipProjects } from "../src/repo/sources.js";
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
    const source = job.source || parseSourceRequest(job.repository);

    if (source && source.kind === "zip") {
      // Uploaded archive: fetch it once, read it in memory, then tell the
      // Worker to delete it. Raw source never lands in durable storage.
      const sourceRes = await fetchImpl(`${baseUrl}/internal/source/${encodeURIComponent(source.uploadId)}`, {
        headers: { Authorization: *** ${authToken}` },
      });
      if (!sourceRes.ok) {
        const detail = await sourceRes.text().catch(() => "");
        throw new RepoError(
          sourceRes.status === 410 ? "upload_expired" : "source_unavailable",
          sourceRes.status === 410
            ? "The uploaded archive expired before the assessment started. The buyer must upload it again."
            : `Could not read the uploaded archive (HTTP ${sourceRes.status}). ${detail.slice(0, 160)}`
        );
      }
      const bytes = new Uint8Array(await sourceRes.arrayBuffer());
      const flat = await extractZip(bytes);
      const grouped = splitZipProjects(flat);
      const composed = composeProjectTree(grouped);
      const assessment = await runIsolatedAssessment({
        tree: composed.tree,
        workDir,
        commitSha: flat.archiveSha256,
        assessmentProfile: job.assessmentProfile || "standard-79",
      });

      const completed = await complete({
        assessment,
        projects: composed.projects,
        duplicates: composed.duplicates,
        tree: {
          paths: composed.tree.paths,
          treeFiles: composed.tree.treeFiles,
          snapshot: { kind: "uploaded ZIP", sha256: flat.archiveSha256 },
          omissions: composed.tree.omissions,
          analysedFiles: Object.keys(composed.tree.files).length,
          truncated: composed.tree.truncated,
          bytesRead: composed.tree.bytesRead,
        },
      });

      await fetchImpl(`${baseUrl}/internal/source/${encodeURIComponent(source.uploadId)}/consumed`, {
        method: "POST",
        headers,
        body: JSON.stringify({ workerId }),
      }).catch(() => {});
      logEvent("job_completed", {
        jobId: job.id,
        source: "zip",
        projects: composed.projects.length,
        filesAnalysed: Object.keys(composed.tree.files).length,
        durationMs: Date.now() - jobStarted,
      });
      return completed;
    }

    if (source && source.kind === "repositories" && source.repos.length > 1) {
      const loaded = [];
      for (const [index, repo] of source.repos.entries()) {
        const repoDir = join(workDir, `repo-${index + 1}`);
        const compressed = await fetchRepository({ ...repo, token: githubToken, fetchImpl });
        const tree = await safeExtractTarGz(compressed, {}, repoDir);
        loaded.push({ name: `${repo.owner}-${repo.repo}`, tree });
      }
      const composed = composeProjectTree(loaded);
      const fingerprint = composed.projects.map((p) => p.sha256).filter(Boolean).join(":");
      const commitSha = (await import("node:crypto")).createHash("sha256").update(fingerprint).digest("hex");
      const assessment = await runIsolatedAssessment({
        tree: composed.tree,
        workDir,
        commitSha,
        assessmentProfile: job.assessmentProfile || "standard-79",
      });

      const completed = await complete({
        assessment,
        projects: composed.projects,
        duplicates: composed.duplicates,
        tree: {
          paths: composed.tree.paths,
          treeFiles: composed.tree.treeFiles,
          snapshot: { kind: "GitHub commits", sha256: commitSha },
          omissions: composed.tree.omissions,
          analysedFiles: Object.keys(composed.tree.files).length,
          truncated: composed.tree.truncated,
          bytesRead: composed.tree.bytesRead,
        },
      });
      logEvent("job_completed", {
        jobId: job.id,
        source: "repositories",
        projects: composed.projects.length,
        filesAnalysed: Object.keys(composed.tree.files).length,
        durationMs: Date.now() - jobStarted,
      });
      return completed;
    }

    const repo = parseRepo(job.repository);
    if (!repo) {
      throw new RepoError("bad_repository", `Invalid repository identifier: ${job.repository}`);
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
    logEvent("job_pinned", { jobId: job.id, repository: job.repository, revision: commitSha });
    const compressed = await fetchRepository({ ...source, ref: commitSha });
    const tree = await safeExtractTarGz(compressed, {}, workDir);
    if (tree.archiveCommit && tree.archiveCommit !== commitSha) {
      throw new RepoError("corrupt_archive", "The archive revision differs from the resolved GitHub revision.");
    }
    const assessment = await runIsolatedAssessment({
      tree,
      workDir,
      commitSha,
      assessmentProfile: job.assessmentProfile || "standard-79",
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
  } catch (error) {
    const code = error instanceof RepoError ? error.code : "runner_error";
    const retryable = !(
      error instanceof RepoError &&
      ["lease_exhausted", "not_found", "forbidden", "too_large", "bad_repository", "corrupt_archive"].includes(error.code)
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
  const baseUrl = (process.env.WORKER_BASE_URL || "https://slopcheck.axionventures.com.au").replace(/\/+$/, "");
  const authToken = process.env.RUNNER_AUTH_TOKEN || "";
  const githubToken = process.env.GITHUB_TOKEN || "";
  const workerId = `${process.env.WORKER_ID || "runner"}-${randomUUID()}`;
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
