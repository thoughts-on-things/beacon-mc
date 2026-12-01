// Docker labels Beacon stamps on containers it manages.
//
// The Minecraft container is created by docker compose on first deploy, but
// from the first loadout apply onward its env/image are reconciled by
// admin-rpc's `lifecycle.recreate` — OUT OF BAND of compose. Compose still
// considers the container "drifted" from its spec (.env TYPE/VERSION), so a
// later `docker compose up -d` (deploy, upgrade, restart) would recreate it
// from .env and silently revert the applied loadout.
//
// This label marks the handoff: once admin-rpc has recreated the container,
// the CLI's compose runs treat it as Beacon-managed and never recreate it
// from the compose spec (`--no-recreate`). Written by `buildRecreatePayload`
// (admin-rpc), read by the CLI's deploy/restart paths.

/** Present (value "true") on containers whose env/image Beacon reconciles. */
export const BEACON_MANAGED_CONTAINER_LABEL = "sh.beacon.managed";

/** True when an inspected container's labels mark it Beacon-managed. */
export function isBeaconManagedContainer(
  labels: Record<string, string> | null | undefined,
): boolean {
  return labels?.[BEACON_MANAGED_CONTAINER_LABEL] === "true";
}
