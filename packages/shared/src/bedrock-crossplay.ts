// Pure helpers for Beacon's managed Bedrock crossplay (Geyser + Floodgate).
// No `node:*` / drizzle imports so this ships in the browser bundle too.
//
// Crossplay lets Bedrock Edition clients (phones, Windows, consoles) join the
// Java server: Geyser translates the Bedrock protocol, Floodgate admits
// Xbox-authenticated Bedrock players without a Java account. Both run as
// plugins inside the Paper-family server, so every Beacon pipeline that reads
// the Java server (RCON, logs, stats, the Vantage map) keeps working.
//
// The toggle is a Beacon-internal pseudo-key on the active loadout's env
// (stripped from the container env like BEACON_JAVA_VERSION). At recreate it
// becomes two download URLs appended to itzg's `PLUGINS` list. Floodgate's
// Paper build isn't published on Modrinth, so both jars come from GeyserMC's
// own download API, which keeps the pair from the same source and in step.
// With Floodgate on the same server Geyser selects Floodgate auth by itself,
// so no Geyser config file needs writing.

import { compareMinecraftReleaseVersions } from "./minecraft-version.js";
import { resolveActiveLoader, type LoaderId } from "./server-loader.js";

export const BEDROCK_CROSSPLAY_ENV_KEY = "BEACON_BEDROCK_CROSSPLAY";

// Geyser's default Bedrock listener (UDP). The server binds it inside the
// container; the host maps `MC_BEDROCK_HOST_PORT` (default 19132) onto it.
export const BEDROCK_PORT = 19132;

// Latest builds of the Spigot/Paper jars. itzg's REMOVE_OLD_MODS invariant
// clears downloaded plugins on every recreate, so each apply fetches the
// newest build — which is what tracking new Minecraft and Bedrock releases
// needs.
export const GEYSER_PLUGIN_URL =
  "https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest/downloads/spigot";
export const FLOODGATE_PLUGIN_URL =
  "https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest/downloads/spigot";
export const BEDROCK_CROSSPLAY_PLUGIN_URLS = [
  GEYSER_PLUGIN_URL,
  FLOODGATE_PLUGIN_URL,
] as const;

// Loaders the toggle supports. Geyser + Floodgate ship Spigot builds that run
// on Paper and Purpur. Fabric/NeoForge builds exist but only for the newest
// Minecraft release; Folia and vanilla are out.
const SUPPORTED_LOADERS: ReadonlySet<LoaderId> = new Set(["paper", "purpur"]);

// The oldest Java release the latest Geyser build accepts. Geyser tracks only
// current Java releases and needs ViaVersion to reach older servers, which
// Beacon doesn't manage, so crossplay is refused below this. Bump it with the
// Minecraft version Beacon defaults to.
export const GEYSER_MIN_JAVA_VERSION = "26.3";

/**
 * Why crossplay can't run on a server booting `env`, or null when it can:
 * Paper or Purpur, on a Minecraft version current Geyser supports. A
 * non-release VERSION (LATEST, blank) counts as current.
 */
export function bedrockCrossplayBlocker(
  env: Record<string, string>,
): string | null {
  if (!SUPPORTED_LOADERS.has(resolveActiveLoader(env).id)) {
    return "Bedrock crossplay needs a Paper or Purpur server.";
  }
  const version = env.VERSION?.trim() ?? "";
  const cmp = version
    ? compareMinecraftReleaseVersions(version, GEYSER_MIN_JAVA_VERSION)
    : null;
  return cmp !== null && cmp < 0
    ? `Bedrock crossplay needs Minecraft ${GEYSER_MIN_JAVA_VERSION} or newer: Geyser only supports current Java releases.`
    : null;
}

// Geyser's documented requirement: Bedrock clients can't sign Java chat, so
// with signed-chat enforcement on, Bedrock players can't chat. The crossplay
// recreate turns it off for as long as crossplay is on.
export const SECURE_PROFILE_ENV_KEY = "ENFORCE_SECURE_PROFILE";

export function isBedrockCrossplayEnabled(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
): boolean {
  return (env?.[BEDROCK_CROSSPLAY_ENV_KEY] ?? "").trim().toUpperCase() === "TRUE";
}

// Bedrock identity (Floodgate) lives in @thoughts-on-things/beacon-minecraft so Atlas can use it
// without @beacon/shared; re-exported here for the beacon's crossplay code.
export {
  MC_EDITIONS,
  type McEdition,
  FLOODGATE_USERNAME_PREFIX,
  isValidXuid,
  floodgateUuidFromXuid,
  isFloodgateUuid,
  floodgatePlayerName,
} from "@thoughts-on-things/beacon-minecraft/floodgate";
