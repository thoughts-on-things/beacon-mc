// Server loader registry: the single source of truth for which game
// server "type" Beacon can run and everything that branches on it.
//
// Every loader-aware code path (mod management, telemetry, the loader-switch
// operation, feature gates) reads this registry instead of string-matching
// `TYPE`, so adding or correcting a loader is a one-file change. Code asks a
// loader what it *can do* (`loaderSupports`) rather than which loader it *is*:
// a gate written as "has tick metrics" stays right when a new loader arrives,
// one written as "is Paper or Purpur" silently goes wrong.
//
// `kind` is the load-bearing distinction for content and world storage:
//   - "plugin" : Bukkit-API servers (the Paper family). Plugins live in
//                 /data/plugins.
//   - "mod"    : modded servers (Fabric / Quilt / Forge / NeoForge).
//                 Mods live in /data/mods.
//   - "vanilla": the stock server. No plugin/mod surface.
//   - "native" : a server that is not the Java server at all (Pumpkin, in
//                 Rust). It writes vanilla-format worlds and has its own
//                 plugin system.
//
// `runtime` is how Beacon runs and reaches the server process (see
// SERVER_RUNTIMES below).
//
// Note: Vantage is no longer installed *into* the MC server (as a plugin
// or mod). admin-rpc embeds Vantage's CLI as a managed subprocess that
// renders tiles directly from the world directory, so every loader —
// vanilla included — gets the live 3D map.

import { parseMinecraftReleaseVersion } from "./minecraft-version.js";

export type LoaderKind = "plugin" | "mod" | "vanilla" | "native";

// ---- runtimes ----------------------------------------------------------------
//
// A runtime is the container image family a server runs in and the channel
// admin-rpc manages it through:
//   - "itzg"    : the itzg/minecraft-server image every Java loader runs on,
//                 configured by environment variables and managed over RCON.
//   - "pumpkin" : the Pumpkin server (Rust), configured by `pumpkin.toml` and
//                 managed over the vanilla Management Protocol (MSMP). Its
//                 console only takes commands on stdin; replies go to the log.
// A server that isn't a Java jar (or isn't managed over RCON) is a new
// runtime, not a new special case.

export type ServerRuntimeId = "itzg" | "pumpkin";

// How admin-rpc reaches a running server's management surface.
export type ServerControlProtocol = "rcon" | "msmp";

export type ServerRuntime = {
  id: ServerRuntimeId;
  label: string;
  control: ServerControlProtocol;
  /** Capabilities every loader on this runtime has (see LoaderCapability). */
  capabilities: readonly LoaderCapability[];
  /** The one Minecraft version the runtime serves, for runtimes that can't
   *  pick (a Pumpkin release targets exactly one). Null when selectable. */
  fixedMinecraftVersion: string | null;
  /** What an operator should know before switching a server onto this
   *  runtime, shown with the loader-change confirmation. */
  caveat: string | null;
};

// Pumpkin release Beacon runs. Each release serves exactly one Minecraft
// version, so bump both together, from https://github.com/Pumpkin-MC/Pumpkin
// tags (`<version>+<java>-<bedrock>`) and the matching ghcr.io image tag.
export const PUMPKIN_RELEASE = {
  version: "0.2.2",
  minecraftVersion: "26.3",
  image: "ghcr.io/pumpkin-mc/pumpkin:0.2.2",
} as const;

export const SERVER_RUNTIMES: Readonly<Record<ServerRuntimeId, ServerRuntime>> = {
  itzg: {
    id: "itzg",
    label: "itzg/minecraft-server",
    control: "rcon",
    capabilities: [
      "commandReplies",
      "smartSleep",
      "catalogMods",
    ],
    fixedMinecraftVersion: null,
    caveat: null,
  },
  pumpkin: {
    id: "pumpkin",
    label: `Pumpkin ${PUMPKIN_RELEASE.version}`,
    control: "msmp",
    // The Management Protocol's player list carries UUIDs.
    capabilities: ["rosterUuids"],
    fixedMinecraftVersion: PUMPKIN_RELEASE.minecraftVersion,
    caveat:
      `Pumpkin is an early, experimental server (${PUMPKIN_RELEASE.version}). ` +
      "Parts of vanilla gameplay are still missing, and the live map's player " +
      "markers, player vitals and tick health aren't available on it. Take a " +
      "snapshot first so you can go back if the world doesn't survive the trip.",
  },
};

