import { test } from "node:test";
import assert from "node:assert/strict";
import { POST } from "../src/pages/api/email/webhook.ts";
import { canModerate } from "../src/lib/rbac.ts";

test("rbac and webhook enforce moderation role", () => {
  assert.equal(canModerate({ id: "a", role: "moderator" }), true);
  assert.deepEqual(POST({ id: "b", role: "member" }), { allowed: false });
});
