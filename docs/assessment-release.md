# A$79 assessment release

## Deployment controls

The release bundle sets `ANALYSIS_MODE=async`. The paid site build uses a purchase link only when `SLOPCHECK_CHECKOUT_URL` is set to a verified Stripe checkout URL. The Worker separately requires a matching Stripe Payment Link ID, a mode and all fulfilment bindings. Use an authorised R2 report bucket for order and assessment records. Leave `ORDERS` unbound for this release so all reads and conditional writes use the same durable backend.

| Setting | Required behavior |
| --- | --- |
| `SLOPCHECK_PAYMENT_LINK_ID` | The Stripe Payment Link ID for this assessment |
| `CHECKOUT_LIVEMODE` | `false` for a sandbox test and `true` only after release approval |
| `STRIPE_WEBHOOK_SECRET`, `STRIPE_SECRET_KEY` | Same Stripe environment as the link |
| `RUNNER_AUTH_TOKEN` | Same secret in the Worker and Nexus Debian runner |
| `RESEND_API_KEY`, `REPORT_SIGNING_KEY` | Existing approved sender credentials and report signing secret |
| `PUBLIC_BASE_URL` | The Worker origin serving the signed downloads |

Run `npm ci`, `npm run build`, `npm test`, and a Wrangler dry run before deployment. Place the existing Nexus Debian runner against the same Worker origin. Verify the A$79 AUD link in Stripe sandbox, a signed paid event, a durable job, the emailed report and all three signed downloads. Verify a controlled failure can refund the matching sandbox payment. Check existing status and rollback configuration before changing traffic. Do not enable the public purchase link while this verification is pending.

A runner stores the first resolved commit before downloading. Reclaimed jobs reuse it. A durable delivery record preserves the reports' inputs so a retry can deliver the same artifacts without scanning again. R2 conditional writes protect the lease and revision record. The delivery payload and its idempotency key are reused on retry. Resend's deduplication period is 24 hours. Support should reconcile older delivery retries with the provider before resending outside that period. [Cloudflare R2 conditional writes](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) · [Resend retry window](https://resend.com/docs/dashboard/emails/idempotency-keys)

## Provider access

The connected Cloudflare account is Fusion Party Australia. Its API returned Worker not found for `slopcheck`, and the public SlopCheck site returned 404 at `/health`. No Stripe sandbox credential was available in the task environment. These checks leave provider-backed attribution, delivery, refund, and marginal billing verification open. No live checkout or deployment is part of this verification.
