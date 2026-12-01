// Client pack: the set of client-side mods a loadout asks its players to
// install, packaged as a Modrinth `.mrpack`. This module is the PURE core
// — types, the zod schema embedded in `loadoutSchema`, loader labels, the
// content hash, parse/serialize, validation, and the download-host
// allowlist. It must stay free of `node:*` and drizzle so it can be
// imported from `loadouts.ts` (which ships in the browser bundle) and from
// client components.
//
// The `.mrpack` ZIP assembly lives next door in `client-pack-mrpack.ts`
// (it needs `node:zlib`); it consumes the `ClientPack`/`ClientModEntry`
// types defined here.

import { z } from "zod";
import { parseMinecraftReleaseVersion } from "./minecraft-version.js";
import {
  DEFAULT_MOD_PROVIDER,
  MOD_PROVIDER_DOWNLOAD_HOSTS,
  PLAYER_MOD_PROVIDER_IDS,
  isPlayerModProviderId,
  type PlayerModProviderId,
} from "./mod-provider.js";

// The client-side loaders a pack can target. A launcher reading the
// `.mrpack` matches the loader dependency key below.
export const CLIENT_PACK_LOADERS = [
  "fabric",
  "quilt",
  "neoforge",
  "forge",
] as const;
export type ClientPackLoader = (typeof CLIENT_PACK_LOADERS)[number];

// Modrinth's `dependencies` map keys the loader by these exact strings;
// `quilt-loader`/`fabric-loader` carry the `-loader` suffix, the Forge
// family does not.
export const LOADER_DEPENDENCY_KEYS: Record<ClientPackLoader, string> = {
  fabric: "fabric-loader",
  quilt: "quilt-loader",
  neoforge: "neoforge",
  forge: "forge",
};

export const CLIENT_PACK_LOADER_LABELS: Record<ClientPackLoader, string> = {
  fabric: "Fabric",
  quilt: "Quilt",
  neoforge: "NeoForge",
  forge: "Forge",
};

// Download-host trust gate for pack mods. Registered provider CDNs (from
// the mod-provider registry) plus the git hosts the `.mrpack` spec
// allows. Modrinth's launcher rejects `.mrpack` files whose download URLs
// aren't on its allowed-host list, so validating here catches a
// manually-added mod whose URL would produce a pack launchers reject.
export const MRPACK_ALLOWED_HOSTS: readonly string[] = [
  ...MOD_PROVIDER_DOWNLOAD_HOSTS,
  "github.com",
  "raw.githubusercontent.com",
  "gitlab.com",
];

export function isClientPackLoader(value: string): value is ClientPackLoader {
  return (CLIENT_PACK_LOADERS as readonly string[]).includes(value);
}

export function clientPackLoaderLabel(loader: string): string {
  return isClientPackLoader(loader)
    ? CLIENT_PACK_LOADER_LABELS[loader]
    : loader;
}

// What a launch manifest can declare as its client: a mod-loader pack, or
// plain "vanilla" — a loadout with nothing to install client-side
// (Paper/Vanilla servers, or a modded server with no curated client pack),
// where the launcher installs the stock client and the player just connects.
// "vanilla" is launch-only vocabulary: a *client pack* (the curated mod set
// the `.mrpack` is built from) always has a real loader.
export type LaunchLoader = ClientPackLoader | "vanilla";

export function isLaunchLoader(value: string): value is LaunchLoader {
  return value === "vanilla" || isClientPackLoader(value);
}

export function launchLoaderLabel(loader: string): string {
  return loader === "vanilla" ? "Vanilla" : clientPackLoaderLabel(loader);
}

// One mod in a pack. The provider's file metadata (URL, hashes, size) is
// snapshotted when the operator saves the loadout, so the `.mrpack` builds
// without re-resolving against the provider — and `web` can build it
// reading only sqlite, never touching the provider API (the privilege
// boundary).
export type ClientModEntry = {
  // Which provider the snapshot came from. `projectId`/`versionId` are
  // only meaningful within this provider's namespace. Rows persisted
  // before the multi-provider seam parse as "modrinth". Only providers
  // players can install from: custom (server-only) sources never enter a
  // pack.
  provider: PlayerModProviderId;
  projectId: string;
  slug: string;
  title: string;
  iconUrl: string | null;
  versionId: string;
  versionNumber: string;
  fileName: string;
  downloadUrl: string;
  sha1: string;
  sha512: string;
  fileSizeBytes: number;
  // `required` mods land as `env.client: required` in the pack (the
  // launcher installs them unconditionally); the rest are `optional`.
  required: boolean;
  // Admin's note on why this mod is in the pack: surfaced to players.
  reason: string;
};

