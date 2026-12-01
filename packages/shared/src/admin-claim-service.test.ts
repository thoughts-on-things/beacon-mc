import test from "node:test";
import assert from "node:assert/strict";
import { hashAdminClaimToken, timingSafeHashEqual } from "./admin-claim-service.js";

test("timingSafeHashEqual matches identical hashes", () => {
  const h = hashAdminClaimToken("a-secret-token");
  assert.equal(timingSafeHashEqual(h, h), true);
});

test("timingSafeHashEqual rejects a different hash", () => {
  assert.equal(
    timingSafeHashEqual(
      hashAdminClaimToken("token-one"),
      hashAdminClaimToken("token-two"),
    ),
    false,
  );
});

test("timingSafeHashEqual returns false for differing lengths without throwing", () => {
  assert.equal(timingSafeHashEqual("abc", "abcd"), false);
  assert.equal(timingSafeHashEqual("", hashAdminClaimToken("x")), false);
});
