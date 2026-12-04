/**
 * Bridge the installed-servers library to the live Atlas directory.
 *
 * An installed server stores only install-time identity (its `beaconOrigin`); all
 * live facts (players online, map placement) come from a directory match at
 * render time. The match is by web origin — the server's `beaconOrigin` against a
 * directory pin's `publicUrl` — and is simply absent (no pin, no player count)
 * when the server isn't publicly listed or the directory is offline. Pure so the
 * globe/Library merge logic is unit-tested.
 */
import type { PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";

import { sameOrigin, type InstalledServer } from "./library";

/** The live directory pin for an installed server, matched by web origin, or
 *  null when the server isn't listed / the directory is offline. */
export function findInstalledMatch(
  entry: InstalledServer,
  beacons: PublicGlobeBeacon[],
): PublicGlobeBeacon | null {
  return beacons.find((b) => sameOrigin(b.publicUrl, entry.beaconOrigin)) ?? null;
}

/** Whether any installed server corresponds to this directory pin (drives the
 *  "Installed" affordance in Browse). */
export function isInstalledBeacon(
  beacon: PublicGlobeBeacon,
  library: InstalledServer[],
): boolean {
  return findInstalledEntry(beacon, library) != null;
}

/** The installed-server record for a directory pin, matched by web origin, or
 *  null when the player hasn't installed it. Lets Browse offer a direct Play
 *  (re-launch from the stored target) for a server already in the library —
 *  independent of whether its live `/api/play` resolves. */
export function findInstalledEntry(
  beacon: PublicGlobeBeacon,
  library: InstalledServer[],
): InstalledServer | null {
  return library.find((e) => sameOrigin(e.beaconOrigin, beacon.publicUrl)) ?? null;
}
