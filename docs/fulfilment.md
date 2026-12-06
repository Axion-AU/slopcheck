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
| `slopcheck-hooks.finneh.workers.dev` | Fulfilment (webhook, report, health) | yes | yes | yes |
| `slopcheck.axionventures.com.au` | Public site; also exposes the same routes. Since 6 Dec 2026 it also has the Stripe, Resend and signing secrets | yes | yes | yes |

The Stripe endpoint for `checkout.session.completed` is confirmed (founder,
6 Dec 2026) as the **hooks** host:
`https://slopcheck-hooks.finneh.workers.dev/webhook/stripe`.

Both hosts can now verify signatures: an unsigned `POST /webhook/stripe`
returns `400 missing_header` on either host. Therefore an unsigned probe can no
longer tell you which host Stripe calls. The Stripe dashboard is the only source
for the registered destination.

`STRIPE_SECRET_KEY` is **not** required to deliver an order. The webhook handler
reads the repository and buyer email directly from the checkout session object
in the event payload (`readSession()` in `src/fulfilment.js`) and never calls
Stripe to fetch the session. The key is used only by `refundPayment()` after a
delivery failure; without it the order is marked `refund_pending` for a manual
refund.

## The path

```
Stripe Payment Link (A$79 AUD, repo URL as a custom field)
  -> POST /webhook/stripe            signature verified, event id claimed
  -> codeload tar.gz download        full tree, not the 40 file sample
  -> analysis + inventory + plan     src/fulfilment.js
  -> PDF rendered in the Worker      src/report/render.js, no external service
  -> R2 object + signed 7 day link   reports/{orderId}.pdf
  -> Resend email with the PDF attached and the link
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
| `STRIPE_SECRET_KEY` | secret | no | Issues the automatic refund after a failed delivery. Fulfilment does not use it. Without it the order is marked refundable and refunded manually |
| `REPORT_SIGNING_KEY` | secret | recommended | Signs the download links. Falls back to `STRIPE_WEBHOOK_SECRET` |
| `GITHUB_TOKEN` | secret | recommended | Downloads the tarball at 5,000 req/hour instead of 60/hour anonymously |
| `REPORT_BUCKET` | R2 binding | yes | Stores the PDF and the order record |
| `ORDERS` | KV binding | no | Cheaper storage for the small order and event records; the PDF always goes to R2 |
| `PUBLIC_BASE_URL` | var | yes | Base URL for signed links (`https://slopcheck.axionventures.com.au`) |
| `OPS_EMAIL` | var | no | Receives one accounting copy per delivered order |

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

There are two deployments of the same Worker code:

- `slopcheck` owns the custom domain `slopcheck.axionventures.com.au` and serves
  the public site. Since 6 Dec 2026 it also has the Stripe, Resend and signing
  secrets, so it can technically verify and fulfil.
- `slopcheck-hooks` serves the supported paid path and has the webhook secret,
  Resend key, report bucket, signing key and durable store. This is the host
  Stripe calls.

Deploy the hooks Worker from a separate Wrangler config: same `main`, `assets`,
R2 and KV bindings as `wrangler.jsonc`, `"name": "slopcheck-hooks"`, and **no
`routes` block** (the custom domain belongs only to the `slopcheck` Worker).

Set its secrets with `wrangler secret put <NAME>` while that Worker is selected,
then check `https://slopcheck-hooks.finneh.workers.dev/health`. The
`stripeWebhookSecret`, `resendApiKey`, `reportBucket`, `signingKey` and
`storeDurable` flags must all read `true`. `stripeSecretKey` may read `false`
and only disables the automatic refund.

## Current offer state

As of 6 Dec 2026 the A$79 checkout is intentionally paused. `/report/` says
"Checkout is paused while we verify delivery"; JSON-LD marks the A$79 report
`OutOfStock`; and the `buy.stripe.com` link is not on `/` or `/report/`. No live
money is at risk while it is paused.

The delivery path itself is wired: Stripe sends `checkout.session.completed` to
the hooks host, that host has the webhook secret, Resend key, R2 bucket and
durable store, and the mocked end-to-end test delivers a PDF. A real purchase
has not been made, because the standing constraint is zero spend.

## Still needs the founder

1. **Confirm the Resend sending identity** for `mail.axionventures.com.au` is
   verified. The hooks health flag only proves the API key is present, not that
   the domain is verified.
2. **Re-enable checkout** on the live build once the sending identity is
   confirmed. The live build is not this repository's `main`; record the deploy
   that removes the pause.

`STRIPE_SECRET_KEY` is not required: the founder chose manual refunds for now
(6 Dec 2026). A failed delivery is marked `refund_pending` for manual action.

Do not remove the pause until the Resend identity is confirmed.

## Tests

`npm test` runs 79 tests. The ones that matter for this path:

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