export const clientModEntrySchema = z.object({
  provider: z.enum(PLAYER_MOD_PROVIDER_IDS).default(DEFAULT_MOD_PROVIDER),
  projectId: z.string(),
  slug: z.string(),
  title: z.string(),
  iconUrl: z.string().nullable(),
  versionId: z.string(),
  versionNumber: z.string(),
  fileName: z.string(),
  downloadUrl: z.string(),
  sha1: z.string(),
  sha512: z.string(),
  fileSizeBytes: z.number().int().nonnegative(),
  required: z.boolean(),
  reason: z.string().max(500),
});

// Stable identity for a mod across version bumps: the provider's project id
// is the durable key, so a player's "skip this optional mod" choice survives
// the operator pinning a newer file (the `versionId`/`fileName` would
// change). Falls back to slug, then file name, so a hand-added mod without a
// project id still keys consistently. Used by the launcher to remember
// per-loadout opt-outs and by the launch engine to filter them — they MUST
// agree, so it lives here.
//
// Modrinth entries keep the bare-id form persisted opt-outs were written
// with; other providers are namespaced so ids can't collide across
// providers.
export function clientModKey(
  mod: Pick<ClientModEntry, "provider" | "projectId" | "slug" | "fileName">,
): string {
  const base = mod.projectId || mod.slug || mod.fileName;
  return mod.provider === DEFAULT_MOD_PROVIDER
    ? base
    : `${mod.provider}:${base}`;
}

// Narrows a provider project to one a pack may carry, or null for a
// server-only source (custom jars never ship to players).
export function playerInstallableProject<T extends { provider: string }>(
  project: T,
): (T & { provider: PlayerModProviderId }) | null {
  return isPlayerModProviderId(project.provider)
    ? (project as T & { provider: PlayerModProviderId })
    : null;
}

// Builds a stored entry from a resolved provider project + version + primary
// file. Shared by the loadout deriver (admin-rpc), the client-only extra
// picker (web), and the launcher's add-on resolver so the snapshot's field
// mapping lives in exactly one place. A null `file`/`version` yields empty
// file fields — the deriver uses that for a server mod whose pinned version
// the provider couldn't resolve, surfaced to the operator as "needs a
// version" rather than dropped.
export function clientModEntryFromProvider(input: {
  project: {
    provider: PlayerModProviderId;
    projectId: string;
    slug: string;
    title: string;
    iconUrl: string | null;
  };
  version: { versionId: string; versionNumber: string } | null;
  file: {
    filename: string;
    url: string;
    hashSha1: string;
    hashSha512: string;
    sizeBytes: number;
  } | null;
  required: boolean;
  reason?: string;
}): ClientModEntry {
  const { project, version, file } = input;
  const resolved = file != null && version != null;
  return {
    provider: project.provider,
    projectId: project.projectId,
    slug: project.slug,
    title: project.title,
    iconUrl: project.iconUrl,
    versionId: resolved ? version.versionId : "",
    versionNumber: resolved ? version.versionNumber : "",
    fileName: file?.filename ?? "",
    downloadUrl: file?.url ?? "",
    sha1: file?.hashSha1 ?? "",
    sha512: file?.hashSha512 ?? "",
    fileSizeBytes: file?.sizeBytes ?? 0,
    required: input.required,
    reason: input.reason ?? "",
  };
}

// The trimmed, self-contained shape the `.mrpack` builder and the player
// install views consume. Derived from a loadout (the loadout owns the
// canonical fields); `hash` identifies the pack's content for staleness.
export type ClientPack = {
  name: string;
  summary: string | null;
  mcVersion: string;
  loader: ClientPackLoader;
  loaderVersion: string;
  mods: ClientModEntry[];
  hash: string;
};

