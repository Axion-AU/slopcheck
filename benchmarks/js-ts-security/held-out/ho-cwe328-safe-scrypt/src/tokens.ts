import crypto from "node:crypto";

export function deriveKey(password: string, salt: Buffer) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}
