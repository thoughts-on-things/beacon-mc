import "server-only";

import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, lt } from "drizzle-orm";
import { hashToken, randomToken } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { mapClientTokens, userProfile, type Status } from "@beacon/shared/db";
import { db } from "../db/client";

// The credential a third-party Vantage client presents to stream this
// beacon's map — Vantage Desktop's "Servers" screen, which speaks the map
// protocol directly instead of going through Beacon's web viewer.
//
// It is the narrowest thing that can work: an opaque bearer, stored only as
// its SHA-256, scoped to one user, revocable one connection at a time, and
// good for reading the map and nothing else. `user_profile.status` is
// rechecked on every request, so demoting or revoking a member cuts their
// desktop map off immediately, without waiting for the row to expire.
//
// Separate from `launcher_session` on purpose — see the schema comment. The
// two are the same shape but not the same grant, and collapsing them would
// mean one "sign out" silently doing the other's job.

// Long, because a player sets a desktop connection up once and then forgets
// it; the window slides on use, so this only ever expires connections nobody
// is using. A revoked member loses access on their next request regardless.
const TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const TTL_SECONDS = Math.floor(TTL_MS / 1000);

// Same reasoning as the launcher's: tile reads are frequent and the sliding
// window only needs to advance coarsely, so skip the write until the
// connection has gone unseen for this long.
const SLIDE_THROTTLE_MS = 60 * 60 * 1000; // 1 hour

// A player has a handful of devices, not a hundred. The cap keeps a stuck
// client (or a bored one) from growing the table without bound, and makes
// "which of these is my laptop" a list a person can actually read.
export const MAX_TOKENS_PER_USER = 10;

export type MapClientTokenRow = {
  id: string;
  label: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
};

export function purgeExpiredMapClientTokens(now = new Date()): void {
  db.delete(mapClientTokens).where(lt(mapClientTokens.expiresAt, now)).run();
}

/** The player's live connections, newest first. Never includes the token —
 *  it exists only in the response that minted it. */
export function listMapClientTokens(
  userId: string,
  now = new Date(),
): MapClientTokenRow[] {
  purgeExpiredMapClientTokens(now);
  return db
    .select({
      id: mapClientTokens.id,
      label: mapClientTokens.label,
      createdAt: mapClientTokens.createdAt,
      lastSeenAt: mapClientTokens.lastSeenAt,
      expiresAt: mapClientTokens.expiresAt,
    })
    .from(mapClientTokens)
    .where(eq(mapClientTokens.userId, userId))
    .orderBy(desc(mapClientTokens.createdAt))
    .all();
}

/** Mint a connection token for `userId`, returned in the clear exactly once.
 *  Throws when the player is already at the cap, so the caller can say so
 *  rather than silently rotating something they still use. */
export function mintMapClientToken(
  userId: string,
  label?: string | null,
): { id: string; token: string; expiresInSeconds: number } {
  const now = new Date();
  purgeExpiredMapClientTokens(now);

  if (listMapClientTokens(userId, now).length >= MAX_TOKENS_PER_USER) {
    throw new Error(
      `You already have ${MAX_TOKENS_PER_USER} map connections. Remove one before adding another.`,
    );
  }

  const id = randomUUID();
  const token = randomToken(32);
  db.insert(mapClientTokens)
    .values({
      id,
      tokenHash: hashToken(token),
      userId,
      label: label?.trim() ? label.trim().slice(0, 120) : null,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + TTL_MS),
      createdAt: now,
    })
    .run();
  return { id, token, expiresInSeconds: TTL_SECONDS };
}

/**
 * Resolve a map-client bearer to its user and current membership status, or
 * null when the token is unknown or expired. The sliding window advances
 * (throttled) on a hit, so a connection in use stays alive.
 */
export function resolveMapClientToken(
  token: string | null | undefined,
  now = new Date(),
): { userId: string; status: Status } | null {
  const raw = token?.trim();
  if (!raw) return null;

  const rows = db
    .select({
      id: mapClientTokens.id,
      userId: mapClientTokens.userId,
      lastSeenAt: mapClientTokens.lastSeenAt,
      status: userProfile.status,
    })
    .from(mapClientTokens)
    .leftJoin(userProfile, eq(userProfile.userId, mapClientTokens.userId))
    .where(
      and(
        eq(mapClientTokens.tokenHash, hashToken(raw)),
        gt(mapClientTokens.expiresAt, now),
      ),
    )
    .limit(1)
    .all();

  const row = rows[0];
  if (!row) return null;

  if (now.getTime() - row.lastSeenAt.getTime() >= SLIDE_THROTTLE_MS) {
    db.update(mapClientTokens)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + TTL_MS) })
      .where(eq(mapClientTokens.id, row.id))
      .run();
  }

  return { userId: row.userId, status: (row.status ?? "pending") as Status };
}

/** Revoke one connection. Scoped to its owner, so the id in a form post can
 *  only ever delete something the poster holds. */
export function revokeMapClientToken(id: string, userId: string): boolean {
  const result = db
    .delete(mapClientTokens)
    .where(and(eq(mapClientTokens.id, id), eq(mapClientTokens.userId, userId)))
    .run();
  return result.changes > 0;
}
