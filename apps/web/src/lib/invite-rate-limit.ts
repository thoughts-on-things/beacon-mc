import "server-only";

import { isIP } from "node:net";
import { headers } from "next/headers";

import {
  consumeInviteAttempt,
  type InviteRateLimitResult,
} from "./invite-rate-limit-core";

export type { InviteRateLimitResult };

export async function checkInviteCodeRateLimit(): Promise<InviteRateLimitResult> {
  return consumeInviteAttempt(await trustedClientIp(), Date.now());
}

// The leftmost X-Forwarded-For is client-controlled unless a trusted edge proxy
// sets it. We only key the per-source limiter on it when the operator opts in
// via BEACON_TRUST_PROXY_HEADERS=1 (Beacon's ingress — Tailscale Funnel or
// Caddy — is the trusted hop). Otherwise we return null and lean on the global
// floor so a spoofed header can't mint an unlimited number of fresh buckets.
async function trustedClientIp(): Promise<string | null> {
  if (process.env.BEACON_TRUST_PROXY_HEADERS !== "1") return null;
  const h = await headers();
  return (
    normalizeIp(h.get("x-real-ip")) ??
    normalizeIp(h.get("x-forwarded-for")?.split(",")[0] ?? null)
  );
}

function normalizeIp(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  const unwrapped =
    raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  return isIP(unwrapped) ? unwrapped : null;
}
