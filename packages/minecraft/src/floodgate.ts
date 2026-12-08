// Bedrock identity under Floodgate. Pure, dependency-free, browser-safe.
// Shared by Atlas (which verifies the Xbox account and mints the identity)
// and the beacon (which keys allowlist, presence and stats on it).

// ---- Bedrock identity (Floodgate) ----
//
// Floodgate admits a Bedrock player under a Java-shaped identity derived from
// their Xbox account, so Beacon can key a Bedrock account exactly like a Java
// one: Atlas verifies the Xbox account, derives the same UUID and name
// Floodgate will use, and every UUID-keyed pipeline (allowlist, presence,
// stats, the map) sees one consistent player.

/** Which Minecraft edition an account signs in and plays with. */
export const MC_EDITIONS = ["java", "bedrock"] as const;
export type McEdition = (typeof MC_EDITIONS)[number];

// Floodgate's defaults (config.yml `username-prefix: "."`, `replace-spaces:
// true`). Beacon installs Floodgate unconfigured, so these hold.
export const FLOODGATE_USERNAME_PREFIX = ".";
const MAX_PLAYER_NAME_LENGTH = 16;

// An XUID is a 64-bit unsigned integer, sent as a decimal string.
const XUID_RE = /^[0-9]{1,20}$/;
const MAX_XUID = (1n << 64n) - 1n;

export function isValidXuid(xuid: string): boolean {
  if (!XUID_RE.test(xuid)) return false;
  const n = BigInt(xuid);
  return n > 0n && n <= MAX_XUID;
}

/**
 * The UUID Floodgate gives a Bedrock player: `new UUID(0, xuid)`, i.e. the
 * XUID as the low 64 bits with the high 64 bits zero. Throws on a malformed
 * XUID so a bad claim can never mint a colliding identity.
 */
export function floodgateUuidFromXuid(xuid: string): string {
  if (!isValidXuid(xuid)) throw new Error("invalid XUID");
  const hex = BigInt(xuid).toString(16).padStart(16, "0");
  return `00000000-0000-0000-${hex.slice(0, 4)}-${hex.slice(4)}`;
}

const FLOODGATE_UUID_RE = /^00000000-0000-0000-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True for a (dashed, lowercase) UUID in Floodgate's Bedrock range. A Java
 *  account UUID is version 3/4 and can never have 64 leading zero bits. */
export function isFloodgateUuid(uuid: string): boolean {
  const lower = uuid.toLowerCase();
  return (
    FLOODGATE_UUID_RE.test(lower) &&
    lower !== "00000000-0000-0000-0000-000000000000"
  );
}

/**
 * The in-game name Floodgate gives a Bedrock player: the prefix plus the
 * gamertag truncated so the whole name fits Minecraft's 16 characters, with
 * spaces replaced by underscores. Any other character a gamertag can't put in
 * a Java name is dropped, so the result is always safe in a command.
 */
export function floodgatePlayerName(gamertag: string): string {
  const room = MAX_PLAYER_NAME_LENGTH - FLOODGATE_USERNAME_PREFIX.length;
  const name = gamertag
    .trim()
    .slice(0, room)
    .replace(/ /g, "_")
    .replace(/[^A-Za-z0-9_]/g, "");
  return `${FLOODGATE_USERNAME_PREFIX}${name}`;
}
