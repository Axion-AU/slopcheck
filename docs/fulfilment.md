# Paid report fulfilment

The A$79 report is produced and delivered without a person in the loop. This
document is the operator's view: what is bound, how to run it locally, and what
still needs a human before the live funnel is complete.

The commercial design is in `commercial-model.md`. This file describes the
implementation that exists in the repository today.

## Live deployment

The paid paths run on the fulfilment Worker at
`https://slopcheck-hooks.finneh.workers.dev`. The public site runs on
`https://slopcheck.axionventures.com.au`.

| Host | Purpose | Stripe webhook secret | Resend | R2 + durable store |
|---|---|---|---|---|
| `slopcheck-hooks.finneh.workers.dev` | The sole registered Stripe webhook and fulfilment Worker | yes | yes | yes |
| `slopcheck.axionventures.com.au` | Public site and non-payment routes; no Stripe webhook secret | no | yes | yes |

The registered `checkout.session.completed` destination is the **hooks** host:
`https://slopcheck-hooks.finneh.workers.dev/webhook/stripe`. Confirmed by Ethan on
6 December 2026. Keep exactly one registered production endpoint. The public `slopcheck`
Worker serves the site and does not hold `STRIPE_WEBHOOK_SECRET`; its health response
therefore correctly reports `stripeWebhookSecret:false`. Assess payment readiness on the
hooks Worker, not on the site host.

The hooks and public Workers use different `REPORT_SIGNING_KEY` values. The hooks Worker must
therefore generate report links on its own `workers.dev` host. Do not change its
`PUBLIC_BASE_URL` to the branded site unless both Workers are deliberately moved to the same
signing key and existing links have been considered. A short-lived synthetic-order probe verified
this boundary: the public Worker accepted its own signature; the hooks Worker rejected it.

The webhook handler reads the repository and buyer email directly from the checkout session
object in the event payload (`readSession()` in `src/fulfilment.js`); it does not call Stripe
to fetch the session. Delivery failures call `refundPayment()` when a restricted
`STRIPE_SECRET_KEY` is configured; without it the order is marked `refund_pending` for manual
refund. The key is optional and, if set, must be restricted to Refunds: Write. Stripe sends the
payment and refund receipts; SlopCheck sends only the delivery and failure emails
(`src/email/resend.js`). No accounting copy or order-confirmation email is sent.

## The path

```
Stripe Payment Link (A$79 AUD, repo URL as a custom field)
  -> POST /webhook/stripe            signature verified, event id claimed
  -> codeload tar.gz download        full tree, not the 40 file sample
  -> analysis + inventory + plan     src/fulfilment.js
  -> PDF rendered in the Worker      src/report/render.js, no external service
  -> R2 object + signed 7 day link   reports/{orderId}.pdf
  -> cron dispatch after 30-90 minutes
  -> one Resend email with PDF + Markdown attached and signed links
```

A failure at any step after payment emails the buyer with the reason, attempts a
refund through Stripe, and marks the order `refund_pending` when the attempt
cannot be made. No source code is retained: only the PDF and a small JSON order
record are written to R2.

## Bindings and secrets

Set the secrets with `wrangler secret put <NAME>`. None of them belong in the
repository or in `wrangler.jsonc`.

| Name | Kind | Required | Purpose |
|---|---|---|---|
| `STRIPE_WEBHOOK_SECRET` | secret | yes | Verifies `Stripe-Signature` (HMAC-SHA256, constant-time compare) |
| `RESEND_API_KEY` | secret | yes | Sends the report and failure emails |
| `STRIPE_SECRET_KEY` | secret | optional for intake | Checkout Sessions: Read for reconciliation. Refunds: Write for automatic refunds |
| `REPORT_SIGNING_KEY` | secret | recommended | Signs the download links. Falls back to `STRIPE_WEBHOOK_SECRET` |
| `GITHUB_TOKEN` | secret | recommended | Downloads the tarball at 5,000 req/hour instead of 60/hour anonymously |
| `REPORT_BUCKET` | R2 binding | yes | Stores the PDF and the order record |
| `ORDERS` | KV binding | no | Cheaper storage for the small order and event records; the PDF always goes to R2 |
| `PUBLIC_BASE_URL` | var | yes | Base URL for signed links. On `slopcheck-hooks` this is its own `workers.dev` origin so links are served by the Worker holding the matching signing key |
| `ANALYSIS_MODE`, `DELIVERY_DELAY_MIN_MINUTES`, `DELIVERY_DELAY_MAX_MINUTES`, `CHECKOUT_LIVEMODE`, `SLOPCHECK_PAYMENT_LINK_ID` | vars | yes on the public Worker | Async queue, 30–90 minute delivery window and checkout attribution guard |
| `LEADS`, `UMAMI_URL`, `UMAMI_WEBSITE_ID` | binding / vars | no | No-card invoice rail and server-side funnel events; no personal data in events |

