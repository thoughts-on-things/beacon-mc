import "server-only";

import type { Status } from "@beacon/shared/db";
import { getSessionLite } from "./session";
import { resolveLauncherSession } from "./launcher-session";

// Who is making this request, resolved from EITHER a first-party web cookie
// session OR a desktop-launcher bearer session — so a member-only resource
// (`/i/<id>/manifest.json`, `/i/<id>/download`) treats a linked launcher
// exactly like a signed-in web member. Both resolve to the same `user_profile`
// status, so the approval/revocation gate is identical on both surfaces.
//
// The launcher has no beacon cookie; it presents `Authorization: Bearer
// <launcher-session>`. A browser carries the `beacon_session` cookie. We check
// the bearer first (it's an explicit, single-keyed lookup) and fall back to the
// cookie session for ordinary web requests.

export type RequesterSource = "cookie" | "launcher";

export interface Requester {
  userId: string;
  status: Status;
  source: RequesterSource;
}

/** Parse a `Bearer <token>` Authorization header, or null when absent/malformed. */
export function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token ? token : null;
}

/**
 * Resolve the request's authenticated identity + current membership status, or
 * null when neither a launcher session nor a web session is present/valid. The
 * caller applies its own status gate (e.g. require `approved`).
 */
export async function resolveRequester(req: Request): Promise<Requester | null> {
  const bearer = bearerToken(req);
  if (bearer) {
    const launcher = resolveLauncherSession(bearer);
    if (launcher) {
      return { userId: launcher.userId, status: launcher.status, source: "launcher" };
    }
    // A presented-but-invalid bearer is an explicit, failed launcher auth — do
    // not silently fall back to a cookie (there won't be one on a launcher
    // request anyway), so the launcher gets a clean 401 and re-links.
    return null;
  }

  const session = await getSessionLite();
  if (session) {
    return { userId: session.userId, status: session.status, source: "cookie" };
  }
  return null;
}
