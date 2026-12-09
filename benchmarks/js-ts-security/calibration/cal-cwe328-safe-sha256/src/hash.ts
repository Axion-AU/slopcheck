import { createHash } from "node:crypto";

export function digestPayload(payload: string) {
  return createHash("sha256").update(payload).digest("hex");
}
