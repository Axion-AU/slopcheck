# Funnel event contract

The browser tracker (`public/analytics.js`) and scan bridge
(`public/instrument-scan.js`) send named events to Umami when the collector is
configured. With no tracker, no Umami vars or Do Not Track enabled, they are
no-ops.

Collector: `https://analytics.axionventures.com.au/script.js` with website id
`7694f18a-7ce0-4b5e-afba-05d35c75e499`. `public/_headers` allows this origin
under the site content security policy.

## Events

| Event | Source | Properties |
|---|---|---|
| `slopcheck_visit` | every page | `entry_path`, `referrer_host`, present UTM parameters |
| `scan_started` | `[data-funnel-scan-form]` submit | `repo_public` |
| `scan_completed` | result becomes visible | `scan_ok`, `grade`, `finding_count`, optional `score`, `duration_ms` |
| `report_viewed` | result becomes visible | `grade`, `finding_count`, optional `score` |
| `price_viewed` | `[data-funnel-price]` enters viewport | `price`, `currency`, `tier`, `rail` |
| `upgrade_intent` | `[data-funnel]` click | `price`, `currency`, `tier`, `source_cta` |
| `checkout_started` | `[data-checkout-rail]` click (only when checkout is enabled) | the upgrade properties plus `rail` |
| `lead_form_viewed` | invoice CTA click | `rail` |
| `lead_email_submitted` | `#leadForm` submit | `rail` |
| `invoice_request_submitted` | server, `POST /api/lead` | `rail` |
| `purchase_completed` | server, successful checkout terminal state | `order_id`, `price`, `currency`, `rail` |
| `outbound_click` | outbound links marked with the event | declared static properties |

## Privacy boundary

No event carries a repository name or URL, an email address, source code, a
finding title or an order identifier other than the opaque internal `order_id`
on `purchase_completed`. UTM values are capped at 120 characters. `score` is
the legacy risk index (lower is better) emitted by the browser engine only when
it is present; it is not a quality score and is never shown to readers as one.

## Reconciliation note

The event names above are the ones implemented by the installed scripts. The
earlier names in `docs/free-scanner-product-spec.md`
(`finding_prompt_copied`, `share_copied`, `upgrade_clicked`, `sponsor_clicked`)
were proposed but are not wired; the specification should be read as a roadmap,
not the live contract.