// ---- content hash (staleness identity) ----

// A short, deterministic digest of everything that affects what a player
// installs: the loader + version + MC version + the exact pinned files.
// Stored as `clientPackHash` on the loadout and emitted as the `.mrpack`
// `versionId`, so a player's launcher can tell a stale download from a
// current one. Intentionally NOT keyed on the loadout's `updatedAt` — that
// bumps on every unrelated edit (rename, env change) and would mark every
// pack falsely stale. Non-cryptographic: collisions don't matter for a
// freshness hint.
export function computeClientPackHash(input: {
  type: string;
  mcVersion: string;
  // The explicit client-loader override (empty when the pack derives its
  // loader from the server `type`). Folded in so a Paper server that gains a
  // Fabric client pack — e.g. when proximity voice is enabled — re-keys its
  // pack even if nothing else about the server changed.
  loader?: string;
  loaderVersion: string;
  mods: ClientModEntry[];
}): string {
  const mods = [...input.mods]
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((m) => `${m.slug.toLowerCase()}@${m.versionId}:${m.sha512}`)
    .join(",");
  const canonical = `${input.type}|${input.loader ?? ""}|${input.mcVersion}|${input.loaderVersion}|${mods}`;
  return cyrb53(canonical).toString(36);
}

// cyrb53 — a fast, well-distributed 53-bit string hash. Inline (no deps)
// so this module stays node-free and client-bundle-safe.
function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// ---- mods JSON (de)serialization ----

// Permissive parse of a stored mods array. Malformed entries are dropped
// rather than throwing: a single bad row should not blank the whole pack.
export function parseClientMods(raw: unknown): ClientModEntry[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out: ClientModEntry[] = [];
  for (const item of parsed) {
    const entry = coerceModEntry(item);
    if (entry) out.push(entry);
  }
  return out;
}

function coerceModEntry(value: unknown): ClientModEntry | null {
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  const str = (k: string): string => (typeof o[k] === "string" ? o[k] : "");
  const slug = str("slug");
  const versionId = str("versionId");
  if (!slug || !versionId) return null;
  // Rows written before the multi-provider seam carry no provider; they
  // were Modrinth by construction, and an unknown provider degrades to the
  // default. A server-only provider (custom) can never be in a pack.
  const raw = typeof o.provider === "string" ? o.provider : "";
  if (raw === "custom") return null;
  const provider = isPlayerModProviderId(raw) ? raw : DEFAULT_MOD_PROVIDER;
  return {
    provider,
    projectId: str("projectId"),
    slug,
    title: str("title") || slug,
    iconUrl: typeof o.iconUrl === "string" ? o.iconUrl : null,
    versionId,
    versionNumber: str("versionNumber"),
    fileName: str("fileName"),
    downloadUrl: str("downloadUrl"),
    sha1: str("sha1"),
    sha512: str("sha512"),
    fileSizeBytes:
      typeof o.fileSizeBytes === "number" && Number.isFinite(o.fileSizeBytes)
        ? o.fileSizeBytes
        : 0,
    required: o.required === true,
    reason: str("reason"),
  };
}

export function serializeClientMods(mods: ClientModEntry[]): string {
  return JSON.stringify(mods);
}

// ---- validation ----

export type ClientPackValidation = {
  ok: boolean;
  errors: string[];
};

