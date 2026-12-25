# SlopCheck Operations Runbook (`standard-79` v4.0.0)

This runbook documents the deployed infrastructure, required configuration and secrets, measured resource consumption, unit economics, monitoring commands, secret/log hygiene controls, and rollback procedures for the A$79 SlopCheck automated assessment service.

---

## 1. Infrastructure Inventory

| Component | Identifier / Path | Environment | Notes |
| --- | --- | --- | --- |
| Primary web & control-plane Worker | `slopcheck` (`https://slopcheck.axionventures.com.au`) | Production (currently static assets on `ef7e6b6`) | Target unified Worker via `cf deploy` (default mode) |
| Legacy live webhook Worker | `slopcheck-hooks` (`https://slopcheck-hooks.finneh.workers.dev`) | Production (legacy sync handler, target of Stripe `we_1UjBIlFT12KWgNTDKotrgCIU`) | Supports `cf deploy --mode hooks` fallback |
| Isolated sandbox Worker | `slopcheck-sandbox` (`https://slopcheck-sandbox.finneh.workers.dev`) | Sandbox (`cf deploy --mode sandbox`) | Deployed v4.0.0 with `20-40s` delay window & Cron `* * * * *` |
| Cloudflare Account | `cc9b45db1f4b414820c9c2d38e83b295` | `axionventures.com.au` zone `8218f370db202b042676e13729603851` | Managed via `~/.local/bin/cf` (`cf@1.0.0-rc.7` in deploy dir) |
| Production R2 Bucket | `slopcheck-reports` | Production | Stores PDFs, Markdown backlogs, JSON evidence, orders, jobs, scheduled deliveries |
| Sandbox R2 Bucket | `slopcheck-reports-sandbox` | Sandbox | Created & bound exclusively to `slopcheck-sandbox` |
| Runner Docker Image (`nexus-debian`) | `slopcheck-runner:v4.0.0` (also tagged `slopcheck-runner:m1`, `sha256:ad53d561...`) | Host container image | Node 22 + TS AST 5.8.3, Gitleaks 8.30.1, Opengrep 2.1.0 (331 MIT SAST rules), OSV 2.7.1, Oxlint 1.96.0, dependency-cruiser 18.9.0, Lizard 1.26.1, Ruff 0.17.6, Trivy 0.77.0, Impeccable 0.1.37+engine, Vale 3.29.0 |
| Runner Config & Secrets Directory (`nexus-debian`) | `/mnt/storage/Documents/slopcheck-runner` (`chmod 700`) | Host (MergerFS `/mnt/storage`) | Stores `docker-compose.*.yml` and `chmod 600` `.env` / secrets files; never committed to git |
| Deploy Checkout Directory (`nexus-debian`) | `/mnt/storage/Documents/slopcheck-deploy` | Host (MergerFS `/mnt/storage`) | Clean synced checkout with `cf@1.0.0-rc.7` + `wrangler@^4.171.0` |

---

## 2. Required Bindings, Vars & Secrets (`ANALYSIS_MODE=async`)

In `src/worker.js`, async checkout ingestion enforces strict payment-link, livemode, currency (`aud`), amount (`7900`), and secret verification before admitting an order (`POST /webhook/stripe` returns `503 Checkout attribution is not configured` if any required binding is missing):

| Binding / Variable | Kind | Required For Async | Purpose |
| --- | --- | --- | --- |
| `REPORT_BUCKET` | R2 Bucket | Yes | Orders, idempotency event records, job leases, deliverables, scheduled delivery markers |
| `ASSETS` | Static Assets | Yes (`slopcheck` / `slopcheck-sandbox`) | Serves static site; `runWorkerFirst` intercepts `/webhook/*`, `/report/*`, `/internal/*`, `/health` |
| `ANALYSIS_MODE` | Text var (`async`) | Yes | Enables job queue + Docker runner + durable Cron delivery |
| `PUBLIC_BASE_URL` | Text var | Yes | Signed report link base URL |
| `OPS_EMAIL` | Text var (`mail@finneh.xyz`) | Recommended | Operational accounting BCC on report delivery & failure alerts |
| `DELIVERY_DELAY_MIN_MINUTES` / `_MAX_MINUTES` | Text vars (`30` / `90`) | Yes (prod default) | Uniform random scheduled delivery window; overridden in sandbox by `*_SECONDS` (`20` / `40`) |
| `CHECKOUT_LIVEMODE` | Text var (`"true"` prod / `"false"` sandbox) | Yes | Rejects mismatched test vs live Stripe webhook events |
| `SLOPCHECK_PAYMENT_LINK_ID` | Text var (`plink_...`) | Yes | Ensures only authorised SlopCheck checkout links create orders |
| `STRIPE_WEBHOOK_SECRET` | Secret | Yes | Verifies `Stripe-Signature` HMAC-SHA256 |
| `STRIPE_SECRET_KEY` | Secret (`sk_...` / `rk_...` with Refunds write) | Yes | Issues automatic refunds when a job fails (`not_found`, invalid repo, etc.) |
| `RESEND_API_KEY` | Secret | Yes | Immediate confirmation/failure emails + scheduled report delivery emails (with PDF/MD/JSON attachments) |
| `REPORT_SIGNING_KEY` | Secret | Yes | HMAC-SHA256 signing key for 7-day download URLs (`GET /report/:orderId?exp=&sig=`) |
| `RUNNER_AUTH_TOKEN` | Secret | Yes | Bearer token authenticating the Docker runner and `/internal/ops/status` |
| `GITHUB_TOKEN` | Secret (optional, public-repo read) | Recommended | Raises GitHub tarball acquisition limit from 60/hr to 5,000/hr |

