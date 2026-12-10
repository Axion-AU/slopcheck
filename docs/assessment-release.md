# A$79 assessment release

## Deployment controls

Both production Workers Builds connections deploy from `main`. The public Worker uses `npx wrangler deploy --config wrangler.jsonc`, and the hooks Worker uses `npx wrangler deploy --config wrangler.hooks.jsonc`. Both Wrangler configurations preserve existing runtime settings. Keep encrypted runtime secrets on their respective Workers.

The public site links to the A$79 live Stripe Payment Link. The hooks Worker verifies signed live payment events for that link, while the sandbox uses its own link ID, signing secret and R2 bucket. Both run the same async fulfilment code. The production Workers share the `slopcheck-reports` R2 bucket, and the runner polls the hooks Worker.

Run `npm ci`, `npm run build`, `npm test`, and Wrangler dry runs for both configurations before release. Verify both deployments, the runner connection, the live checkout page and the Stripe webhook destination without submitting payment. The hooks Worker also reconciles paid sessions every five minutes. Its existing Stripe API key needs Checkout Sessions read permission for that recovery path. Signed webhook intake and durable order creation work independently of that key.

A runner stores the first resolved commit before downloading. Reclaimed jobs reuse it. A durable delivery record preserves the reports' inputs so a retry can deliver the same artifacts without scanning again. R2 conditional writes protect the lease and revision record. The delivery payload and its idempotency key are reused on retry. Resend's deduplication period is 24 hours. Support should reconcile older delivery retries with the provider before resending outside that period. [Cloudflare R2 conditional writes](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) · [Resend retry window](https://resend.com/docs/dashboard/emails/idempotency-keys)
