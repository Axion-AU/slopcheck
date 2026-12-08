import { calculateDiscount } from "./pricing.js";
import { syncOrderStatus } from "./dashboard.js";
import { calculateDiscount as checkoutDiscount } from "./checkout.js";
import { calculateDiscount as wrappedDiscount } from "./wrappers/pricingWrapper.js";

export function runBilling(total: number): string {
  const a = calculateDiscount(total, 0.1);
  const b = checkoutDiscount(total, 0.1);
  const c = wrappedDiscount(total, 0.1);
  return `${syncOrderStatus(a === b && b === c)}:${c}`;
}
