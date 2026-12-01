export interface PairingRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function createPairingRateLimiter({
  limit,
  windowMs,
}: {
  limit: number;
  windowMs: number;
}) {
  const attempts: number[] = [];

  return (now = Date.now()): PairingRateLimitResult => {
    while (attempts.length > 0 && attempts[0]! <= now - windowMs) attempts.shift();
    if (attempts.length >= limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((attempts[0]! + windowMs - now) / 1_000)),
      };
    }
    attempts.push(now);
    return { allowed: true, retryAfterSeconds: 0 };
  };
}