// ---- capabilities ------------------------------------------------------------
//
// What a server can do, for feature gates. Granted per runtime (every loader
// on it) or per loader:
//   - "commandReplies"  : a console command returns its output to the caller
//                         (RCON), so Beacon can read state with commands like
//                         `data get`, `time query` and `/help`.
//   - "smartSleep"      : idle pause, through the itzg autopause wrapper or
//                         Mojang's native pause that Beacon infers there.
//   - "catalogMods"     : plugins/mods from the Modrinth and CurseForge
//                         catalogs (custom sources work on every loader with
//                         an install directory).
//   - "tickMetrics"     : the `tps` / `mspt` commands (Paper's Bukkit-API
//                         extensions) behind the tick-health panels.
//   - "rosterUuids"     : `list uuids` reports each online player's UUID, which
//                         the presence roster and live vitals rely on.
//   - "bundledSpark"    : the server jar ships the spark profiler (from
//                         SPARK_BUNDLED_SINCE), so no plugin install is needed.
//   - "geyserCrossplay" : Geyser + Floodgate's Spigot builds run here, so the
//                         Bedrock crossplay toggle can be offered.
export type LoaderCapability =
  | "commandReplies"
  | "smartSleep"
  | "catalogMods"
  | "tickMetrics"
  | "rosterUuids"
  | "bundledSpark"
  | "geyserCrossplay";

export type LoaderId =
  | "vanilla"
  | "paper"
  | "purpur"
  | "folia"
  | "fabric"
  | "quilt"
  | "forge"
  | "neoforge"
  | "pumpkin";

// itzg env keys that pin a loader's *own* version (distinct from the
// Minecraft `VERSION`). Only mod loaders have one.
export type LoaderVersionEnvKey =
  | "FORGE_VERSION"
  | "NEOFORGE_VERSION"
  | "FABRIC_LOADER_VERSION"
  | "QUILT_LOADER_VERSION";

export type ServerLoader = {
  id: LoaderId;
  // Human-facing name for the settings UI.
  label: string;
  // itzg/minecraft-server `TYPE` value. The image accepts it
  // case-insensitively; we store the canonical upper-case form.
  type: string;
  kind: LoaderKind;
  // Loader facets a plugin/mod must intersect to count as compatible
  // with this loader, in the normalized (Modrinth-flavoured) vocabulary
  // from mod-provider.ts; provider clients translate their own loader
  // taxonomy into it. Empty for vanilla (no mod surface).
  facets: readonly string[];
  // itzg env key pinning the loader's own version. Null when the loader
  // has no version distinct from the Minecraft `VERSION`.
  versionEnvKey: LoaderVersionEnvKey | null;
  // Directory under the server's data dir where this loader installs
  // plugins/mods. Null for vanilla.
  installDir: "plugins" | "mods" | null;
  runtime: ServerRuntimeId;
  capabilities: readonly LoaderCapability[];
};

// The loader a fresh `./data` boots when nothing overrides `TYPE`.
// Keep in sync with the `MC_TYPE` default in docker-compose.yml / .env.
export const DEFAULT_LOADER_ID: LoaderId = "paper";

