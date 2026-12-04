import "server-only";

import { randomUUID } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { hashToken, randomToken } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { launcherSessions, userProfile, type Status } from "@beacon/shared/db";
import { db } from "../db/client";

// The desktop launcher's first-party Beacon session — the bearer-token sibling
// of the web `app_session` cookie (see ./sessions.ts). The launcher proves its
// Minecraft identity through Atlas (the broker signs an identity assertion that
// Beacon verifies against the same JWKS as the web login; see
// ./auth/launcher/*), then holds an opaque high-entropy token. Only the token's
// SHA-256 lives in `launcher_session`, so a session is revocable (delete the
// row) and expires server-side regardless of what the launcher cached. Unlike
// the old per-loadout handoff token, this is scoped to the USER, so one link
// authorizes every loadout on this beacon, exactly like the web cookie.
//
// Revocation stays enforced through `user_profile.status` on every manifest
// read (`resolveRequester`), so demoting/revoking a member kills launcher
// access immediately even before the session row expires.

const LAUNCHER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const LAUNCHER_SESSION_TTL_SECONDS = Math.floor(LAUNCHER_SESSION_TTL_MS / 1000);

// Don't rewrite the row on every single request: manifest reads can be frequent,
// and the sliding window only needs to advance coarsely. Skip the write unless
// the session hasn't been seen for at least this long.
const SLIDE_THROTTLE_MS = 60 * 60 * 1000; // 1 hour

export function purgeExpiredLauncherSessions(now = new Date()): void {
  db.delete(launcherSessions).where(lt(launcherSessions.expiresAt, now)).run();
}

/** Insert a launcher-session row for `userId` and return the opaque bearer token
 *  (shown to the launcher exactly once). The launcher stores it in the OS
 *  keychain and presents it as `Authorization: Bearer` on manifest/download. */
export function mintLauncherSession(
  userId: string,
  label?: string | null,
): { token: string; expiresInSeconds: number } {
  const now = new Date();
  purgeExpiredLauncherSessions(now);

  const token = randomToken(32);
  db.insert(launcherSessions)
    .values({
      id: randomUUID(),
      tokenHash: hashToken(token),
      userId,
      label: label?.trim() ? label.trim().slice(0, 120) : null,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + LAUNCHER_SESSION_TTL_MS),
      createdAt: now,
    })
    .run();
  return { token, expiresInSeconds: LAUNCHER_SESSION_TTL_SECONDS };
}

/**
 * Resolve a launcher bearer token to its user id and current membership status
 * in one keyed read, or null when the token is missing/expired. On a hit the
 * sliding window advances (throttled), so an actively-used launcher stays linked
 * while an idle one eventually lapses. The status comes straight from
 * `user_profile`, so revocation is honored on every call.
 */
export function resolveLauncherSession(
  token: string | null | undefined,
  now = new Date(),
): { userId: string; status: Status } | null {
  const raw = token?.trim();
  if (!raw) return null;

  const rows = db
    .select({
      id: launcherSessions.id,
      userId: launcherSessions.userId,
      lastSeenAt: launcherSessions.lastSeenAt,
      status: userProfile.status,
    })
    .from(launcherSessions)
    .leftJoin(userProfile, eq(userProfile.userId, launcherSessions.userId))
    .where(
      and(
        eq(launcherSessions.tokenHash, hashToken(raw)),
        gt(launcherSessions.expiresAt, now),
      ),
    )
    .limit(1)
    .all();

  const row = rows[0];
  if (!row) return null;

  if (now.getTime() - row.lastSeenAt.getTime() >= SLIDE_THROTTLE_MS) {
    db.update(launcherSessions)
      .set({
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + LAUNCHER_SESSION_TTL_MS),
      })
      .where(eq(launcherSessions.id, row.id))
      .run();
  }

  return { userId: row.userId, status: (row.status ?? "pending") as Status };
}

/** Revoke a single launcher session (the launcher's "sign out" / re-link). */
export function revokeLauncherSession(token: string | null | undefined): void {
  const raw = token?.trim();
  if (!raw) return;
  db.delete(launcherSessions).where(eq(launcherSessions.tokenHash, hashToken(raw))).run();
}