---

## 3. Delivery Scheduling & Fulfilment Flow

1. **Webhook (`POST /webhook/stripe`)**: Verifies Stripe HMAC, validates livemode/payment-link/AUD-7900 invariants, deduplicates by `event.id`, creates the immutable `orders/<orderId>.json` record once with a uniform-random `scheduledDeliveryAt` inside the configured window (`30–90 min` production, `20–40 s` sandbox), enqueues `jobs/<orderId>.json`, and immediately dispatches the **order confirmation email** (idempotency key `order-confirmation/<orderId>`).
2. **Runner execution (`slopcheck-runner`)**: Claims pending job, resolves & pins immutable GitHub commit SHA, executes multi-scanner assessment in `/tmp` on read-only rootfs, uploads PDF/Markdown/JSON deliverables, removes temp directory immediately, and calls `POST /internal/jobs/:id/complete` — releasing the Docker worker without sleeping.
   - If `now >= scheduledDeliveryAt` at completion time, delivery happens immediately; otherwise the Worker writes `scheduled-deliveries/<orderId>.json` and sets order status to `ready_for_delivery`.
3. **Failure handling**: On failure (e.g. `not_found`, empty/oversized repo), the control plane immediately sends a plain-language failure email and issues an automatic Stripe refund (`status: "refunded"`), or marks `refund_pending` when `STRIPE_SECRET_KEY` is unavailable or the Stripe call fails so no failed order can disappear silently.
   - **Manual fallback:** Refer `refund_pending` orders to an authorised Axion Stripe operator. Reconcile the order against the Stripe refund record before treating it as refunded. A failure email is not a refund receipt.
4. **Durable Cron dispatch**: Cloudflare Cron invokes `scheduled()` on the public and sandbox Workers every minute (`"* * * * *"` in `wrangler.jsonc` and `cloudflare.config.ts`) and on the hooks Worker every five minutes (`"*/5 * * * *"` in `wrangler.hooks.jsonc`), scanning `scheduled-deliveries/` and dispatching due reports using an R2 ETag 60-second lease (`deliveryLeaseUntil`) plus Resend idempotency key `assessment/<orderId>`. On the hooks Worker (`CHECKOUT_LIVEMODE=true`, no `ASSETS` binding), each scheduled tick also reconciles completed live paid Stripe Checkout sessions that missed the webhook. Recovered live orders record `purchase_completed` once through a `purchase-events/<orderId>.json` marker; test-mode sessions fail the `livemode` checks and never count as revenue.

---

## 4. Measured Resource Consumption & Unit Economics

### Hardened Container Measurement (`nexus-debian`, `slopcheck-runner:v4.0.0`)

Measured against `Axion-AU/slopcheck` (67 files, `478,651` bytes, pinned commit `678db33ddfc52ebb9e642eb3e9c86a96097bf216`) inside `--read-only --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128 --memory 4g --cpus 2.0 --tmpfs /tmp:rw,noexec,nosuid,size=1024m`:

- **Assessment engine wall time**: `3,678 ms` (`durationMs: 3,770 ms`; full container process invocation `4,938 ms`)
- **Peak memory (`maxRssKb`)**: `187,472 KB` (~`183.1 MiB` RSS; `60.9 MB` V8 heap used)
- **CPU time**: `1,452 ms` user / `68 ms` system
- **PDF deliverable size**: `172,871 bytes` (`%PDF-1.4`) alongside Markdown backlog and JSON evidence
- **Temp cleanup**: `0` leaked `slopcheck-*` directories in `/tmp`
- **Container image disk footprint**: `1.57 GB` (`slopcheck-runner:v4.0.0`)

### Estimated Cost Per A$79 AUD Order

