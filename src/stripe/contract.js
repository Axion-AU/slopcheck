export const CANONICAL_PAYMENT_LINK_ID = "plink_1UjBewFT12KWgNTDGCfmmIBQ";
export const CANONICAL_PAYMENT_LINK_URL = "https://buy.stripe.com/7sYcN54Oo1QG0dm9Rxasg01";

export function isValidCheckoutAmount(session) {
  if (!session || session.currency !== "aud" || !Number.isInteger(session.amount_total)) return false;
  const subtotal = Number.isInteger(session.amount_subtotal) ? session.amount_subtotal : session.amount_total;
  const discount = Number.isInteger(session.total_details?.amount_discount)
    ? session.total_details.amount_discount
    : Math.max(0, subtotal - session.amount_total);
  return subtotal === 7900 && session.amount_total >= 0 && session.amount_total <= 7900 && session.amount_total === subtotal - discount;
}
