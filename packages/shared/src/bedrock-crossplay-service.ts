// DB-backed Bedrock crossplay reads shared by web and admin-rpc. Kept apart
// from bedrock-crossplay.ts, which stays free of drizzle so it can ship in the
// browser bundle.

import {
  bedrockCrossplayBlocker,
  isBedrockCrossplayEnabled,
} from "./bedrock-crossplay.js";
import {
  getActiveLoadoutId,
  getLoadout,
  type LoadoutsDb,
} from "./loadouts-service.js";
import { getManagedEnv } from "./managed-env-service.js";

/** The env the next boot runs as far as the DB knows: the active loadout's,
 *  else the managed overrides on a bare server. */
function desiredServerEnv(db: LoadoutsDb): Record<string, string> {
  const activeId = getActiveLoadoutId(db);
  const active = activeId ? getLoadout(db, activeId) : null;
  return active ? active.env : getManagedEnv(db);
}

/**
 * True when this beacon admits Bedrock players: crossplay is on and the
 * server (loader and Minecraft version) can run it. The web app asks Atlas for
 * Bedrock identities only then, so a Bedrock-only player can't create an
 * account on a server they could never join.
 */
export function isBedrockSignInAccepted(db: LoadoutsDb): boolean {
  const env = desiredServerEnv(db);
  return isBedrockCrossplayEnabled(env) && bedrockCrossplayBlocker(env) === null;
}
