export const LEDGER_STATES = ["draft", "sent", "paid", "void"];

export function computeTaxCents(amountCents: number, rate: number): number {
  const rounded = Math.round(amountCents * rate);
  return rounded < 0 ? 0 : rounded;
}

export async function recordEntry(save: () => Promise<void>) {
  try {
    await save();
  } catch (e) {}
}