// Ordered for the settings UI: vanilla, then the plugin family, then the
// mod loaders, then servers on other runtimes.
export const SERVER_LOADERS: readonly ServerLoader[] = [
  {
    id: "vanilla",
    label: "Vanilla",
    type: "VANILLA",
    kind: "vanilla",
    facets: [],
    versionEnvKey: null,
    installDir: null,
    runtime: "itzg",
    capabilities: [],
  },
  {
    id: "paper",
    label: "Paper",
    type: "PAPER",
    kind: "plugin",
    facets: ["paper", "spigot", "bukkit"],
    versionEnvKey: null,
    installDir: "plugins",
    runtime: "itzg",
    capabilities: ["tickMetrics", "rosterUuids", "bundledSpark", "geyserCrossplay"],
  },
  {
    id: "purpur",
    label: "Purpur",
    type: "PURPUR",
    kind: "plugin",
    facets: ["purpur", "paper", "spigot", "bukkit"],
    versionEnvKey: null,
    installDir: "plugins",
    runtime: "itzg",
    capabilities: ["tickMetrics", "rosterUuids", "bundledSpark", "geyserCrossplay"],
  },
  {
    id: "folia",
    label: "Folia",
    type: "FOLIA",
    kind: "plugin",
    // Folia requires plugins to opt in explicitly; a plain Paper plugin
    // is not safe to assume compatible.
    facets: ["folia"],
    versionEnvKey: null,
    installDir: "plugins",
    runtime: "itzg",
    capabilities: ["tickMetrics", "rosterUuids"],
  },
  {
    id: "fabric",
    label: "Fabric",
    type: "FABRIC",
    kind: "mod",
    facets: ["fabric"],
    versionEnvKey: "FABRIC_LOADER_VERSION",
    installDir: "mods",
    runtime: "itzg",
    capabilities: [],
  },
  {
    id: "quilt",
    label: "Quilt",
    type: "QUILT",
    kind: "mod",
    // Quilt loads Fabric mods, so both facets count as compatible.
    facets: ["quilt", "fabric"],
    versionEnvKey: "QUILT_LOADER_VERSION",
    installDir: "mods",
    runtime: "itzg",
    capabilities: [],
  },
  {
    id: "forge",
    label: "Forge",
    type: "FORGE",
    kind: "mod",
    facets: ["forge"],
    versionEnvKey: "FORGE_VERSION",
    installDir: "mods",
    runtime: "itzg",
    capabilities: [],
  },
  {
    id: "neoforge",
    label: "NeoForge",
    type: "NEOFORGE",
    kind: "mod",
    facets: ["neoforge"],
    versionEnvKey: "NEOFORGE_VERSION",
    installDir: "mods",
    runtime: "itzg",
    capabilities: [],
  },
  {
    // Experimental. Not the Java server: no RCON, no Java mods or Bukkit
    // plugins, one Minecraft version per release (PUMPKIN_RELEASE). Plugins
    // are WebAssembly modules from custom sources.
    id: "pumpkin",
    label: "Pumpkin (experimental)",
    type: "PUMPKIN",
    kind: "native",
    // No Modrinth/CurseForge facet: Pumpkin plugins are WebAssembly.
    facets: [],
    versionEnvKey: null,
    installDir: "plugins",
    runtime: "pumpkin",
    capabilities: [],
  },
] as const;

export function loaderSupports(
  loader: ServerLoader,
  capability: LoaderCapability,
): boolean {
  return (
    loader.capabilities.includes(capability) ||
    SERVER_RUNTIMES[loader.runtime].capabilities.includes(capability)
  );
}

export function loaderRuntime(loader: ServerLoader): ServerRuntime {
  return SERVER_RUNTIMES[loader.runtime];
}

const BY_ID = new Map<string, ServerLoader>(
  SERVER_LOADERS.map((l) => [l.id, l]),
);
const BY_TYPE = new Map<string, ServerLoader>(
  SERVER_LOADERS.map((l) => [l.type.toUpperCase(), l]),
);

// Every loader-version env key, in registry order. Used by env
// validation to gate each key to its owning loader.
export const LOADER_VERSION_ENV_KEYS: readonly LoaderVersionEnvKey[] =
  SERVER_LOADERS.flatMap((l) => (l.versionEnvKey ? [l.versionEnvKey] : []));

export function getLoaderById(id: string): ServerLoader | undefined {
  return BY_ID.get(id);
}

