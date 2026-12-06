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
