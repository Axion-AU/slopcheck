export interface GatewayCharge {
  id: string;
  amountCents: number;
}

/** Payment gateway boundary isolating HTTP calls behind one adapter. */
export async function chargeCustomer(endpoint: string, apiKey: string, amountCents: number): Promise<GatewayCharge> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ amountCents }),
  });
  if (!res.ok) throw new Error(`Gateway error ${res.status}`);
  return (await res.json()) as GatewayCharge;
}