// Resolves an itzg `TYPE` value (case-insensitive) to a loader.
export function getLoaderByType(type: string): ServerLoader | undefined {
  return BY_TYPE.get(type.trim().toUpperCase());
}

export function isKnownLoaderType(type: string): boolean {
  return BY_TYPE.has(type.trim().toUpperCase());
}

// The loader that owns a given version env key, if any.
export function loaderForVersionEnvKey(key: string): ServerLoader | undefined {
  return SERVER_LOADERS.find((l) => l.versionEnvKey === key);
}

// Derives the live loader from a container's resolved env map. Falls back
// to the default loader when `TYPE` is absent or unrecognised: the
// write-side validation (`validateEnvOverrides`) is what stops an unknown
// `TYPE` from ever reaching a container, so an unrecognised value here
// only happens for env set outside Beacon.
export function resolveActiveLoader(
  env: Readonly<Record<string, string | undefined>>,
): ServerLoader {
  const type = env.TYPE;
  if (type) {
    const loader = getLoaderByType(type);
    if (loader) return loader;
  }
  return BY_ID.get(DEFAULT_LOADER_ID)!;
}

// Resolves the loader a container will run once pending changes apply.
// `managed` (the persisted override layer) wins over `live` (the running
// container's env) because a managed `TYPE` is what the next recreate
// uses. Callers that already hold a single merged env map can use
// `resolveActiveLoader` directly.
export function resolveEffectiveLoader(
  managed: Record<string, string>,
  live: Record<string, string>,
): ServerLoader {
  return resolveActiveLoader({ ...live, ...managed });
}

// The managed-env patch a loader switch to `target` applies on recreate.
// Every loader-version key is cleared (empty = delete): a stale
// `FORGE_VERSION` would fail `validateEnvOverrides` against the new
// `TYPE`. `MODRINTH_PROJECTS` is cleared too: Vantage is no longer
// installed via Modrinth, and any user-added mods are loader-specific.
// The previous loader's jars are wiped on the next boot by the global
// `REMOVE_OLD_MODS` invariant (see ENFORCED_ENV in server-env-spec) — every
// recreate reconciles the mods directory to the declared set, so the switch
// doesn't need to set it per-op.
export function loaderSwitchEnv(target: ServerLoader): Record<string, string> {
  const env: Record<string, string> = {
    TYPE: target.type,
    // Clear every provider's mod bucket (kept as literals: importing the
    // env-key map from server-mods-service here would be a module cycle).
    MODRINTH_PROJECTS: "",
    CURSEFORGE_FILES: "",
    BEACON_CUSTOM_MODS: "",
  };
  for (const key of LOADER_VERSION_ENV_KEYS) env[key] = "";
  // A runtime that serves one Minecraft version pins it, so the declared
  // VERSION never disagrees with what the server actually runs.
  const fixed = SERVER_RUNTIMES[target.runtime].fixedMinecraftVersion;
  if (fixed) env.VERSION = fixed;
  return env;
}

// Why `loader` can't run a Java plugin or mod such as spark or Simple Voice
// Chat, or null when it can. Only the plugin and mod families load Java
// extensions; `goal` completes "Switch to Paper or a mod loader to …".
export function javaExtensionBlocker(loader: ServerLoader, goal: string): string | null {
  const fix = `Switch to Paper or a mod loader to ${goal}.`;
  switch (loader.kind) {
    case "plugin":
    case "mod":
      return null;
    case "vanilla":
      return `${loader.label} has no plugin or mod surface. ${fix}`;
    case "native":
      return `${loader.label} isn't a Java server, so it can't load Java plugins or mods. ${fix}`;
  }
}

// On-disk world-format families. The load-bearing distinction for a loader
// switch on an *existing* world:
//   - "bukkit"  : the CraftBukkit family (Paper / Purpur / Folia). Stores a
//                 Bukkit-flavoured level.dat and (on legacy versions) splits
//                 dimensions into sibling `world_nether` / `world_the_end`
//                 folders.
//   - "vanilla" : the stock Mojang format, shared by Vanilla and every mod
//                 loader (Fabric / Quilt / Forge / NeoForge are all the
//                 vanilla server with a mod layer). One `level.dat` carrying
//                 the full `WorldGenSettings`, dimensions nested under it.
// A world written by one family does not load cleanly under the other: a
// vanilla/mod server opening a Paper world crashes with "Overworld settings
// missing", and Paper cannot adopt a vanilla world as-is either.
export type WorldStorageFamily = "bukkit" | "vanilla";

