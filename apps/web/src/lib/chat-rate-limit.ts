// Sliding-window per-user rate limiter for the global chat composer. Runs
// in-process: fine because the web app is a single Next instance behind
// Tailscale, and chat write volume is tiny. If this ever moves behind
// multiple replicas we'd swap the backing store for SQLite.
//
// Two layered limits keep the surface usable but humane: a short floor stops
// double-taps on the send button, a longer ceiling stops sustained spam.

const SHORT_WINDOW_MS = 4_000;
const SHORT_LIMIT = 3;
const LONG_WINDOW_MS = 60_000;
const LONG_LIMIT = 15;

// Map<userId, sortedAscTimestamps>. Trimmed on every check so unbounded users
// can't grow the array forever.
const buckets = new Map<string, number[]>();

export type RateLimitVerdict =
  | { ok: true }
  | { ok: false; retryAfterMs: number };

export function checkChatRate(userId: string, now: number = Date.now()): RateLimitVerdict {
  const recent = buckets.get(userId) ?? [];
  const cutoff = now - LONG_WINDOW_MS;
  const trimmed: number[] = [];
  for (const t of recent) if (t > cutoff) trimmed.push(t);

  const longCount = trimmed.length;
  if (longCount >= LONG_LIMIT) {
    const oldest = trimmed[0]!;
    buckets.set(userId, trimmed);
    return { ok: false, retryAfterMs: Math.max(0, oldest + LONG_WINDOW_MS - now) };
  }
  const shortCount = trimmed.filter((t) => t > now - SHORT_WINDOW_MS).length;
  if (shortCount >= SHORT_LIMIT) {
    // Find the oldest entry inside the short window; retry once it falls out.
    const oldestInShort = trimmed.find((t) => t > now - SHORT_WINDOW_MS)!;
    buckets.set(userId, trimmed);
    return { ok: false, retryAfterMs: Math.max(0, oldestInShort + SHORT_WINDOW_MS - now) };
  }

  trimmed.push(now);
  buckets.set(userId, trimmed);
  return { ok: true };
}

// Test-only: never invoked by production code.
export function _resetChatRateLimitForTests(): void {
  buckets.clear();
}
