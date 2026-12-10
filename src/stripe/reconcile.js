import { CANONICAL_PAYMENT_LINK_ID, isValidCheckoutAmount } from "./contract.js";

const STATE_KEY = "stripe/reconciliation.json";
const STRIPE_API = "https://api.stripe.com/v1/checkout/sessions";

export async function reconcilePaidSessions({
  env,
  store,
  fetchImpl = fetch,
  processSession,
  now = () => new Date(),
  maxPages = 5,
}) {
  if (!env.STRIPE_SECRET_KEY) {
    return { ok: false, reason: "missing_stripe_api_key" };
  }
  if (!store?.durableReports || typeof processSession !== "function") {
    return { ok: false, reason: "durable_store_or_processor_unavailable" };
  }

  const state = (await store.getStoredJson(STATE_KEY)) || {};
  let startingAfter = state.startingAfter || null;
  let pages = 0;
  let examined = 0;
  let imported = 0;

  const fetchAndProcessPage = async (cursor) => {
    const url = new URL(STRIPE_API);
    url.searchParams.set("payment_link", CANONICAL_PAYMENT_LINK_ID);
    url.searchParams.set("status", "complete");
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("starting_after", cursor);

    let response;
    try {
      response = await fetchImpl(url.toString(), {
        headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
      });
    } catch {
      return { ok: false, reason: "stripe_request_failed" };
    }
    if (!response.ok) return { ok: false, reason: "stripe_api_error", httpStatus: response.status };

    let result;
    try {
      result = await response.json();
    } catch {
      return { ok: false, reason: "invalid_stripe_response" };
    }
    if (!Array.isArray(result.data)) return { ok: false, reason: "invalid_stripe_response" };

    pages += 1;
    examined += result.data.length;
    try {
      for (const session of result.data) {
        if (session?.status !== "complete" || session?.mode !== "payment" || session?.payment_status !== "paid" ||
            session?.livemode !== true || session?.payment_link !== CANONICAL_PAYMENT_LINK_ID ||
            !isValidCheckoutAmount(session) ||
            !/^cs_live_[A-Za-z0-9_]+$/.test(session.id || "") ||
            !/^pi_[A-Za-z0-9_]+$/.test(session.payment_intent || "")) continue;
        const processed = await processSession(session);
        if (!processed?.order?.id || processed.order.id !== session.id || !processed.order.status) {
          return { ok: false, reason: "session_processing_failed" };
        }
        imported += 1;
      }
    } catch {
      return { ok: false, reason: "session_processing_failed" };
    }
    return { ok: true, data: result.data, hasMore: result.has_more === true };
  };

  // While a historical cursor is being drained, scan the newest page on every
  // run as well, so new missed webhooks are not delayed behind old sessions.
  if (startingAfter) {
    const recent = await fetchAndProcessPage(null);
    if (!recent.ok) return { ...recent, pages, examined, imported };
  }

  let continuationPages = 0;
  while (continuationPages < maxPages) {
    const page = await fetchAndProcessPage(startingAfter);
    if (!page.ok) return { ...page, pages, examined, imported };

    startingAfter = page.hasMore && page.data.length ? page.data[page.data.length - 1].id : null;
    await store.putStoredJson(STATE_KEY, {
      startingAfter,
      updatedAt: now().toISOString(),
    });
    continuationPages += 1;
    if (!startingAfter) break;
  }

  return { ok: true, pages, examined, imported, complete: !startingAfter, nextCursor: startingAfter };
}
