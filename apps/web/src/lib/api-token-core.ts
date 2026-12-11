import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { hashToken, randomToken } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import * as schema from "@beacon/shared/db";

const { apiTokens, user, userProfile } = schema;

export type ApiTokenScope = schema.ApiTokenScope;
export const API_TOKEN_SCOPES = schema.API_TOKEN_SCOPES;

// Admin API tokens: how automation acts on this beacon (`beacon config` in CI,
// the OpenTofu provider). Same storage rules as the map-client token: an
// opaque bearer, only its SHA-256 at rest, shown once. A token acts as the
// admin who minted it, so it is only as strong as that admin's standing: the
// resolver requires an approved admin on every request, and admin-rpc checks
// again before each verb and audits it under that admin.

// Tokens carry a recognisable prefix so secret scanners and people can tell
// what one is at a glance.
const TOKEN_PREFIX = "bcn_";

// lastUsedAt only needs to be coarse; skip the write inside this window.
const TOUCH_THROTTLE_MS = 5 * 60 * 1000;

export const MAX_API_TOKENS = 25;

export type ApiTokenRow = {
  id: string;
  label: string;
  scope: ApiTokenScope;
  ownerName: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
};

export type ApiTokenDb = BetterSQLite3Database<typeof schema>;

export function createApiTokenService(db: ApiTokenDb) {
  /** Every admin's tokens, newest first. Never includes a token. */
  function list(): ApiTokenRow[] {
    return db
      .select({
        id: apiTokens.id,
        label: apiTokens.label,
        scope: apiTokens.scope,
        ownerName: user.name,
        createdAt: apiTokens.createdAt,
        lastUsedAt: apiTokens.lastUsedAt,
        expiresAt: apiTokens.expiresAt,
      })
      .from(apiTokens)
      .leftJoin(user, eq(user.id, apiTokens.userId))
      .orderBy(desc(apiTokens.createdAt))
      .all();
  }

  /** Mint a token acting as `userId`, returned in the clear exactly once. */
  function mint(
    userId: string,
    input: { label: string; expiresInDays: number | null; scope?: ApiTokenScope },
  ): { id: string; token: string } {
    const label = input.label.trim().slice(0, 120);
    if (!label) throw new Error("Give the token a name so you can tell it apart later.");
    if (list().length >= MAX_API_TOKENS) {
      throw new Error(`This beacon already has ${MAX_API_TOKENS} API tokens. Revoke one first.`);
    }
    const now = new Date();
    const id = randomUUID();
    const token = `${TOKEN_PREFIX}${randomToken(32)}`;
    db.insert(apiTokens)
      .values({
        id,
        tokenHash: hashToken(token),
        userId,
        label,
        scope: input.scope ?? "admin",
        expiresAt:
          input.expiresInDays && input.expiresInDays > 0
            ? new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000)
            : null,
        createdAt: now,
      })
      .run();
    return { id, token };
  }

  function revoke(id: string): boolean {
    return db.delete(apiTokens).where(eq(apiTokens.id, id)).run().changes > 0;
  }

  /**
   * Resolve a bearer to the admin it acts as, or null when the token is
   * unknown, expired, or its owner is no longer an approved admin.
   */
  function resolve(
    token: string | null | undefined,
    now = new Date(),
  ): { userId: string; tokenId: string; scope: ApiTokenScope } | null {
    const raw = token?.trim();
    if (!raw?.startsWith(TOKEN_PREFIX)) return null;
    const row = db
      .select({
        id: apiTokens.id,
        userId: apiTokens.userId,
        scope: apiTokens.scope,
        lastUsedAt: apiTokens.lastUsedAt,
        role: userProfile.role,
        status: userProfile.status,
      })
      .from(apiTokens)
      .leftJoin(userProfile, eq(userProfile.userId, apiTokens.userId))
      .where(
        and(
          eq(apiTokens.tokenHash, hashToken(raw)),
          or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
        ),
      )
      .limit(1)
      .all()[0];
    if (!row || row.role !== "admin" || row.status !== "approved") return null;

    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= TOUCH_THROTTLE_MS) {
      db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id)).run();
    }
    return { userId: row.userId, tokenId: row.id, scope: row.scope };
  }

  return { list, mint, revoke, resolve };
}