### Minimum Stripe API permissions

- **Sandbox catalogue provisioning (one-time):** Products: **Write**, Prices: **Write**, Payment Links: **Write**. Stripe grants read access with write; no separate read grants are needed. Keep this `rk_test_` key out of both Workers and remove it from the intake vault after provisioning. Webhook registration is already handled in the Dashboard, so the provisioner does not need Webhook Endpoints access.
- **Sandbox fulfilment:** no Stripe API key permission is needed. The Worker trusts only a signed test webhook and reads the Checkout Session fields included in that event. `STRIPE_WEBHOOK_SECRET` is a per-endpoint signing secret, not an API key. If automated sandbox refunds are later enabled, add a separate test RAK with Refunds: **Write** only.
- **Production fulfilment:** no Stripe API key permission is needed for delivery; only the webhook signing secret on `slopcheck-hooks`. If automated refunds are enabled, add a separate live restricted API key with Refunds: **Write** only, stored on `slopcheck-hooks`; keep it on the hooks Worker. Scheduled recovery also needs Checkout Sessions: Read. The live product, price and Payment Link already exist, so no production catalogue-provisioning key is needed now.

No key used by a Worker needs Customers, Charges, PaymentIntents, Payouts, Balance, Account, or Webhook Endpoints permissions for this flow. Stripe API keys and webhook signing secrets are separate credentials and must never be committed to the repository.

Create the bucket once:

```
npx wrangler r2 bucket create slopcheck-reports
```

The Worker also needs `GITHUB_TOKEN` to see private repositories. A buyer cannot
submit a private repo URL they do not own, so the token should be a fine-grained
token with public-repository read only.

## Routes

| Route | Behaviour |
|---|---|
| `POST /webhook/stripe` | Verifies the signature, claims the event id, returns 200 within milliseconds and finishes the report in `ctx.waitUntil` |
| `GET /report/:orderId?exp=&sig=` | Serves the PDF when the HMAC signature is valid and unexpired. 403 on a bad signature, 410 when expired |
| `GET /health` | Lists which bindings are present, as booleans. No secret values |
| anything else | Handed to the static site through the `ASSETS` binding, unchanged |

Replay protection has two layers: the signature timestamp must be within five
minutes of now, and an event id is claimed in R2 the first time it is seen. A
second delivery of the same event returns `{ duplicate: true }` and does no work.

## Local run

No Cloudflare account needed. The test suite uses an in-memory R2 bucket and a
canned `fetch` that answers codeload, Resend and Stripe.

```
npm test
```

To see the report a buyer receives, against the fixture repository:

```
npm run preview                     # writes .tmp/report.pdf
```

To drive the webhook by hand, mocked end to end:

```
node --test test/webhook.test.js
```

That test signs a `checkout.session.completed` with a known secret, posts it to
the Worker handler, then asserts: HTTP 200, order `delivered`, a PDF in the mock
bucket that starts `%PDF-1.4` (also written to `.tmp/test-report.pdf`), and one
Resend call carrying that PDF as an attachment.

For a real Stripe test event without a tunnel, Stripe's CLI forwards to a local
server; the Worker itself is not runnable under plain Node because it expects
`env.ASSETS`. Two options:

```
# 1. Local Worker with real bindings
npx wrangler dev
stripe listen --forward-to http://localhost:8787/webhook/stripe

# 2. Replay a captured event against the deployed Worker
stripe trigger checkout.session.completed
```