export function worldStorageFamily(loader: ServerLoader): WorldStorageFamily {
  return loader.kind === "plugin" ? "bukkit" : "vanilla";
}

// True when a world written by `from` cannot be loaded by `to` as-is, so the
// switch needs a fresh world or a manual migration. The boundary is
// DIRECTIONAL: only Bukkit-family → vanilla-family is unsafe — a vanilla/mod
// server crash-loops on a Bukkit world ("Overworld settings missing", split
// dimension folders). The reverse (vanilla/mod → Paper/Purpur/Folia) is a
// SUPPORTED, automatic conversion: the Bukkit server reads the vanilla world
// and adopts it on first boot, so it must not be blocked. Same-family switches
// (paper↔purpur, vanilla↔fabric↔quilt↔forge↔neoforge) reuse the world as-is.
export function loaderSwitchNeedsWorldMigration(
  from: ServerLoader,
  to: ServerLoader,
): boolean {
  return (
    worldStorageFamily(from) === "bukkit" &&
    worldStorageFamily(to) === "vanilla"
  );
}

function expectedNeoForgeVersionPrefix(mcVersion: string): string | null {
  const parts = parseMinecraftReleaseVersion(mcVersion);
  if (!parts) return null;

  // NeoForge 1.20.1 was still in the Forge-style 47.1.x series. Modern
  // NeoForge builds encode the Minecraft family directly: MC 1.21.1 uses
  // 21.1.x, MC 26.1.2 uses 26.1.2.x, and a year-based drop with no patch
  // number spells the zero out (MC 26.2 uses 26.2.0.x). Padding matters:
  // a bare "26.1." would accept 26.1.2's builds for a 26.1 server.
  if (parts[0] === 1) {
    const minor = parts[1] ?? 0;
    const patch = parts[2] ?? 0;
    if (minor === 20 && patch === 1) return "47.1.";
    if (minor >= 20) return `${minor}.${patch}.`;
    return null;
  }

  if (parts.length > 3) return null;
  return `${parts[0]}.${parts[1] ?? 0}.${parts[2] ?? 0}.`;
}

function fullMinecraftPrefix(value: string): string | null {
  return /^(\d+(?:\.\d+){1,3})-/.exec(value.trim())?.[1] ?? null;
}

export function loaderVersionCompatibilityError(input: {
  loader: ServerLoader;
  mcVersion: string | undefined;
  loaderVersion: string;
}): string | null {
  const loaderVersion = input.loaderVersion.trim();
  if (!loaderVersion) return null;

  const mcVersion = input.mcVersion?.trim();
  if (!mcVersion || parseMinecraftReleaseVersion(mcVersion) === null) {
    return null;
  }

  if (input.loader.id === "neoforge") {
    const expected = expectedNeoForgeVersionPrefix(mcVersion);
    if (!expected) return null;
    if (
      loaderVersion.startsWith(expected) ||
      loaderVersion.startsWith(`${mcVersion}-`)
    ) {
      return null;
    }
    return (
      `NEOFORGE_VERSION ${loaderVersion} does not match Minecraft ` +
      `${mcVersion}; use a ${expected}x NeoForge build or leave it blank ` +
      "for latest."
    );
  }

  if (input.loader.id === "forge") {
    const declaredMcVersion = fullMinecraftPrefix(loaderVersion);
    if (declaredMcVersion && declaredMcVersion !== mcVersion) {
      return (
        `FORGE_VERSION ${loaderVersion} declares Minecraft ` +
        `${declaredMcVersion}, but this loadout targets ${mcVersion}.`
      );
    }
  }

  return null;
}
