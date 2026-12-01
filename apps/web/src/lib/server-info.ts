import "server-only";

import {
  formatServerAddress,
  MINECRAFT_DEFAULT_PORT,
  parseServerAddress,
} from "@beacon/shared/client-pack";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import { getActiveLoadoutId } from "@beacon/shared/loadouts-service";
import { BEDROCK_PORT } from "@beacon/shared/bedrock-crossplay";

import { db } from "@/db/client";
import { getServedLoadout } from "@/lib/client-pack";

export type ServerInfo = {
  host: string;
  port: number;
  /** `host` or `host:port`: port omitted when 25565 (the default). */
  address: string;
  /** Raw explicit MC_VERSION value, e.g. "1.21.4". */
  version: string;
  /** Human-friendly version label for UI. */
  versionLabel: string;
  /** Public UDP port Bedrock players dial (crossplay). */
  bedrockPort: number;
};

/** Shown in the UI when no public host is configured yet. */
const PLACEHOLDER_HOST = "your-server.example.com";

function derivePublicHost(): string | null {
  const explicit = process.env.MC_PUBLIC_HOST?.trim();
  if (explicit) return explicit;

  const publicUrl = process.env.PUBLIC_APP_URL?.trim();
  if (publicUrl) {
    try {
      return new URL(publicUrl).hostname;
    } catch {
      // fall through
    }
  }
  return null;
}

function derivePublicPort(): number {
  // Unset/empty/garbage all land on the default via `||` (NaN and 0 are falsy).
  return Number(process.env.MC_PUBLIC_PORT) || MINECRAFT_DEFAULT_PORT;
}

/**
 * The real public join address (`host` or `host:port`) for launcher-bound
 * payloads, or null when none is configured. Unlike `getServerInfo` this never
 * substitutes the display placeholder (a launcher would quick-play-dial a fake
 * host) and never resolves a version (so it can't throw in manifest routes).
 * The address is round-tripped through the same parser launchers apply, so a
 * malformed configuration (a bad port, or an `MC_PUBLIC_HOST` that already
 * embeds one) is normalized or withheld — never advertised as a string every
 * launcher would silently drop.
 */
export function getServerAddress(): string | null {
  const host = derivePublicHost();
  if (!host) return null;
  const raw = host.includes(":")
    ? host
    : formatServerAddress({ host, port: derivePublicPort() });
  const parsed = parseServerAddress(raw);
  return parsed ? formatServerAddress(parsed) : null;
}

export function getServerInfo(): ServerInfo {
  const host = derivePublicHost() ?? PLACEHOLDER_HOST;
  const port = derivePublicPort();
  const address = formatServerAddress({ host, port });
  const version = resolveRunningVersion();
  const versionLabel = version;
  const bedrockPort = Number(process.env.MC_BEDROCK_HOST_PORT) || BEDROCK_PORT;
  return { host, port, address, version, versionLabel, bedrockPort };
}

// The version players must install is whatever the running server boots: the
// applied active loadout's VERSION pin, which can legitimately differ from
// compose's `.env` once loadouts drive recreates. MC_VERSION is only the
// fallback for installs with no active loadout yet.
function resolveRunningVersion(): string {
  const id = getActiveLoadoutId(db);
  const loadout = id ? getServedLoadout(db, id) : null;
  const pinned = loadout?.env.VERSION?.trim() ?? "";
  if (pinned && parseMinecraftReleaseVersion(pinned) !== null) return pinned;
  return requireExplicitMinecraftVersion();
}

function requireExplicitMinecraftVersion(): string {
  const version = process.env.MC_VERSION?.trim() ?? "";
  if (!version || parseMinecraftReleaseVersion(version) === null) {
    throw new Error("MC_VERSION must be set to an explicit Minecraft release, e.g. 26.1.2.");
  }
  return version;
}
