import { randomUUID } from "node:crypto";
import { and, count, eq, gt, lt } from "drizzle-orm";
import { hashToken, randomToken } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import {
  mapClientPairingCodes,
  mapClientTokens,
  userProfile,
} from "@beacon/shared/db";

type AppDb = typeof import("../db/client.js").db;

const PAIR_TTL_MS = 2 * 60 * 1000;
const MAP_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_PENDING_CODES = 5;
export const MAX_MAP_CLIENTS_PER_USER = 10;

export class MapClientPairingPolicyError extends Error {}

export type MapPairingService = ReturnType<typeof createMapClientPairingService>;

function vantageDeepLinkBuilder(origin: string): (code: string) => string {
  const endpoint = new URL("/map-stream/", origin);
  const loopback = endpoint.hostname === "localhost" || endpoint.hostname === "127.0.0.1" || endpoint.hostname === "[::1]";
  if (endpoint.protocol !== "https:" && !(loopback && endpoint.protocol === "http:")) {
    throw new Error("Vantage pairing requires HTTPS (or loopback for development)." );
  }
  return (code) => {
    const link = new URL("vantage://connect");
    link.searchParams.set("host", endpoint.toString());
    link.searchParams.set("code", code);
    return link.toString();
  };
}

export function buildVantageDeepLink(origin: string, code: string): string {
  return vantageDeepLinkBuilder(origin)(code);
}

export function mintVantagePairingLink(
  origin: string,
  createCode: () => { code: string },
): string {
  const build = vantageDeepLinkBuilder(origin);
  return build(createCode().code);
}

/** Database-backed, single-use browser-to-desktop handoff. The injected DB
 * keeps transaction behavior testable without weakening the production API. */
export function createMapClientPairingService(database: AppDb) {
  return {
    create(userId: string, now = new Date()) {
      return database.transaction((tx) => {
        tx.delete(mapClientPairingCodes)
          .where(lt(mapClientPairingCodes.expiresAt, now))
          .run();
        const pending = tx
          .select({ value: count() })
          .from(mapClientPairingCodes)
          .where(eq(mapClientPairingCodes.userId, userId))
          .get()?.value ?? 0;
        if (pending >= MAX_PENDING_CODES) {
          throw new Error("Too many pending Vantage connections. Wait a moment and try again.");
        }
        const code = randomToken(24);
        tx.insert(mapClientPairingCodes)
          .values({
            codeHash: hashToken(code),
            userId,
            expiresAt: new Date(now.getTime() + PAIR_TTL_MS),
            createdAt: now,
          })
          .run();
        return { code, expiresAt: new Date(now.getTime() + PAIR_TTL_MS) };
      });
    },

    redeem(code: string, clientId: string, label: string, now = new Date()) {
      const rawCode = code.trim();
      const rawClientId = clientId.trim();
      if (!/^[A-Za-z0-9_-]{20,256}$/.test(rawCode)) return null;
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(rawClientId)) {
        throw new Error("Invalid Vantage device id.");
      }
      const cleanLabel = label.trim().slice(0, 120) || "Vantage Desktop";

      const result = database.transaction((tx) => {
        tx.delete(mapClientPairingCodes)
          .where(lt(mapClientPairingCodes.expiresAt, now))
          .run();
        const pair = tx
          .select({ userId: mapClientPairingCodes.userId })
          .from(mapClientPairingCodes)
          .where(
            and(
              eq(mapClientPairingCodes.codeHash, hashToken(rawCode)),
              gt(mapClientPairingCodes.expiresAt, now),
            ),
          )
          .get();
        if (!pair) return null;

        // Claim before checking policy; any non-throwing return commits the
        // deletion, so an ineligible member cannot replay the same code later.
        const claimed = tx
          .delete(mapClientPairingCodes)
          .where(eq(mapClientPairingCodes.codeHash, hashToken(rawCode)))
          .run();
        if (claimed.changes !== 1) return null;

        const profile = tx
          .select({ status: userProfile.status })
          .from(userProfile)
          .where(eq(userProfile.userId, pair.userId))
          .get();
        if (profile?.status !== "approved") return null;

        tx.delete(mapClientTokens).where(lt(mapClientTokens.expiresAt, now)).run();
        const existing = tx
          .select({ id: mapClientTokens.id })
          .from(mapClientTokens)
          .where(
            and(
              eq(mapClientTokens.userId, pair.userId),
              eq(mapClientTokens.clientId, rawClientId),
            ),
          )
          .get();
        if (!existing) {
          const active = tx
            .select({ value: count() })
            .from(mapClientTokens)
            .where(eq(mapClientTokens.userId, pair.userId))
            .get()?.value ?? 0;
          if (active >= MAX_MAP_CLIENTS_PER_USER) {
            return { error: "This account already has the maximum number of map devices." } as const;
          }
        }

        const token = randomToken(32);
        const expiresAt = new Date(now.getTime() + MAP_TOKEN_TTL_MS);
        if (existing) {
          tx.update(mapClientTokens)
            .set({
              tokenHash: hashToken(token),
              label: cleanLabel,
              lastSeenAt: now,
              expiresAt,
              createdAt: now,
            })
            .where(eq(mapClientTokens.id, existing.id))
            .run();
        } else {
          tx.insert(mapClientTokens)
            .values({
              id: randomUUID(),
              tokenHash: hashToken(token),
              userId: pair.userId,
              clientId: rawClientId,
              label: cleanLabel,
              lastSeenAt: now,
              expiresAt,
              createdAt: now,
            })
            .run();
        }
        return { token, expiresAt };
      });
      if (result && "error" in result) throw new MapClientPairingPolicyError(result.error);
      return result;
    },
  };
}
