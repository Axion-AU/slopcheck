// Synthetic preview only.
import assert from "node:assert/strict";
import { canModerate } from "../src/lib/rbac.ts";

const mockToken = "mock-signing-secret-123456";
assert.equal(typeof mockToken, "string");
assert.equal(canModerate({ id: "1", role: "moderator" }), true);
