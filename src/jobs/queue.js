/* Durable asynchronous assessment job queue backed by R2/KV store.
 *
 * State transitions:
 *   queued -> leased -> completed
 *                    -> queued (retry with backoff if attempt < maxAttempts)
 *                    -> failed_permanent (triggers buyer refund & email)
 *
 * Lease expiry handles runner crashes or nexus-debian reboots automatically:
 * any job still in `leased` past `leaseExpiresAt` is reclaimable.
 */

const JOB_PREFIX = "jobs/";
const jobKey = (id) => `${JOB_PREFIX}${id}.json`;

export const JOB_STATUS = {
  QUEUED: "queued",
  LEASED: "leased",
  COMPLETED: "completed",
  FAILED_PERMANENT: "failed_permanent",
};

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_LEASE_SECONDS = 300;

export async function enqueueJob({ store, order, now = () => new Date(), maxAttempts = DEFAULT_MAX_ATTEMPTS }) {
  const existing = await getJob(store, order.id);
  if (existing) return existing;

  const ts = now().toISOString();
  const job = {
    id: order.id,
    orderId: order.id,
    repository: order.repository,
    repositories: Array.isArray(order.repositories) ? order.repositories : [],
    intakeId: order.intakeId || null,
    clarification: order.clarification || null,
    assessmentProfile: order.assessmentProfile || "standard-79",
    status: JOB_STATUS.QUEUED,
    attempt: 0,
    maxAttempts,
    leasedBy: null,
    leaseExpiresAt: null,
    nextAttemptAt: ts,
    createdAt: ts,
    updatedAt: ts,
    lastError: null,
  };
  if (order.revision) await store.createJson(revisionKey(job.id), { revision: order.revision });
  await store.createJson(jobKey(job.id), job);
  return getJob(store, order.id);
}

export async function getJob(store, jobId) {
  return store.getStoredJson(jobKey(jobId));
}

export const deliveryKey = (id) => `job-deliveries/${id}.json`;
const revisionKey = (id) => `job-revisions/${id}.json`;

export function ownsJobLease(job, workerId, now) {
  return Boolean(workerId && job?.status === JOB_STATUS.LEASED && job.leasedBy === workerId &&
    Date.parse(job.leaseExpiresAt) > now().getTime());
}

export async function pinJobRevision({ store, jobId, workerId, revision, now }) {
  if (!/^[0-9a-f]{40}$/.test(revision || "")) return { ok: false, reason: "invalid_revision" };
  if (!ownsJobLease(await getJob(store, jobId), workerId, now)) return { ok: false, reason: "lease_lost" };
  const key = revisionKey(jobId);
  await store.createJson(key, { revision });
  return { ok: true, revision: (await store.getStoredJson(key)).revision };
}

export async function getJobRevision(store, id) {
  return (await store.getStoredJson(revisionKey(id)))?.revision || null;
}

export async function claimNextJob({
  store,
  workerId,
  supportedProfiles = null,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  now = () => new Date(),
}) {
  if (!workerId || typeof workerId !== "string") {
    throw new Error("claimNextJob requires workerId");
  }
  const allowedSet = Array.isArray(supportedProfiles) ? new Set(supportedProfiles) : null;
  const current = now();
  const nowMs = current.getTime();
  const keys = await store.listStoredKeys(JOB_PREFIX);
  const candidates = [];
  for (const key of keys) {
    const record = await store.getVersionedJson(key);
    if (!record) continue;
    const job = record.value;
    if (allowedSet && !allowedSet.has(job.assessmentProfile || "standard-79")) continue;
    const queued = job.status === JOB_STATUS.QUEUED && Date.parse(job.nextAttemptAt) <= nowMs;
    const expired = job.status === JOB_STATUS.LEASED && Date.parse(job.leaseExpiresAt) <= nowMs;
    if (queued || expired) candidates.push(record);
  }
  candidates.sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt) || a.value.id.localeCompare(b.value.id));
  for (const { value: job, version } of candidates) {
    const exhausted = job.attempt >= (job.maxAttempts || DEFAULT_MAX_ATTEMPTS);
    const updated = {
      ...job,
      status: JOB_STATUS.LEASED,
      attempt: job.attempt + 1,
      leasedBy: workerId,
      leaseExpiresAt: new Date(nowMs + leaseSeconds * 1000).toISOString(),
      updatedAt: current.toISOString(),
    };
    if (await store.replaceJson(jobKey(job.id), updated, version)) {
      return {
        ...updated,
        exhausted,
        revision: await getJobRevision(store, job.id),
        deliveryPrepared: await store.hasStored(deliveryKey(job.id)),
      };
    }
  }
  return null;
}

