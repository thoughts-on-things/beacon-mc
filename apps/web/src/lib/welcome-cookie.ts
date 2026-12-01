import "server-only";

import { shouldUseSecureCookies } from "./cookie-security";

// A one-time marker that a Minecraft login just succeeded through a ticket flow
// (join/claim), so the /welcome arrival screen may play its one-shot "ticket
// redeemed" climax exactly once. It carries no identity — /welcome reads the
// freshly-minted session for that — it only authorizes the celebration so the
// screen can't be replayed by bookmarking, refreshing, or sharing the URL.
//
// Set on the callback's redirect `NextResponse` (the reliable place to write a
// cookie on a redirect) and cleared by /welcome via a server action on mount.
// The short TTL is a backstop in case the page never mounts to clear it.

export const WELCOME_COOKIE = "beacon_welcome";

/** Lifespan of the marker if the arrival screen never clears it (seconds). */
const WELCOME_TTL_SECONDS = 120;

/** Cookie attributes for the welcome marker (maxAge 0 clears it). */
export function welcomeCookieOptions(maxAge: number = WELCOME_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}
