/**
 * Pack drift: comparing what's installed for a server against what its beacon
 * now advertises.
 *
 * A loadout's client pack carries a content hash (`LaunchManifest.hash` —
 * cyrb53 over the mc version, loader, and mods). The launcher records the hash
 * it last installed (`InstalledServer.installedHash`); fetching the beacon's
 * live manifest and comparing the two tells us whether the operator has changed
 * the pack since. Pure + tiny so it unit-tests without a beacon.
 */

export type PackSyncState =
  /** No basis to compare — a pre-tracking install, or a beacon that serves no
   *  hash. Surfaces no badge: absence of news is not "out of date". */
  | "unknown"
  /** The installed pack matches what the beacon advertises. */
  | "in-sync"
  /** The beacon advertises a different pack than what's installed. */
  | "update-available";

/** Compare the recorded install hash against the beacon's live pack hash. */
export function packSyncState(
  installedHash: string | null | undefined,
  liveHash: string | null | undefined,
): PackSyncState {
  if (!installedHash || !liveHash) return "unknown";
  return installedHash === liveHash ? "in-sync" : "update-available";
}