export async function heartbeatJob({ store, jobId, workerId, leaseSeconds = DEFAULT_LEASE_SECONDS, now = () => new Date() }) {
  const record = await store.getVersionedJson(jobKey(jobId));
  const job = record?.value;
  if (!job) return { ok: false, reason: "not_found" };
  if (!ownsJobLease(job, workerId, now)) {
    return { ok: false, reason: "lease_lost", job };
  }
  const current = now();
  const updated = {
    ...job,
    leaseExpiresAt: new Date(current.getTime() + leaseSeconds * 1000).toISOString(),
    updatedAt: current.toISOString(),
  };
  if (!await store.replaceJson(jobKey(updated.id), updated, record.version)) return { ok: false, reason: "lease_changed" };
  return { ok: true, job: updated };
}

export async function completeJob({ store, jobId, workerId = null, now = () => new Date() }) {
  const record = await store.getVersionedJson(jobKey(jobId));
  const job = record?.value;
  if (!job) return { ok: false, reason: "not_found" };
  if (job.status === JOB_STATUS.COMPLETED) return { ok: true, alreadyCompleted: true, job };
  if (!ownsJobLease(job, workerId, now)) {
    return { ok: false, reason: "lease_lost", job };
  }
  const updated = {
    ...job,
    status: JOB_STATUS.COMPLETED,
    leasedBy: null,
    leaseExpiresAt: null,
    completedAt: now().toISOString(),
    updatedAt: now().toISOString(),
  };
  if (!await store.replaceJson(jobKey(updated.id), updated, record.version)) return { ok: false, reason: "lease_changed" };
  return { ok: true, job: updated };
}

export async function failJobAttempt({
  store,
  jobId,
  workerId = null,
  code = "runner_failed",
  message = "Analysis job failed",
  retryable = true,
  now = () => new Date(),
}) {
  const record = await store.getVersionedJson(jobKey(jobId));
  const job = record?.value;
  if (!job) return { ok: false, reason: "not_found" };
  if (job.status === JOB_STATUS.COMPLETED) return { ok: false, reason: "already_completed", job };
  if (!ownsJobLease(job, workerId, now)) {
    return { ok: false, reason: "lease_lost", job };
  }

  const current = now();
  const maxAttempts = job.maxAttempts || DEFAULT_MAX_ATTEMPTS;
  const shouldRetry = Boolean(retryable) && (job.attempt || 1) < maxAttempts;
  const backoffSeconds = 30 * Math.pow(2, Math.max(0, (job.attempt || 1) - 1));

  const updated = {
    ...job,
    status: shouldRetry ? JOB_STATUS.QUEUED : JOB_STATUS.FAILED_PERMANENT,
    leasedBy: null,
    leaseExpiresAt: null,
    nextAttemptAt: shouldRetry ? new Date(current.getTime() + backoffSeconds * 1000).toISOString() : null,
    lastError: { code, message: String(message || "failed").slice(0, 400) },
    updatedAt: current.toISOString(),
  };
  if (!await store.replaceJson(jobKey(updated.id), updated, record.version)) return { ok: false, reason: "lease_changed" };
  return { ok: true, job: updated, exhausted: !shouldRetry };
}
