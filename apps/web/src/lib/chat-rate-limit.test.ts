import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import {
  _resetChatRateLimitForTests,
  checkChatRate,
} from "./chat-rate-limit";

describe("chat rate limiter", () => {
  beforeEach(() => {
    _resetChatRateLimitForTests();
  });

  it("permits a normal cadence and blocks tight bursts", () => {
    const t0 = 1_000_000;
    // First three within the short window are allowed.
    assert.equal(checkChatRate("u1", t0).ok, true);
    assert.equal(checkChatRate("u1", t0 + 100).ok, true);
    assert.equal(checkChatRate("u1", t0 + 200).ok, true);
    // Fourth in the same short window trips the floor.
    const fourth = checkChatRate("u1", t0 + 300);
    assert.equal(fourth.ok, false);
    if (!fourth.ok) {
      // Should be the time until the oldest short-window entry ages out.
      assert.ok(fourth.retryAfterMs > 0);
      assert.ok(fourth.retryAfterMs <= 4_000);
    }
  });

  it("opens back up after the short window passes", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) checkChatRate("u2", t0 + i * 50);
    assert.equal(checkChatRate("u2", t0 + 200).ok, false);
    // Past the 4s short-window cutoff the floor lifts.
    assert.equal(checkChatRate("u2", t0 + 5_000).ok, true);
  });

  it("isolates users so one spammer can't lock out everyone", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) checkChatRate("noisy", t0 + i * 10);
    assert.equal(checkChatRate("noisy", t0 + 30).ok, false);
    // Different user starts fresh.
    assert.equal(checkChatRate("quiet", t0 + 30).ok, true);
  });

  it("blocks sustained spam past the long-window ceiling", () => {
    let now = 1_000_000;
    // 2s spacing fits inside the short window (3 in 4s) but every send still
    // accrues against the 15/min long window: so attempt 16 must be blocked.
    let ok = 0;
    let blocked = 0;
    for (let i = 0; i < 17; i++) {
      const verdict = checkChatRate("u3", now);
      if (verdict.ok) ok++;
      else blocked++;
      now += 2_000;
    }
    assert.equal(ok, 15);
    assert.ok(blocked >= 1);
  });
});
