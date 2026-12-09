import crypto from "node:crypto";

export function fingerprintToken(rawToken: string) {
  return crypto.createHash("sha1").update(rawToken).digest("hex");
}
