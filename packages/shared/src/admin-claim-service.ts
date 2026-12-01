// First-deploy admin claim token. Mirrors the invite-code pattern: the
// raw token is shown once per unclaimed admin-rpc startup, only the SHA-256
// hash lives in the DB, and the row is deleted on successful claim. A restart
// before claim rotates the raw token so a lost startup log cannot strand the
// installation. After an admin exists, any token in the `settings` row is
// ignored and `/claim` rejects.
//
// We picked the same pattern as invite_links — hash-at-rest with raw
// surfaced exactly once — so the security model is consistent: the
// printed URL IS the credential, just like an invite code.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings, userProfile } from "./db/index.js";
import * as schema from "./db/index.js";

export type AdminClaimDb = BetterSQLite3Database<typeof schema>;

export const ADMIN_CLAIM_SETTINGS_KEY = "auth.adminClaim";

type StoredAdminClaim = {
  tokenHash: string;
  createdAt: number;
};

export function hashAdminClaimToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * Constant-time comparison of two hex-encoded claim-token hashes. Defense in
 * depth: the inputs are SHA-256 hashes (so a timing oracle can't be inverted
 * into a token), but we still avoid a short-circuiting `!==` on a credential
 * check so equality never leaks through response timing. Differing lengths
 * compare false without throwing.
 */
export function timingSafeHashEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function generateAdminClaimToken(): string {
  // 32 bytes of entropy as hex. Claim URLs stay long because operators copy
  // them once from local logs, unlike player-facing invite codes.
  return randomBytes(32).toString("hex");
}

export function adminExists(db: AdminClaimDb): boolean {
  const rows = db
    .select({ userId: userProfile.userId })
    .from(userProfile)
    .where(eq(userProfile.role, "admin"))
    .limit(1)
    .all();
  return rows.length > 0;
}

export function getStoredAdminClaim(db: AdminClaimDb): StoredAdminClaim | null {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, ADMIN_CLAIM_SETTINGS_KEY))
    .limit(1)
    .all()[0];
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.valueJson) as Partial<StoredAdminClaim>;
    if (typeof parsed.tokenHash !== "string") return null;
    return {
      tokenHash: parsed.tokenHash,
      createdAt:
        typeof parsed.createdAt === "number"
          ? parsed.createdAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

export function setStoredAdminClaim(
  db: AdminClaimDb,
  value: StoredAdminClaim,
): void {
  const json = JSON.stringify(value);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, ADMIN_CLAIM_SETTINGS_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, ADMIN_CLAIM_SETTINGS_KEY))
      .run();
  } else {
    db.insert(settings)
      .values({ key: ADMIN_CLAIM_SETTINGS_KEY, valueJson: json })
      .run();
  }
}

export function clearStoredAdminClaim(db: AdminClaimDb): void {
  db.delete(settings)
    .where(eq(settings.key, ADMIN_CLAIM_SETTINGS_KEY))
    .run();
}

// Generates a fresh claim token, hashes it, persists the hash, and
// returns the RAW token for one-time display (typically: print to stdout
// during each unclaimed admin-rpc startup so the operator can grab it from
// `docker compose logs admin-rpc`). Should only be called from a process
// holding the DB write socket - admin-rpc - never web.
export function provisionAdminClaim(db: AdminClaimDb): string {
  const token = generateAdminClaimToken();
  setStoredAdminClaim(db, {
    tokenHash: hashAdminClaimToken(token),
    createdAt: Date.now(),
  });
  return token;
}

export type AdminClaimGate =
  | { ok: true }
  | { ok: false; reason: "missing-token" | "no-claim" | "invalid-token" };

// Validates a raw claim token against the stored hash. Caller is
// responsible for ensuring the consumer is actually able to claim
// (no admin yet); this is the cryptographic check only.
export function checkAdminClaimToken(
  db: AdminClaimDb,
  token: string,
): AdminClaimGate {
  if (!token) return { ok: false, reason: "missing-token" };
  const stored = getStoredAdminClaim(db);
  if (!stored) return { ok: false, reason: "no-claim" };
  if (!timingSafeHashEqual(hashAdminClaimToken(token), stored.tokenHash)) {
    return { ok: false, reason: "invalid-token" };
  }
  return { ok: true };
}
