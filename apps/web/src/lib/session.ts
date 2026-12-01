import "server-only";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import {
  mcPlayerPresence,
  user,
  userProfile,
  type McSyncStatus,
  type Role,
  type Status,
} from "@beacon/shared/db";
import type { McEdition } from "@beacon/shared/bedrock-crossplay";
import { resolveSessionUserId } from "./sessions";

// The viewer's session, resolved from the first-party `app_session` cookie. The
// shape mirrors what the app reads (`me.session.user.{id,name}`) so call sites
// did not change when Better Auth was removed.
export type Session = {
  user: { id: string; name: string };
};

export type CurrentUser = {
  session: Session;
  profile: {
    role: Role;
    status: Status;
    mcUsername: string | null;
    /**
     * Reconciler-owned allowlist sync state. See MC_SYNC_STATUSES: "synced"
     * means confirmed on the server, "invalid" means no such Minecraft account
     * (needs a fresh Minecraft sign-in), "pending" means syncing/retrying.
     */
    mcSyncStatus: McSyncStatus;
    /** Java or Bedrock (crossplay); drives the join instructions shown. */
    mcEdition: McEdition;
    /**
     * Resolved from `mc_player_presence`: present once the player has been
     * observed on the server. Used for avatar lookups so the header head
     * matches the one in presence/leaderboards. May be null for users who
     * set a name but haven't joined yet.
     */
    mcUuid: string | null;
  };
};

// Cached per-request so route + layout + server-component reads share one
// DB hit and one cookie parse.
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const userId = await resolveSessionUserId();
  if (!userId) return null;

  const rows = db
    .select({
      name: user.name,
      role: userProfile.role,
      status: userProfile.status,
      mcUsername: userProfile.mcUsername,
      mcUuid: userProfile.mcUuid,
      mcSyncStatus: userProfile.mcSyncStatus,
      mcEdition: userProfile.mcEdition,
    })
    .from(user)
    .leftJoin(userProfile, eq(userProfile.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1)
    .all();
  const row = rows[0];
  // Session points at a user that no longer exists: treat as signed out.
  if (!row) return null;

  const profileRow = {
    role: (row.role ?? "player") as Role,
    status: (row.status ?? "pending") as Status,
    mcUsername: row.mcUsername ?? null,
    mcUuid: row.mcUuid ?? null,
    mcSyncStatus: (row.mcSyncStatus ?? "pending") as McSyncStatus,
    mcEdition: (row.mcEdition ?? "java") as McEdition,
  };

  // Resolve the canonical mcUuid for avatar lookups. Single keyed read on
  // `mc_player_presence` (PK = mcUsernameLower): cheap.
  let mcUuid: string | null = profileRow.mcUuid;
  if (profileRow.mcUsername) {
    const presenceRow = db
      .select({ mcUuid: mcPlayerPresence.mcUuid })
      .from(mcPlayerPresence)
      .where(eq(mcPlayerPresence.mcUsernameLower, profileRow.mcUsername.toLowerCase()))
      .limit(1)
      .all();
    mcUuid = presenceRow[0]?.mcUuid ?? mcUuid;
  }

  return {
    session: { user: { id: userId, name: row.name } },
    profile: { ...profileRow, mcUuid },
  };
});

/**
 * Minimal session check: validates the session and resolves the viewer's
 * status only: no profile role/name read, no `mcPlayerPresence` lookup for
 * the avatar UUID. The Vantage tile proxy fires this once per tile, asset,
 * and per-second live poll, so it must stay as cheap as possible. Full
 * page renders still use `getCurrentUser`.
 */
export const getSessionLite = cache(
  async (): Promise<{ userId: string; status: Status } | null> => {
    const userId = await resolveSessionUserId();
    if (!userId) return null;
    const rows = db
      .select({ status: userProfile.status })
      .from(userProfile)
      .where(eq(userProfile.userId, userId))
      .limit(1)
      .all();
    return { userId, status: rows[0]?.status ?? "pending" };
  },
);
