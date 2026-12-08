import { transitionOrder, type OrderState } from "./engine/stateMachine.js";
import { chargeCustomer } from "./adapters/stripeGateway.js";

export async function processPayment(order: OrderState, endpoint: string, apiKey: string): Promise<OrderState> {
  await chargeCustomer(endpoint, apiKey, order.amountCents);
  return transitionOrder(order, "pay");
}
