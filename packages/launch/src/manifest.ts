// Mapping the beacon's loadout manifest into a resolved install.
//
// The manifest a beacon serves at `GET /i/<loadoutId>/manifest.json` is a
// `LaunchManifest` (mc version, loader + version, mods with urls/hashes/sizes
// — or loader "vanilla" with no mods at all). `resolveInstance` validates it
// (trust: every mod must come from an allowed host, with full file metadata)
// and combines its mods with the vanilla + loader artifacts a
// `VersionResolver` produced.

import {
  type LaunchManifest,
  parseServerAddress,
  validateLaunchManifest,
} from "@beacon/shared/client-pack";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";

import type { PlayTarget } from "@thoughts-on-things/beacon-protocol/play";

import type { ResolvedArtifact, ResolvedInstance, VersionResolution } from "./types.js";

/** The JSON a beacon serves for a loadout. Identical to `LaunchManifest`. */
export type LoadoutManifest = LaunchManifest;

/** The URL a play target's loadout manifest is fetched from. The target
 *  (`@thoughts-on-things/beacon-protocol/play`) carries the beacon's own origin. Member-only access
 *  is authorized by the launcher's Beacon session on the request (an
 *  `Authorization: Bearer` header the host's `Fetcher` attaches), not by a query
 *  credential — so the URL itself carries nothing sensitive. */
export function manifestUrl(target: PlayTarget): string {
  return new URL(
    `/i/${encodeURIComponent(target.loadoutId)}/manifest.json`,
    target.beaconOrigin,
  ).toString();
}

/** The newest runtime any released Minecraft requires (26.1+). */
const MODERN_JAVA_MAJOR = 25;

/**
 * Heuristic Java major for a Minecraft release. The `VersionResolver` returns
 * the authoritative value from the version JSON's `javaVersion`; this is the
 * fallback when that field is absent. Year-based releases (26.1+) -> 25,
 * 1.20.5 to 1.21.x -> 21, 1.18 to 1.20.4 -> 17, 1.17 -> 16, older -> 8.
 */
export function javaMajorForMinecraft(version: string): number {
  const parts = parseMinecraftReleaseVersion(version);
  if (!parts) return MODERN_JAVA_MAJOR; // unknown / snapshot: assume a modern runtime
  const [major = 0, minor = 0, patch = 0] = parts;
  // Year-based versions (26.1, 26.3, ...) must not fall through to the 1.x
  // minor checks: `26.1`'s "minor" is 1, which would read as Java 8.
  if (major >= 26) return MODERN_JAVA_MAJOR;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 18) return 17;
  if (minor === 17) return 16;
  return 8;
}

/** Map a pack's mods to instance artifacts (`mods/<fileName>`). */
export function modArtifactsFromPack(pack: LaunchManifest): ResolvedArtifact[] {
  return pack.mods.map((mod) => ({
    kind: "mod" as const,
    path: `mods/${mod.fileName}`,
    url: mod.downloadUrl,
    sizeBytes: mod.fileSizeBytes,
    sha1: mod.sha1,
    sha512: mod.sha512,
  }));
}

/**
 * Build the fully-resolved install from a manifest and a `VersionResolution`.
 * Throws if the manifest fails validation (missing file metadata, a duplicate
 * mod, or a download host outside the launcher-trusted allowlist). A manifest
 * the engine won't install is an error, not a silent partial fetch.
 */
export function resolveInstance(input: {
  manifest: LoadoutManifest;
  loadoutId: string;
  version: VersionResolution;
}): ResolvedInstance {
  const { manifest, loadoutId, version } = input;

  const validation = validateLaunchManifest({
    mcVersion: manifest.mcVersion,
    loader: manifest.loader,
    loaderVersion: manifest.loaderVersion,
    mods: manifest.mods,
  });
  if (!validation.ok) {
    throw new Error(`Untrusted or invalid loadout manifest: ${validation.errors.join("; ")}`);
  }

  const artifacts = [...version.artifacts, ...modArtifactsFromPack(manifest)];

  // The join address is advisory: absent or malformed, the launch still
  // proceeds and the player lands on the title screen as before.
  const server = parseServerAddress(manifest.serverAddress);

  return {
    loadout: { id: loadoutId, name: manifest.name, summary: manifest.summary },
    minecraft: { version: manifest.mcVersion },
    versionName: manifest.mcVersion,
    loader: { kind: manifest.loader, version: manifest.loaderVersion },
    java: { major: version.javaMajor || javaMajorForMinecraft(manifest.mcVersion) },
    artifacts,
    mainClass: version.mainClass,
    classpath: version.classpath,
    assetIndexId: version.assetIndexId,
    jvmArgs: version.jvmArgs,
    gameArgs: version.gameArgs,
    loaderInstaller: version.loaderInstaller,
    ...(server ? { server } : {}),
  };
}