| Provider / Line Item | Usage Per Order | Estimated Unit Cost (AUD) |
| --- | --- | --- |
| Docker runner compute (`nexus-debian`) | ~4–15s CPU/RAM burst on self-hosted host | A$0.00 incremental |
| Cloudflare Workers + R2 + 1-min Cron | ~5–15 subrequests + 43,200 Cron ticks/mo + ~0.5 MB R2 storage/order | ~A$0.00 (within Workers Paid A$5/mo or Free tier R2 free allowance) |
| Resend transactional emails | 2 emails/order (confirmation + scheduled delivery with attachments) | ~A$0.00 (Free tier up to 3,000/mo; ~A$0.001/email at scale) |
| Stripe processing fees (AU) | 1.75% + A$0.30 domestic AU cards (~A$1.68); ~3.5% + A$0.30 international cards (~A$3.07) | A$1.68 – A$3.07 |
| **Net contribution before fixed overhead** | Per A$79 order | **~A$75.90 – A$77.30** |

---

## 5. Operational Monitoring & Secret Hygiene

### Monitoring Commands (for Stallard / Operator)

```bash
# 1. Read-only readiness for the live Stripe webhook and fulfilment Worker
# NOTE: /health returns HTTP 200 with ok:false when report storage is not durable
# (intake/webhook then fail closed with 503). curl -f alone passes — always read
# the body's ok field (and role: public vs hooks) before judging readiness.
curl -fsS https://slopcheck-hooks.finneh.workers.dev/health
# Public site only (do not use its Stripe flags to judge paid fulfilment)
curl -fsS https://slopcheck.axionventures.com.au/health
# Sandbox, if checking a test order: https://slopcheck-sandbox.finneh.workers.dev/health

# 2. Protected operational status ledger (counts by status, pending scheduled deliveries, top 20 orders without emails)
TOK="$(grep '^RUNNER_AUTH_TOKEN=' /mnt/storage/Documents/slopcheck-runner/.env.prod | cut -d= -f2-)"
curl -sS -H "Authorization: Bearer $TOK" https://slopcheck.axionventures.com.au/internal/ops/status
# Durable invoice leads (private response; only call from an authorised operator session)
curl -sS -H "Authorization: Bearer $TOK" https://slopcheck.axionventures.com.au/internal/ops/leads

# 3. Docker runner health & structured logs on nexus-debian
docker inspect --format '{{.State.Health.Status}}' slopcheck-runner
docker logs --tail 50 slopcheck-runner
```

Stripe delivers live Checkout events to the hooks Worker, not to the public site. Check `ok`, `storeDurable` and the bindings required by [the fulfilment guide](./fulfilment.md) on that Worker. The public site's Stripe flags can correctly be false. `orderKv:false` does not indicate a degraded order store when the R2 binding is present and `storeDurable:true`. These flags report configuration presence, not payment, runner or email delivery success.

### Secret & Log Hygiene Controls Verified

- `/health` exposes boolean flags only; `/internal/ops/status` omits customer email addresses, tokens, and source payloads.
- Runner structured logs emit only `jobId`, `repository`, pinned `revision`, timing, file counts, and error codes (`job_claimed`, `job_pinned`, `job_completed`, `job_failed`, `poll_error`) — never environment variables, tokens, customer emails, or repository source files.
- Secret files on `nexus-debian` live under `chmod 700` `/mnt/storage/Documents/slopcheck-runner` with `chmod 600` (`umask 177`) permissions; container runs read-only as UID/GID `65532:65532` with `noexec,nosuid` tmpfs.

---

## 6. Rollback Procedures

### Rollback 1: Cloudflare Worker

```bash
export PATH="$HOME/.nvm/versions/node/v24.16.0/bin:$PATH"
cd /mnt/storage/Documents/slopcheck-deploy

# List recent deployments to find the prior known-good version ID
./node_modules/.bin/cf workers deployments list --worker slopcheck --per-page 5

# Re-promote the prior version (100% traffic)
./node_modules/.bin/cf workers deployments create --worker slopcheck --version <PREVIOUS_VERSION_ID>
```

### Rollback 2: Docker Runner (`nexus-debian`)

```bash
cd /mnt/storage/Documents/slopcheck-runner
docker compose down
# Re-tag previous known-good image ID if needed:
# docker tag <PREVIOUS_IMAGE_ID> slopcheck-runner:v4.0.0
docker compose up -d
docker inspect --format '{{.State.Health.Status}}' slopcheck-runner
```

---

## 7. Host Disk Headroom Notice (`/var` on `nexus-debian`)

- `/dev/nvme0n1p3` (`/var`, Docker storage) is currently at **`61G / 64G` (`100%` non-root usage, `0 Avail` non-root)**.
- Runner compose files, deploy checkouts, and `json-file` logs (`10m x 3` rotation) keep additional `/var` growth bounded, and build cache was pruned (`91.88 MB`).
- Largest safe reclaim candidate identified (exited non-SlopCheck container holding `9.52 GB` writable layer; **requires founder approval before deletion**):

```bash
docker rm crawl4ai-9bn7uk39zah8icddqunpjyph-20261110T142125
```
