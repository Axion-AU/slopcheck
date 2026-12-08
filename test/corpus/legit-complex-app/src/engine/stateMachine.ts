import { z } from "zod";

const OrderSchema = z.object({
  id: z.string(),
  status: z.enum(["draft", "submitted", "paid", "fulfilled", "refunded", "cancelled"]),
  amountCents: z.number().int().nonnegative(),
});

export type OrderState = z.infer<typeof OrderSchema>;

/** Validated order state transitions covering business lifecycle rules. */
export function transitionOrder(order: OrderState, action: "submit" | "pay" | "fulfill" | "refund" | "cancel"): OrderState {
  const parsed = OrderSchema.parse(order);
  switch (parsed.status) {
    case "draft":
      if (action === "submit") return { ...parsed, status: "submitted" };
      if (action === "cancel") return { ...parsed, status: "cancelled" };
      throw new Error(`Invalid transition ${action} from draft`);
    case "submitted":
      if (action === "pay") return { ...parsed, status: "paid" };
      if (action === "cancel") return { ...parsed, status: "cancelled" };
      throw new Error(`Invalid transition ${action} from submitted`);
    case "paid":
      if (action === "fulfill") return { ...parsed, status: "fulfilled" };
      if (action === "refund") return { ...parsed, status: "refunded" };
      throw new Error(`Invalid transition ${action} from paid`);
    case "fulfilled":
      if (action === "refund") return { ...parsed, status: "refunded" };
      throw new Error(`Invalid transition ${action} from fulfilled`);
    default:
      throw new Error(`Terminal state ${parsed.status}`);
  }
}
