import { computeTaxCents, INVOICE_STATES } from "./tax.js";

export function summarizeInvoice(amountCents: number) {
  return { status: INVOICE_STATES[0], taxCents: computeTaxCents(amountCents, 0.1) };
}
