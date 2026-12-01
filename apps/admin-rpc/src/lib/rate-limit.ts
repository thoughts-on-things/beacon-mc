// In-process sliding-window rate limiter keyed by (userId, verbName).
// Lives at the admin-rpc router so destructive verbs stay throttled even
// if the web layer is compromised. Single-process scope is fine: admin-rpc
// is one container per beacon.

export type RateLimitSpec = { windowMs: number; max: number };

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; retryAfterMs: number };

export class RateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  check(
    userId: string,
    verbName: string,
    spec: RateLimitSpec,
  ): RateLimitDecision {
    const key = `${verbName}::${userId}`;
    const nowMs = this.now();
    const cutoff = nowMs - spec.windowMs;
    const bucket = this.buckets.get(key);
    const recent = bucket ? bucket.filter((t) => t > cutoff) : [];
    if (recent.length >= spec.max) {
      const oldest = recent[0]!;
      return { allowed: false, retryAfterMs: oldest + spec.windowMs - nowMs };
    }
    recent.push(nowMs);
    this.buckets.set(key, recent);
    return { allowed: true };
  }
}
