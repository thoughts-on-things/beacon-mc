import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import {
  MAX_ATTEMPTS_GLOBAL,
  MAX_ATTEMPTS_PER_SOURCE,
  _resetInviteRateLimitForTests,
  consumeInviteAttempt,
} from "./invite-rate-limit-core";

describe("invite rate limiter core", () => {
  beforeEach(() => {
    _resetInviteRateLimitForTests();
  });

  it("enforces the global floor even with no trusted client IP", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < MAX_ATTEMPTS_GLOBAL; i++) {
      assert.equal(consumeInviteAttempt(null, t0 + i).ok, true);
    }
    const blocked = consumeInviteAttempt(null, t0 + MAX_ATTEMPTS_GLOBAL);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.ok(blocked.retryAfterSeconds > 0);
  });

  it("does not let a rotating spoofed IP mint unlimited buckets", () => {
    // The old limiter keyed solely on the (spoofable) client IP, so a fresh IP
    // per request meant unlimited attempts. With a distinct IP every call, the
    // global floor must still trip at MAX_ATTEMPTS_GLOBAL.
    const t0 = 2_000_000;
    let allowed = 0;
    for (let i = 0; i < MAX_ATTEMPTS_GLOBAL + 50; i++) {
      const ip = `203.0.113.${i % 256}-${i}`; // unique key every iteration
      if (consumeInviteAttempt(ip, t0 + i).ok) allowed++;
    }
    assert.equal(allowed, MAX_ATTEMPTS_GLOBAL);
  });

  it("applies the per-source ceiling when a trusted IP is present", () => {
    const t0 = 3_000_000;
    const ip = "198.51.100.7";
    for (let i = 0; i < MAX_ATTEMPTS_PER_SOURCE; i++) {
      assert.equal(consumeInviteAttempt(ip, t0 + i).ok, true);
    }
    // Same source is now blocked by its own ceiling, well under the global floor.
    assert.equal(consumeInviteAttempt(ip, t0 + MAX_ATTEMPTS_PER_SOURCE).ok, false);
  });

  it("resets a source bucket once its window elapses", () => {
    const t0 = 4_000_000;
    const ip = "198.51.100.9";
    for (let i = 0; i < MAX_ATTEMPTS_PER_SOURCE; i++) {
      consumeInviteAttempt(ip, t0 + i);
    }
    assert.equal(consumeInviteAttempt(ip, t0 + MAX_ATTEMPTS_PER_SOURCE).ok, false);
    // 10 minutes + 1ms later the window has rolled over.
    const later = t0 + 10 * 60 * 1000 + 1;
    assert.equal(consumeInviteAttempt(ip, later).ok, true);
  });

  it("does not let one source-limited client exhaust the global budget", () => {
    const t0 = 5_500_000;
    const noisy = "192.0.2.50";
    // Hammer from a single trusted IP well past its own ceiling AND past what
    // the global floor would be if every attempt counted against it.
    for (let i = 0; i < MAX_ATTEMPTS_GLOBAL + 100; i++) {
      consumeInviteAttempt(noisy, t0 + i);
    }
    // A different client is still served: the noisy source only ever spent its
    // own 20-attempt budget against the shared floor, not the whole 300.
    const other = consumeInviteAttempt("192.0.2.99", t0 + MAX_ATTEMPTS_GLOBAL + 200);
    assert.equal(other.ok, true);
  });

  it("keeps the global bucket alive across heavy unique-key pruning", () => {
    // Overflow the per-source key space, then confirm the global floor still
    // counts correctly (the global bucket must never be evicted by pruning).
    const t0 = 5_000_000;
    let allowed = 0;
    for (let i = 0; i < 5000; i++) {
      if (consumeInviteAttempt(`10.0.${i % 256}.${i}`, t0 + i).ok) allowed++;
    }
    assert.equal(allowed, MAX_ATTEMPTS_GLOBAL);
  });
});
