// Captures the config facet of a snapshot: the loader, MC version,
// managed-env values, and mod list of the *running* server.
//
// The effective env is `live container env ∪ managed overrides`: so a
// value the admin never touched (it came from `.env`) is still captured
// and re-applied on restore. That makes a snapshot self-contained: it
// does not depend on `.env` to reproduce the server.

import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { resolveEffectiveLoader } from "@beacon/shared/server-loader";
import { selectionFromEnv } from "@beacon/shared/server-mods-service";
import { SNAPSHOT_ENV_KEYS } from "@beacon/shared/snapshot-manifest";
import type { SnapshotServerConfig } from "@beacon/shared/snapshot-manifest";
import type { DB } from "../db/client.js";
import { getLiveContainerEnv } from "./live-container-env.js";

export async function captureServerConfig(
  db: DB,
): Promise<SnapshotServerConfig> {
  const managed = getManagedEnv(db);
  const live = await getLiveContainerEnv();
  const effective: Record<string, string> = { ...live, ...managed };
  const loader = resolveEffectiveLoader(managed, live);

  // Only the managed-env allowlist keys: never RCON creds or other
  // unmanaged container env. Empty values are dropped.
  const managedEnv: Record<string, string> = {};
  for (const key of SNAPSHOT_ENV_KEYS) {
    const value = effective[key];
    if (value !== undefined && value !== "") managedEnv[key] = value;
  }

  // Every provider's bucket, parsed for display; the authoritative copies
  // are the bucket values inside `managedEnv`.
  const mods = selectionFromEnv(effective).entries;

  return {
    loaderId: loader.id,
    loaderLabel: loader.label,
    mcVersion: effective.VERSION ?? null,
    managedEnv,
    mods,
  };
}
