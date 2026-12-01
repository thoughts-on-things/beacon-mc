// Pure, dependency-free core of the invite-code validation throttle. Kept free
// of `server-only` / `next/headers` so it can be unit-tested under `node:test`
// (the impure header/env reading lives in `invite-rate-limit.ts`).
//
// Two layers: a constant-keyed global floor that an attacker cannot bypass by
// rotating a spoofed X-Forwarded-For, plus an optional per-source ceiling that
// only engages when the operator has opted into trusting proxy headers.

const WINDOW_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS_PER_SOURCE = 20;
// Sized well above legitimate join peaks (event-scale invites bring tens of
// people through /join in a window) but far below what brute-forcing a 7-char
// code over a 32-char alphabet would need. Load-bearing when proxy headers are
// not trusted and there is therefore no reliable per-source key.
export const MAX_ATTEMPTS_GLOBAL = 300;
const MAX_KEYS = 2000;

// Reserved key for the always-on global bucket. Per-source keys are prefixed
// with "ip:" so a client IP can never collide with it.
const GLOBAL_KEY = "global";

type Bucket = {
  count: number;
  resetAt: number;
};

const buckets = new Map<string, Bucket>();

export type InviteRateLimitResult =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

/**
 * Record one invite-code validation attempt. `clientIp` is a pre-validated IP
 * string when (and only when) proxy headers are trusted; otherwise null, in
 * which case only the global floor applies.
 */
export function consumeInviteAttempt(
  clientIp: string | null,
  now: number = Date.now(),
): InviteRateLimitResult {
  // Per-source ceiling first (when a trusted IP is available): a source that is
  // already over its own limit is rejected WITHOUT spending the shared global
  // budget. Otherwise one noisy client, once source-limited, would keep draining
  // the instance-wide floor and eventually lock everyone else out.
  if (clientIp) {
    const sourceVerdict = hit(`ip:${clientIp}`, MAX_ATTEMPTS_PER_SOURCE, now);
    if (!sourceVerdict.ok) return sourceVerdict;
  }

  // Global floor. With no trusted IP (clientIp null), an attacker rotating a
  // spoofed X-Forwarded-For lands here on every request and still drains this
  // single bucket, so the code space stays unenumerable regardless of headers.
  const globalVerdict = hit(GLOBAL_KEY, MAX_ATTEMPTS_GLOBAL, now);
  if (!globalVerdict.ok) return globalVerdict;

  return { ok: true };
}

function hit(key: string, max: number, now: number): InviteRateLimitResult {
  const bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    pruneBuckets(now);
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return { ok: true };
  }

  if (bucket.count >= max) {
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }

  bucket.count += 1;
  return { ok: true };
}

function pruneBuckets(now: number): void {
  // Always drop fully-expired buckets first.
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  if (buckets.size < MAX_KEYS) return;

  // Still over capacity with live buckets: evict the soonest-to-reset ones
  // (closest to expiry) until back under the cap. Never evict the global
  // backstop — losing it would hand an attacker a fresh enumeration budget.
  const evictable = [...buckets.entries()]
    .filter(([key]) => key !== GLOBAL_KEY)
    .sort((a, b) => a[1].resetAt - b[1].resetAt);
  for (const [key] of evictable) {
    if (buckets.size < MAX_KEYS) break;
    buckets.delete(key);
  }
}

// Test-only: clears in-process limiter state between cases.
export function _resetInviteRateLimitForTests(): void {
  buckets.clear();
}
