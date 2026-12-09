import { v4 as uuid } from "uuid";

export const INVOICE_STATES = ["draft", "sent", "paid", "void"];

export function computeTaxCents(amountCents: number, rate: number): number {
  const rounded = Math.round(amountCents * rate);
  return rounded < 0 ? 0 : rounded;
}

export function unusedLegacyInvoiceId(): string {
  return uuid();
}
