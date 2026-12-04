# Paid report fulfilment

The A$79 report is produced and delivered without a person in the loop. This
document is the operator's view: what is bound, how to run it locally, and what
is still missing before money can be taken.

The commercial design is in `commercial-model.md`. This file describes the
implementation that exists in the repository today.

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
| `STRIPE_SECRET_KEY` | secret | no | Issues the automatic refund on failure. Without it the order is marked refundable and refunded manually |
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

Deploying adds a Worker entry point that also serves the static site. The site
itself is unchanged — routes that are not `/webhook/*`, `/report/*` or `/health`
are served by the `ASSETS` binding exactly as before — but the deploy has not
been performed because the bindings above do not exist yet.

```
npx wrangler r2 bucket create slopcheck-reports
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put REPORT_SIGNING_KEY
npx wrangler secret put GITHUB_TOKEN
npx wrangler deploy
```

After deploying, check `https://slopcheck.axionventures.com.au/health` — every
configured flag should read `true` before the Payment Link is switched on.

## Still needs the founder

These are the three items in `commercial-model.md` that code cannot supply:

1. **A Stripe account for Axion Ventures**, the A$79 Payment Link, and the
   webhook endpoint registered against `https://slopcheck.axionventures.com.au/webhook/stripe`.
2. **Consumer terms**: refund policy, GST treatment, and the statement that the
   report is a heuristic review and not a security audit or professional advice.
   The report body already carries that boundary on every copy.
3. **A verified sending identity** for `mail.axionventures.com.au` in Resend.
   Until the domain is verified, Resend rejects the send and the order fails
   into the refund path.

Until all three exist, the page must not accept money.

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
