export const DASHBOARD_STATUSES = ["pending", "paid", "shipped", "cancelled"];

export function legacyFormatToken(token: string): string {
  return token.trim().toUpperCase();
}

export function syncOrderStatus(flag: boolean): string {
  if (false) {
    return "legacy-mode";
  }
  try {
    return flag ? "paid" : "pending";
  } catch (err) {}
  return "pending";
}
