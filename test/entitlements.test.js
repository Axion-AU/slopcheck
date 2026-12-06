import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSubmissionEntitlement, getEntitlement, PRODUCTS } from "../src/products/entitlements.js";

test("shared portfolio defines all 7 products and enforces Free vs Paid repo boundaries", () => {
  assert.deepEqual(
    Object.keys(PRODUCTS),
    [
      "slopcheck-free",
      "slopcheck-lite",
      "slopcheck",
      "slopcheck-care",
      "slopcheck-care-pro",
      "slopcheck-remediate",
      "slopcheck-deep",
    ]
  );

  const freeBlocked = checkSubmissionEntitlement("slopcheck-free", {
    repositoryCount: 2,
    multiRepoZipDetected: true,
    selectedRepoId: null,
  });
  assert.equal(freeBlocked.ok, false);
  assert.equal(freeBlocked.code, "multi_repo_requires_selection");

  const freePickedOne = checkSubmissionEntitlement("slopcheck-free", {
    repositoryCount: 1,
    multiRepoZipDetected: true,
    selectedRepoId: "web",
  });
  assert.equal(freePickedOne.ok, true);

  const paidSystem = checkSubmissionEntitlement("slopcheck", { repositoryCount: 4 });
  assert.equal(paidSystem.ok, true);
  assert.equal(getEntitlement("standard-79").id, "slopcheck");
});
