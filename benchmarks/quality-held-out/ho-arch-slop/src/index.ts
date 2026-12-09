import { computeTaxCents } from "./billing.js";
import { computeTaxCents as ledgerTax, recordEntry } from "./ledger.js";

export async function run() {
  await recordEntry(async () => {});
  return computeTaxCents(1000, 0.1) + ledgerTax(2000, 0.1);
}
