import { eq } from "drizzle-orm";
import { user, userProfile, type Role, type Status } from "@beacon/shared/db";
import type { DB } from "../db/client.js";

export type ResolvedCaller = {
  userId: string;
  role: Role;
  status: Status;
};

// Re-reads the caller from the DB so we never trust the role claim from the
// inbound request body.
export function resolveCaller(
  db: DB,
  callerUserId: string,
): ResolvedCaller | null {
  const rows = db
    .select({
      userId: user.id,
      role: userProfile.role,
      status: userProfile.status,
    })
    .from(user)
    .leftJoin(userProfile, eq(userProfile.userId, user.id))
    .where(eq(user.id, callerUserId))
    .limit(1)
    .all();

  const row = rows[0];
  if (!row) return null;

  // user_profile may not yet exist (race during signup); treat as pending player.
  return {
    userId: row.userId,
    role: (row.role ?? "player") as Role,
    status: (row.status ?? "pending") as Status,
  };
}
