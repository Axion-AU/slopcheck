# Invoice lead capture

SlopCheck offers a no-card invoice route for the A$79 assessment. This document describes how a real request is stored, retrieved and retained without relying on account-level Cloudflare KV access.

## Request path

`POST /api/lead` validates the email, repository and optional note, enforces the per-IP hash rate limit, then:

1. writes a short-lived 30 day copy to the `LEADS` KV namespace;
2. writes the authoritative record to the private `REPORT_BUCKET` at `leads/<lead-id>.json`;
3. sends one internal notification to `hello@axionventures.com.au` through the existing Resend binding;
4. emits the `invoice_request_submitted` analytics event when tracking is allowed.

The customer receives no acknowledgement from this route. Stripe owns payment receipts; the two customer messages remain report delivery and failure.

A lead is not a buyer. Only the record's content, a reply, a payment or an invoice request with valid delivery details establishes commercial intent.

## Protected access

`GET /internal/ops/leads` returns the durable lead records. It requires the existing `RUNNER_AUTH_TOKEN` bearer credential, uses the same constant-time verification as the runner APIs and returns `Cache-Control: no-store`. It is not a public route and must never be exposed through the ASSETS fallback.

Operators can read it from an authorised host session:

```bash
TOK="$(grep '^RUNNER_AUTH_TOKEN=' /mnt/storage/Documents/slopcheck-runner/.env.prod | cut -d= -f2-)"
curl -sS -H "Authorization: Bearer $TOK" \
  https://slopcheck.axionventures.com.au/internal/ops/leads
```

Do not paste response bodies into commits, chat or public reports. The organisation-side register is `scripts/slopcheck_leads.py` in the OpenClaw workspace. It pulls through this endpoint, stores records in a private local SQLite register and queues idempotent Attio sync.

## Retention and cleanup

The terms state that email, repository address and optional note are kept for up to 30 days. The Worker's scheduled handler removes `leads/` records older than 30 days. The KV copy also expires after 30 days. Remove a processed lead when no longer needed.

## Analytics provenance

The five `invoice_request_submitted` events visible in Umami on 22 December were generated on 5 December 2026, between 14:47 and 15:00 UTC, from one server-side session (`cc22dee9-8967-5217-9a39-d8c371419ab9`). That same session produced a `purchase_completed` event at 21:33 UTC for the synthetic test order `cs_test_stallard_fulfilment_1`. A second session at 15:00 UTC carried explicit QA markers (`utm_source=internal&utm_medium=qa&utm_campaign=slopcheck-funnel-test&debug=1`) and produced `lead_email_submitted`, `checkout_started` and `upgrade_intent` events for `Axion-AU/zetto`. The five invoice events were test activity, not five buyer enquiries, and no corresponding KV records were present on 22 December.

Analytics event counts are not proof of persistence or commercial demand. Use the durable record and payment evidence for decisions.
