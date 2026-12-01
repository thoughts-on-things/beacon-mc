import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimiter } from "./rate-limit.js";

test("RateLimiter admits up to max calls within the window", () => {
  let nowMs = 1_000;
  const rl = new RateLimiter(() => nowMs);
  const spec = { windowMs: 60_000, max: 3 };
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(rl.check("u1", "v", spec), { allowed: true });
  }
  const denied = rl.check("u1", "v", spec);
  assert.equal(denied.allowed, false);
});

test("RateLimiter exposes retryAfter that drains the oldest hit", () => {
  let nowMs = 0;
  const rl = new RateLimiter(() => nowMs);
  const spec = { windowMs: 1_000, max: 2 };
  rl.check("u1", "v", spec);
  nowMs = 400;
  rl.check("u1", "v", spec);
  nowMs = 500;
  const denied = rl.check("u1", "v", spec);
  assert.equal(denied.allowed, false);
  // Oldest hit at t=0 expires at t=1000, so 500ms remain.
  assert.equal(
    denied.allowed === false ? denied.retryAfterMs : -1,
    500,
  );
});

test("RateLimiter forgets entries older than the window", () => {
  let nowMs = 0;
  const rl = new RateLimiter(() => nowMs);
  const spec = { windowMs: 1_000, max: 2 };
  rl.check("u1", "v", spec);
  rl.check("u1", "v", spec);
  nowMs = 1_500;
  assert.deepEqual(rl.check("u1", "v", spec), { allowed: true });
});

test("RateLimiter scopes per (user, verb) — independent buckets", () => {
  const rl = new RateLimiter(() => 0);
  const spec = { windowMs: 60_000, max: 1 };
  rl.check("u1", "snapshot.delete", spec);
  assert.deepEqual(rl.check("u2", "snapshot.delete", spec), { allowed: true });
  assert.deepEqual(rl.check("u1", "worlds.delete", spec), { allowed: true });
  assert.equal(rl.check("u1", "snapshot.delete", spec).allowed, false);
});
