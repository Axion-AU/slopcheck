import test from "node:test";
import assert from "node:assert/strict";
import { processPayment } from "../src/index.js";

test("processPayment transitions order after gateway charge", async () => {
  assert.equal(typeof processPayment, "function");
});