// Validates a pack is publishable: explicit MC version, a loader version
// when there are mods, no duplicate mods, and every mod carries the file
// metadata the `.mrpack` needs from a launcher-trusted host.
export function validateClientPack(input: {
  mcVersion: string;
  loader: string;
  loaderVersion: string;
  mods: ClientModEntry[];
}): ClientPackValidation {
  const errors: string[] = [];
  if (!input.mcVersion.trim()) {
    errors.push("Minecraft version is required.");
  } else if (parseMinecraftReleaseVersion(input.mcVersion) === null) {
    errors.push("Minecraft version must be an explicit release.");
  }
  if (!isClientPackLoader(input.loader)) {
    errors.push("A supported mod loader is required.");
  }
  if (input.mods.length > 0 && !input.loaderVersion.trim()) {
    errors.push("Loader version is required.");
  }

  const seen = new Set<string>();
  for (const mod of input.mods) {
    const key = mod.slug.toLowerCase();
    if (seen.has(key)) {
      errors.push(`"${mod.slug}" is listed more than once.`);
    }
    seen.add(key);
    // sha512 is deliberately NOT required: CurseForge publishes SHA-1
    // only, and SHA-1 is what install verification uses end to end.
    if (
      !mod.versionId ||
      !mod.fileName ||
      !mod.downloadUrl ||
      !mod.sha1 ||
      mod.fileSizeBytes <= 0
    ) {
      errors.push(`"${mod.slug}" is missing resolved file metadata.`);
      continue;
    }
    if (!isAllowedDownloadHost(mod.downloadUrl)) {
      errors.push(`"${mod.slug}" download URL is not a host launchers accept.`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// The JSON a beacon serves at `/i/<loadoutId>/manifest.json`: a `ClientPack`,
// or its vanilla counterpart (loader "vanilla", no mods, no loader version).
export type LaunchManifest = Omit<ClientPack, "loader"> & {
  loader: LaunchLoader;
  /** The server's public join address (`host` or `host:port`), when the
   *  beacon advertises one. The launcher turns it into the client's native
   *  join args (quick play) so the game opens straight onto the server.
   *  Advisory, not part of the pack identity (`hash`): an address change
   *  must not read as a stale install. Older beacons omit it. */
  serverAddress?: string;
};

// ---- the join address ----
//
// The same `host[:port]` string players type into Minecraft's server list,
// shared by the beacon (which advertises it in the launch manifest, see
// `getServerAddress` in apps/web) and the launch engine (which parses it into
// quick-play args). One vocabulary so the two sides can't drift.

/** Minecraft's default server port, omitted from a formatted address. */
export const MINECRAFT_DEFAULT_PORT = 25565;

export type GameServerAddress = { host: string; port: number };

// A DNS hostname or IPv4 literal. Deliberately no IPv6/underscores/spaces: a
// beacon's join address is a public hostname (or raw IPv4), and the parse is
// a trust gate on launcher-bound manifest data.
const SERVER_HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;

/**
 * Parse an untrusted `host[:port]` into a {@link GameServerAddress}, or null
 * when it isn't one. Null means "no auto-join", never an error — a malformed
 * address degrades to the title screen, not a failed launch.
 */
export function parseServerAddress(raw: unknown): GameServerAddress | null {
  if (typeof raw !== "string") return null;
  const [host = "", portPart, extra] = raw.trim().split(":");
  if (extra !== undefined) return null;
  if (host.length > 253 || !SERVER_HOST_RE.test(host)) return null;
  if (portPart === undefined) return { host, port: MINECRAFT_DEFAULT_PORT };
  if (!/^\d{1,5}$/.test(portPart)) return null;
  const port = Number(portPart);
  return port >= 1 && port <= 65535 ? { host, port } : null;
}

/** Format an address back to `host`, or `host:port` for a non-default port —
 *  the bare-host form keeps SRV-record resolution working, like a manual join. */
export function formatServerAddress(address: GameServerAddress): string {
  return address.port === MINECRAFT_DEFAULT_PORT
    ? address.host
    : `${address.host}:${address.port}`;
}

// The launch-side trust gate. A vanilla manifest must be exactly that —
// nothing to install beyond the stock client — while a modded one passes the
// full client-pack validation above.
export function validateLaunchManifest(input: {
  mcVersion: string;
  loader: string;
  loaderVersion: string;
  mods: ClientModEntry[];
}): ClientPackValidation {
  if (input.loader !== "vanilla") return validateClientPack(input);
  const errors: string[] = [];
  if (!input.mcVersion.trim()) {
    errors.push("Minecraft version is required.");
  } else if (parseMinecraftReleaseVersion(input.mcVersion) === null) {
    errors.push("Minecraft version must be an explicit release.");
  }
  if (input.loaderVersion.trim() !== "") {
    errors.push("A vanilla manifest cannot pin a loader version.");
  }
  if (input.mods.length > 0) {
    errors.push("A vanilla manifest cannot carry mods.");
  }
  return { ok: errors.length === 0, errors };
}

export function isAllowedDownloadHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return MRPACK_ALLOWED_HOSTS.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  );
}
