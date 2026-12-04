import type { PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";
import type { ActivePlayTarget } from "@thoughts-on-things/beacon-protocol/play";
import {
  computeClientPackHash,
  formatServerAddress,
  parseServerAddress,
  type LaunchManifest,
} from "@beacon/shared/client-pack";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";

import type { LoadoutTarget } from "./loadout";

const VANILLA_PLAY_ID = "vanilla";
const localManifests = new Map<string, LaunchManifest>();

export function directoryVanillaLoadoutId(beacon: PublicGlobeBeacon): string {
  const source = beacon.publicUrl || beacon.id;
  const slug = source
    .toLowerCase()
    .replace(/^[a-z+.-]+:\/\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `${VANILLA_PLAY_ID}-${slug}` : VANILLA_PLAY_ID;
}

export function directoryVanillaManifest(
  beacon: PublicGlobeBeacon,
  target?: ActivePlayTarget | null,
): LaunchManifest | null {
  const mcVersion = (target?.mcVersion || beacon.mcVersion || "").trim();
  if (!mcVersion || parseMinecraftReleaseVersion(mcVersion) === null) return null;

  const parsedAddress = parseServerAddress(beacon.mcAddress);
  return {
    name: beacon.name,
    summary: beacon.vibe || null,
    mcVersion,
    loader: "vanilla",
    loaderVersion: "",
    mods: [],
    hash: computeClientPackHash({
      type: "vanilla",
      mcVersion,
      loaderVersion: "",
      mods: [],
    }),
    ...(parsedAddress ? { serverAddress: formatServerAddress(parsedAddress) } : {}),
  };
}

export function directoryVanillaPlayTarget(
  beacon: PublicGlobeBeacon,
  target?: ActivePlayTarget | null,
): ActivePlayTarget | null {
  const manifest = directoryVanillaManifest(beacon, target);
  if (!manifest) return null;
  return {
    loadoutId: directoryVanillaLoadoutId(beacon),
    name: manifest.name,
    summary: manifest.summary,
    loader: manifest.loader,
    mcVersion: manifest.mcVersion,
    launchable: true,
    shared: true,
  };
}

export function registerLocalManifest(
  target: LoadoutTarget,
  manifest: LaunchManifest,
): void {
  localManifests.set(localManifestKey(target), manifest);
}

export function getLocalManifest(target: LoadoutTarget): LaunchManifest | null {
  return localManifests.get(localManifestKey(target)) ?? null;
}

function localManifestKey(target: LoadoutTarget): string {
  return new URL(
    `/i/${encodeURIComponent(target.loadoutId)}/manifest.json`,
    target.beaconOrigin,
  ).toString();
}
