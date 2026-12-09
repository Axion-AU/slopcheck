export const INVOICE_STATES = ["draft", "sent", "paid", "void"] as const;

export function computeTaxCents(amountCents: number, rate: number): number {
  const rounded = Math.round(amountCents * rate);
  return rounded < 0 ? 0 : rounded;
}
