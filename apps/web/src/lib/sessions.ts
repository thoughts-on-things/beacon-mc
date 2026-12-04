import "server-only";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import { hashToken, randomToken } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { appSession } from "@beacon/shared/db";
import { db } from "../db/client";
import { shouldUseSecureCookies } from "./cookie-security";

// First-party sessions. Replaces Better Auth: the browser holds an opaque
// high-entropy token in an HTTP-only cookie; only its SHA-256 lives in
// `app_session`. Every request re-hashes the cookie value and checks the row's
// expiry, so a session is revocable (delete the row) and expires server-side
// regardless of the cookie. The token is unguessable, so it doubles as its own
// signature — no separate signing needed.
//
// Cookie writing is split out: route handlers must set the cookie on a
// `NextResponse` instance (a bare `Response.redirect()` does NOT reliably flush
// `Set-Cookie`), while Server Actions can use `cookies().set()` directly. So
// `mintSession` does the DB write and returns the token; `sessionCookieOptions`
// gives the attributes; `establishSession` is the Server-Action convenience that
// does both.

export const SESSION_COOKIE = "beacon_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_MAX_AGE = Math.floor(SESSION_TTL_MS / 1000);

/** Cookie attributes for the session cookie (or, with maxAge 0, to clear it). */
export function sessionCookieOptions(maxAge: number = SESSION_MAX_AGE) {
  return {
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

/** Insert a session row for `userId` and return the opaque cookie token. Does
 *  NOT set the cookie — the caller decides how (route handler vs server action). */
export function mintSession(userId: string): { token: string; maxAge: number } {
  const token = randomToken(32);
  const now = new Date();
  db.insert(appSession)
    .values({
      id: randomUUID(),
      tokenHash: hashToken(token),
      userId,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      createdAt: now,
    })
    .run();
  return { token, maxAge: SESSION_MAX_AGE };
}

/** Server-Action convenience: mint a session and set the cookie via
 *  `cookies()` (reliable inside actions). Route handlers should instead call
 *  `mintSession` and set the cookie on their `NextResponse`. */
export async function establishSession(userId: string): Promise<void> {
  const { token, maxAge } = mintSession(userId);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, sessionCookieOptions(maxAge));
}

/**
 * Resolve the current session from the cookie. Returns the userId, or null when
 * there is no valid, unexpired session. Pure read — safe in server components.
 */
export async function resolveSessionUserId(): Promise<string | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = db
    .select({ userId: appSession.userId })
    .from(appSession)
    .where(
      and(eq(appSession.tokenHash, hashToken(token)), gt(appSession.expiresAt, new Date())),
    )
    .limit(1)
    .all();
  return rows[0]?.userId ?? null;
}

/**
 * End the current session: delete its row and clear the cookie. Call from a
 * Server Action (cookie clearing via `cookies()` is reliable there).
 */
export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    db.delete(appSession).where(eq(appSession.tokenHash, hashToken(token))).run();
  }
  jar.delete(SESSION_COOKIE);
}