`wrangler dev` reads the R2 binding and `vars` from `wrangler.jsonc`; the
secrets come from `.dev.vars` (git-ignored):

```
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_SECRET_KEY=sk_test_...
RESEND_API_KEY=re_...
REPORT_SIGNING_KEY=local-dev-signing-key
GITHUB_TOKEN=github_pat_...
```

## Deploy

There are two Workers built from the same entry point, with separate configs and responsibilities:

- `slopcheck` (`wrangler.jsonc`) owns `slopcheck.axionventures.com.au`, serves the public site and non-payment routes, and has no Stripe webhook signing secret.
- `slopcheck-hooks` (`wrangler.hooks.jsonc`) is the only registered Stripe webhook receiver. It has no custom domain or site assets; it uses the shared `slopcheck-reports` R2 bucket and its own `workers.dev` URL for signed report links.

Both Wrangler Workers use the async flow and a shared R2 bucket. Use the hooks origin as the runner’s `WORKER_BASE_URL` so runner completion signs with the hooks key and runner failures can use its refund key. The public Worker’s cron dispatches the stored email, including its existing hooks-signed download link. The hooks Worker has no cron.

Configure the webhook signing secret, restricted Stripe refund key, and runner bearer token on the hooks Worker. Give each Worker its own report signing key. Both need Resend because hooks sends failure email and the public scheduler sends due reports. The hooks Worker persists paid orders independently of the refund key. Production changes go through GitHub and the Cloudflare build, as defined in [repository governance](../GOVERNANCE.md).

Before activating checkout, verify the hooks health endpoint, the runner’s hooks origin, and a sandbox purchase through scheduled delivery and a refund. The public host should continue to report that it has no Stripe webhook signing secret.

### Invoice requests

The public Worker stores an invoice request in the private `REPORT_BUCKET` under `leads/<id>.json` for up to 30 days and keeps a short-lived `lead:` KV copy. The durable record is readable from `/internal/ops/leads` with the existing `RUNNER_AUTH_TOKEN`; no account-level KV permission is required. A scheduled cleanup removes records older than 30 days. The Worker also sends one internal notification to the Axion ops inbox. Reply with invoice and delivery details, then remove the processed lead. The form also offers a separate email link.

## Current offer state

The A$79 checkout is live. Both the home page and `/report/` expose the active Stripe Payment Link `https://buy.stripe.com/7sYcN54Oo1QG0dm9Rxasg01`, and the product is marked `InStock`. Verified on 10 December 2026 against the deployed site, the Stripe API (active link, single A$79 AUD line item) and both Workers’ binding settings. No live payment was initiated; fulfilment parity was established from the tested sandbox path and the production configuration.

The Resend API reports `mail.axionventures.com.au` as `verified`, and Stripe charges and payouts are enabled on `acct_1JY8q2FT12KWgNTD`. The account display name is not evidence that the account is closed. Do not use a live payment to test fulfilment.


Stripe sends payment and refund receipts. Review any `refund_pending` order through the operator runbook.

## Tests

`npm test` runs the full unit and integration suite (run `npm run build` first so
`public/analysis.js` exists). The ones that matter for this path:

- `test/signature.test.js` — signature accept/reject: wrong secret, tampered
  body, stale and future timestamps, missing header, v0-only header, missing
  secret, multiple `v1` values, constant-time compare.
- `test/webhook.test.js` — checkout to delivered PDF, bad signature rejected
  with no side effects, replay acknowledged once, other event types ignored,
  unreadable repo refunded and emailed, no-key refund marked pending, tampered
  and expired download links.
- `test/report.test.js` — report structure against the fixture repo: coverage,
  plan ordering, effort ranges, summary bounds, no security claims, inventory
  from manifest and lockfile, missing lockfile reported as unknown.
- `test/pdf.test.js` — PDF bytes: header, trailer, every xref offset points at
  its object, page count, footer on every page, content in order, wrapping.

The fixture repository is `test/fixtures/messy-repo`: committed `.env`, a
key-shaped string, no tests, `strict: false`, `innerHTML`, `eval`, a 960 line
file, a GPL production dependency, a wildcard range and no project licence.
