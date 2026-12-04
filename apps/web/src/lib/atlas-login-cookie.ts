import "server-only";

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { requireEnv } from "@beacon/shared/util";
import { LOGIN_ATTEMPT_TTL_SECONDS } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { shouldUseSecureCookies } from "./cookie-security";
import { ATLAS_AUTH_FLOWS, type AtlasAuthFlow } from "./atlas-auth-flow";

// The in-flight login attempt, carried across the Atlas round-trip in a signed,
// HTTP-only cookie (HS256 over BEACON_SESSION_SECRET). It holds the PKCE
// verifier (which must never reach the browser's JS or Atlas), the `state` and
// `nonce` Beacon minted, and the flow context (sign-in / join / claim + any
// invite id or legacy claim/invite token). On callback we verify the signature,
// match `state`, and use the verifier to redeem the code.
//
// Reading happens via `cookies()` (reliable in route handlers). WRITING is done
// by setting the cookie on the route's `NextResponse` — a bare
// `Response.redirect()` does not reliably flush `Set-Cookie` — so this module
// exposes the signed value + cookie attributes rather than setting the cookie.

export const LOGIN_COOKIE = "beacon_atlas_login";

export interface AtlasLoginAttempt {
  state: string;
  nonce: string;
  codeVerifier: string;
  flow: AtlasAuthFlow;
  inviteId?: string;
  token?: string;
}

function secretKey(): Uint8Array {
  return new TextEncoder().encode(requireEnv("BEACON_SESSION_SECRET"));
}

/** Cookie attributes for the login cookie (maxAge 0 clears it). */
export function loginCookieOptions(maxAge: number = LOGIN_ATTEMPT_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

/** Sign the attempt into a JWT for the login cookie value. */
export async function signLoginAttempt(attempt: AtlasLoginAttempt): Promise<string> {
  return new SignJWT({ ...attempt })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime(`${LOGIN_ATTEMPT_TTL_SECONDS}s`)
    .sign(secretKey());
}

/** Read + verify the login cookie. Returns null if absent, tampered, or expired. */
export async function readLoginAttempt(): Promise<AtlasLoginAttempt | null> {
  const jar = await cookies();
  const jwt = jar.get(LOGIN_COOKIE)?.value;
  if (!jwt) return null;
  try {
    const { payload } = await jwtVerify(jwt, secretKey(), { algorithms: ["HS256"] });
    const { state, nonce, codeVerifier, flow, inviteId, token } = payload as Record<
      string,
      unknown
    >;
    const parsedFlow =
      typeof flow === "string" && ATLAS_AUTH_FLOWS.includes(flow as AtlasAuthFlow)
        ? (flow as AtlasAuthFlow)
        : null;
    if (
      typeof state !== "string" ||
      typeof nonce !== "string" ||
      typeof codeVerifier !== "string" ||
      !parsedFlow
    ) {
      return null;
    }
    return {
      state,
      nonce,
      codeVerifier,
      flow: parsedFlow,
      inviteId: typeof inviteId === "string" ? inviteId : undefined,
      token: typeof token === "string" ? token : undefined,
    };
  } catch {
    return null;
  }
}
