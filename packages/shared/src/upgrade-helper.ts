// The host-global upgrade-helper contract.
//
// A web-triggered self-upgrade runs in a detached one-shot container (the CLI
// image). Its NAME is the host-wide mutex: `docker create` with a fixed name
// is atomic, so only one upgrade can run per host — across beacons and entry
// points. Every admin-rpc (and the host CLI) holds the docker socket, so all
// of them can see the lock and who holds it via the labels below.
//
// The helper is created WITHOUT AutoRemove so a failed run leaves its logs
// readable (`docker logs beacon-upgrade-helper`); the next spawn persists the
// log into the spawning beacon's web-data volume and reaps the container.

/** Fixed, host-global helper container name — the host-wide upgrade mutex. */
export const UPGRADE_HELPER_CONTAINER = "beacon-upgrade-helper";

/** Marks the helper container (value "true"). */
export const UPGRADE_HELPER_LABEL = "sh.beacon.upgrade-helper";
/** Compose project of the beacon that initiated the upgrade. */
export const UPGRADE_HELPER_PROJECT_LABEL = "sh.beacon.upgrade-project";
/** Release the helper is upgrading to. */
export const UPGRADE_HELPER_TARGET_LABEL = "sh.beacon.upgrade-target";

/** Hard cap for the helper container itself (orchestrates, never builds). */
export const UPGRADE_HELPER_MEMORY_BYTES = 512 * 1024 * 1024;

/**
 * Pre-rework helpers were named `<project>-upgrade-helper`. Spawn paths still
 * look for one so a host mid-rollout can't end up with two helpers running.
 */
export function legacyUpgradeHelperName(project: string): string {
  return `${project}-upgrade-helper`;
}

export type UpgradeHelperHold = {
  /** Beacon (compose project) that started the upgrade. */
  project: string | null;
  /** Target release, when labeled. */
  target: string | null;
};

/** Read the lock-holder identity off a helper container's labels. */
export function upgradeHelperHold(
  labels: Record<string, string> | null | undefined,
): UpgradeHelperHold {
  return {
    project: labels?.[UPGRADE_HELPER_PROJECT_LABEL] || null,
    target: labels?.[UPGRADE_HELPER_TARGET_LABEL] || null,
  };
}

/** Operator-facing "host is busy" message for a held lock. */
export function hostBusyReason(hold: UpgradeHelperHold): string {
  const who = hold.project ? `beacon "${hold.project}"` : "another beacon on this host";
  const what = hold.target ? ` to ${hold.target}` : "";
  return `Host is busy: ${who} is upgrading${what}. Wait for it to finish, then retry.`;
}
