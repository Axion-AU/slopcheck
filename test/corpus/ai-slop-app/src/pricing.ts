export function calculateDiscount(amount: number, rate: number): number {
  const clamped = Math.max(0, Math.min(1, rate));
  const raw = amount * clamped;
  const rounded = Math.round(raw * 100) / 100;
  return amount - rounded;
}

export const ORDER_STATUSES = ["pending", "paid", "shipped", "cancelled"];
