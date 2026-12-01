// Client-side DTO mirrors for the loadouts page. Kept narrow so the
// route handler doesn't over-import server-only types.

import type { VerbOutput } from "@beacon/shared/rpc";

export type LoadoutsListResult = VerbOutput<"loadouts.list">;
export type LoadoutSummary = LoadoutsListResult["loadouts"][number];

// Re-export the drift types from the pure shared module so the UI
// renders the same shapes the server computes. `computeLoadoutDrift` is
// the terraform plan (loadout vs last-applied cache);
// `computeOutOfBandEnvDrift` reports the cache vs the live container
// (something outside Beacon changed the server).
export type {
  ApplyPlanEntry,
  LoadoutDrift,
  OutOfBandEnvDrift,
} from "@beacon/shared/loadouts";
export {
  computeApplyPlan,
  computeLoadoutDrift,
  computeOutOfBandEnvDrift,
} from "@beacon/shared/loadouts";

export function modSummary(loadout: LoadoutSummary): {
  count: number;
  unpinned: number;
} {
  if (!loadout.modsEnv) return { count: 0, unpinned: 0 };
  let count = 0;
  let unpinned = 0;
  for (const raw of loadout.modsEnv.split(",")) {
    const token = raw.trim();
    if (!token) continue;
    count += 1;
    if (!token.includes(":")) unpinned += 1;
  }
  return { count, unpinned };
}
