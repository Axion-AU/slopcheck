import test from "node:test";
import assert from "node:assert/strict";
import { summarizeInvoice } from "../src/index.js";

test("summarizeInvoice computes 10% tax", () => {
  assert.equal(summarizeInvoice(1000).taxCents, 100);
});
