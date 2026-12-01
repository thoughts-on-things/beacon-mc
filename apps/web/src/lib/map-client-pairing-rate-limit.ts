import "server-only";

import { createPairingRateLimiter } from "./map-client-pairing-rate-limit-core";

export const checkPairingRateLimit = createPairingRateLimiter({
  limit: 120,
  windowMs: 60_000,
});
