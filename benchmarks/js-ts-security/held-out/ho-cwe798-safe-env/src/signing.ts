const key = process.env.SESSION_SIGNING_KEY;
if (!key) {
  throw new Error("Missing SESSION_SIGNING_KEY");
}
export const SESSION_SIGNING_KEY = key;
