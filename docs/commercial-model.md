# Commercial model: owner-independent paid tier

## Principle

Revenue must not depend on Ethan or any other person being available. The free
scan acquires attention; the paid product is an automated written report that a
customer can buy at 2am and receive without a human touching it. Human review
stays as a premium add-on, not as the core offer.

## Offer ladder

| Tier | Price | What the buyer gets | Who fulfils |
|---|---|---|---|
| Free scan | A$0 | Score, findings, evidence, shareable link | Browser |
| Written report | A$79 inc GST | 8-12 page PDF: every finding with file evidence, remediation order, effort estimate, and a one-page client-ready summary | Automated |
| Human review | A$490 + GST | The report plus a person reading the code and a 30 minute call | Ethan, 3 business days |

The paid report is not a longer scan. It re-runs the analysis against the full
tree (not a 40-file sample), adds dependency and licence inventory from the
manifest and lockfile, and turns findings into an ordered remediation plan with
effort ranges. Its value is the prioritisation and the client-ready summary,
which is what Priya forwards.

## Fulfilment path (automated)

1. Stripe Payment Link on the results page, A$79 AUD, card and Apple/Google Pay.
   Stripe collects the repo URL as a custom field.
2. `checkout.session.completed` webhook to a Cloudflare Worker.
3. Worker fetches the repository tarball from `codeload.github.com`, runs the
   same analysis module plus the deeper inventory pass, writes the report.
4. Report rendered to PDF in the Worker, stored in R2 with a 7 day signed URL.
5. Resend sends the PDF to the Stripe customer email, from
   `reports@mail.axionventures.com.au`.
6. A copy of the metadata (repo, score, order id) goes to the Axion operations
   inbox for accounting. No source code is retained after the report is built.

Failure handling: if the repo is private, renamed or unreadable, the Worker
emails the buyer within 10 minutes with a one-click refund link. No human
required either way.

## Costs per report

| Item | Cost |
|---|---|
| Stripe AU domestic card fee (1.75% + A$0.30) | A$1.68 |
| Worker CPU and requests | under A$0.01 |
| R2 storage and egress (7 day retention, ~2 MB) | under A$0.01 |
| Resend transactional email | A$0.00 (existing plan) |
| **Total variable cost** | **~A$1.70** |
| **Contribution per report (ex GST)** | **~A$70.12** |

Two reports a month clears the A$80 net recurring goal for the microventure
programme on contribution, before any subscription revenue.

## What is authorised and what is not

Authorised today: the free tool, the A$490 human review invoiced by Axion, the
site, the subdomain, the acquisition content.

Not authorised today, and the only blockers to going live with A$79:
1. A Stripe (or equivalent) account and payment processing for Axion Ventures.
2. Consumer terms: refund policy, GST treatment, and the statement that the
   report is a heuristic review and not a security audit or professional advice.
3. A verified transactional sending identity for `mail.axionventures.com.au`.

Until those exist the page must not accept money. It may collect interest.

## Risks and mitigations

- **False confidence in the report.** Every finding carries its limitation, and
  the report opens with the same boundary statement as the site. The report
  never says "secure" or "safe".
- **Liability for a missed issue.** Terms limit the report to the checks
  performed, list them explicitly, and cap liability at the price paid.
- **Refund disputes.** Automatic refund if the report cannot be generated;
  otherwise refund within 14 days if the report was not delivered as described.
- **GitHub rate limits and repo size.** Server-side fulfilment uses an
  authenticated GitHub token, so the free tool's 60 req/hour browser limit does
  not apply to paid orders.
