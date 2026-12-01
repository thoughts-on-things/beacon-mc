import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createPairingRateLimiter } from "./map-client-pairing-rate-limit-core";

describe("pairing rate limiter", () => {
  it("caps anonymous redemption attempts and resets after the window", () => {
    const consume = createPairingRateLimiter({ limit: 2, windowMs: 1_000 });

    assert.deepEqual(consume(0), { allowed: true, retryAfterSeconds: 0 });
    assert.deepEqual(consume(100), { allowed: true, retryAfterSeconds: 0 });
    assert.deepEqual(consume(200), { allowed: false, retryAfterSeconds: 1 });
    assert.deepEqual(consume(1_001), { allowed: true, retryAfterSeconds: 0 });
  });
});
