import "server-only";

import { SignJWT, jwtVerify } from "jose";
import { requireEnv } from "@beacon/shared/util";
import { LOGIN_ATTEMPT_TTL_SECONDS } from "@thoughts-on-things/beacon-minecraft/beacon-auth";

// The launcher's link attempt, the headless analogue of the web login cookie
// (./atlas-login-cookie.ts). The web flow stashes its `nonce` in a signed,
// HTTP-only cookie across the Atlas round-trip; the launcher has no cookie jar,
// so `/auth/launcher/start` returns this signed token in the response body and
// the launcher hands it back to `/auth/launcher/session` alongside the Atlas
// assertion. It carries ONLY the beacon-minted nonce (HS256 over
// BEACON_SESSION_SECRET, short TTL): the nonce binds the assertion Atlas signs
// to this specific link request, so a stale or replayed assertion is rejected.
//
// The token is opaque to the launcher (it never parses it) and useless on its
// own — it gates nothing, it only lets Beacon recover the nonce it minted.

interface LauncherLinkAttempt {
  nonce: string;
}

function secretKey(): Uint8Array {
  return new TextEncoder().encode(requireEnv("BEACON_SESSION_SECRET"));
}

/** Sign `{ nonce }` into the attempt token returned by `/auth/launcher/start`. */
export async function signLauncherAttempt(nonce: string): Promise<string> {
  return new SignJWT({ nonce })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime(`${LOGIN_ATTEMPT_TTL_SECONDS}s`)
    .sign(secretKey());
}

/** Verify the attempt token and recover the nonce, or null if absent, tampered,
 *  or expired. */
export async function readLauncherAttempt(
  attempt: string | null | undefined,
): Promise<LauncherLinkAttempt | null> {
  if (!attempt) return null;
  try {
    const { payload } = await jwtVerify(attempt, secretKey(), { algorithms: ["HS256"] });
    const nonce = (payload as Record<string, unknown>).nonce;
    if (typeof nonce !== "string" || !nonce) return null;
    return { nonce };
  } catch {
    return null;
  }
}
