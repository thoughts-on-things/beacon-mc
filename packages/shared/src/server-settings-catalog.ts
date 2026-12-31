// The server-settings catalog: the single source of truth for every env var
// Beacon's admin "Server config" form can manage, the rendering metadata for
// each, and the category grouping.
//
// Most of it is GENERATED from upstream docs — see
// `server-properties-catalog.generated.ts` and
// `scripts/generate-server-settings.mjs`. This module adds the pieces that
// don't come from server.properties: the JVM/runtime knobs, the env keys
// managed by other flows (loader switch, Modrinth), and the category labels.
//
// Dependency-free on purpose (no drizzle, no react, no lucide) so it can be
// imported from both the server-side validation layer (`managed-env-service`)
// and the browser settings form. Keep it that way.

import {
  GENERATED_ENV_KEYS,
  GENERATED_SERVER_PROPERTIES,
} from "./server-properties-catalog.generated.js";
import {
  compareMinecraftReleaseVersions,
  parseMinecraftReleaseVersion,
} from "./minecraft-version.js";

// ---------------------------------------------------------------------------
// Field rendering metadata
// ---------------------------------------------------------------------------

export type FieldKind =
  | { type: "text"; maxLength?: number }
  | { type: "textarea"; maxLength?: number }
  | { type: "number" }
  | { type: "select"; options: { value: string; label: string }[] }
  | { type: "boolean"; trueValue?: string; falseValue?: string };

export interface ServerSettingDescriptor {
  // Typed against the managed-env allowlist: a field whose key drifts out of
  // the catalog is a compile error, not a silent verb-boundary failure.
  envKey: ManagedEnvKey;
  // The server.properties key this maps to, when it maps to one. JVM/runtime
  // settings have no property.
  property?: string;
  label: string;
  description?: string;
  category: SettingCategoryId;
  kind: FieldKind;
  // Minecraft's own default, surfaced in the hint when the value isn't set on
  // the container (so an "off" switch doesn't read as an explicit FALSE when
  // the real default is TRUE).
  mcDefault?: string;
  range?: { min?: number; max?: number };
  // The Minecraft release that introduced this setting, when newer than the
  // versions Beacon realistically runs. Rendered as a "1.21.2+" badge.
  sinceMinecraft?: string;
  // The Minecraft release that REMOVED this setting. A removed setting is a
  // dead knob on newer servers — the forms hide it (unless a value is still
  // set, so it can be cleared) and badge it instead of letting an operator
  // toggle something that does nothing.
  removedInMinecraft?: string;
  // The game rule (a `GameRule.id`) that replaced this setting from
  // `removedInMinecraft` on.
  gameRule?: string;
  // Set on settings that exist only in an unreleased version.
  upcoming?: string;
  // "world-create" settings only take effect when a world is first generated;
  // changing them does nothing to an existing world.
  appliesAt?: "live" | "world-create";
  // Runtime semantics that other layers must honor. Kept here so operational
  // behavior follows the same catalog metadata as the settings UI.
  runtimeRole?: "minecraft-heap";
  docsUrl?: string;
}

// ---------------------------------------------------------------------------
// Categories (declaration order = render order in the form)
// ---------------------------------------------------------------------------

export const SETTING_CATEGORIES = [
  {
    id: "world",
    title: "Game mode",
    description:
      "Game mode, difficulty, and spawn safety — server-wide, applied to whichever world is loaded.",
  },
  {
    id: "worldgen",
    title: "World generation",
    description:
      "Applied when a world is first generated. Seed and type don't change an existing world; switching the world name loads a different folder, generating a fresh one if it doesn't exist yet.",
  },
  { id: "gameplay", title: "Gameplay", description: "Combat, spawning, and per-player rules." },
  {
    id: "performance",
    title: "Performance & limits",
    description:
      "Player capacity, how much world to keep loaded, the world border, and idle/tick tuning.",
  },
  {
    id: "network",
    title: "Network & privacy",
    description:
      "Connection security, chat signing, and how much player info the server exposes.",
  },
  { id: "presentation", title: "Presentation", description: "How the server appears in the multiplayer list." },
  {
    id: "resourcepack",
    title: "Resource pack",
    description: "Optional server resource pack pushed to clients on join.",
  },
  {
    id: "jvm",
    title: "JVM & runtime",
    description:
      "Java heap, GC tuning, and process settings. Memory changes need enough container RAM to back them.",
  },
  {
    id: "advanced",
    title: "Advanced tuning",
    description: "Niche server internals. Leave these at their defaults unless you know you need them.",
  },
] as const;

export type SettingCategoryId = (typeof SETTING_CATEGORIES)[number]["id"];

// ---------------------------------------------------------------------------
// Hand-authored settings that don't come from server.properties
// ---------------------------------------------------------------------------

// JVM/runtime knobs and the server icon. These are itzg env vars without a
// server.properties backing, so the generator (which scrapes server.properties)
// can't produce them.
export const EXTRA_SETTINGS: readonly ServerSettingDescriptor[] = [
  {
    envKey: "MEMORY",
    label: "Memory allocation",
    description: 'Sets both initial and max JVM heap, e.g. "8G".',
    category: "jvm",
    kind: { type: "text", maxLength: 16 },
    runtimeRole: "minecraft-heap",
  },
  {
    envKey: "INIT_MEMORY",
    label: "Initial heap (Xms)",
    description: "Overrides the initial heap from Memory allocation.",
    category: "jvm",
    kind: { type: "text", maxLength: 16 },
    runtimeRole: "minecraft-heap",
  },
  {
    envKey: "MAX_MEMORY",
    label: "Max heap (Xmx)",
    description: "Overrides the max heap from Memory allocation.",
    category: "jvm",
    kind: { type: "text", maxLength: 16 },
    runtimeRole: "minecraft-heap",
  },
  {
    envKey: "USE_AIKAR_FLAGS",
    label: "Use Aikar's GC flags",
    description: "Research-tuned garbage-collection flags for Minecraft.",
    category: "jvm",
    kind: { type: "boolean", trueValue: "TRUE", falseValue: "FALSE" },
  },
  {
    envKey: "JVM_OPTS",
    label: "Extra JVM options",
    description: "Space-delimited JVM arguments appended to the launch command.",
    category: "jvm",
    kind: { type: "text", maxLength: 512 },
  },
  {
    // Beacon-internal pseudo-key (see java-runtime): selects the JRE by
    // rewriting the server image tag. Never reaches the container env.
    envKey: "BEACON_JAVA_VERSION",
    label: "Java runtime",
    description:
      "Java major version for the server image, e.g. 21, or a full image reference to pin. Leave blank to auto-select from the Minecraft version: modded loaders need an exact match, Paper/Vanilla run on newer Java.",
    category: "jvm",
    kind: { type: "text", maxLength: 200 },
  },
  {
    envKey: "TZ",
    label: "Timezone",
    description: 'IANA timezone for server logs, e.g. "America/New_York".',
    category: "jvm",
    kind: { type: "text", maxLength: 64 },
  },
  {
    envKey: "ICON",
    label: "Server icon URL",
    description:
      "Direct URL to a 64x64 PNG shown beside the server in the multiplayer list.",
    category: "presentation",
    kind: { type: "text", maxLength: 512 },
  },
];

// itzg env keys Beacon manages through dedicated flows (the loader switch and
// the mods manager) or internally, never as a raw form field. They're
// allowlisted so those flows can set them, but they have no descriptor.
export const NON_FIELD_ENV_KEYS = [
  "TYPE",
  "VERSION",
  "FORGE_VERSION",
  "NEOFORGE_VERSION",
  "FABRIC_LOADER_VERSION",
  "QUILT_LOADER_VERSION",
  "OVERRIDE_SERVER_PROPERTIES",
  // The per-provider server-mod buckets (see SERVER_MODS_ENV_KEYS): both
  // must ride managed env so applies and snapshot restores carry them.
  "MODRINTH_PROJECTS",
  "CURSEFORGE_FILES",
  "BEACON_CUSTOM_MODS",
  // Beacon-internal: the Bedrock crossplay toggle (bedrock-crossplay.ts),
  // set by its own page. Stripped from the container env at recreate.
  "BEACON_BEDROCK_CROSSPLAY",
] as const;

const EXTRA_ENV_KEYS = [
  "MEMORY",
  "INIT_MEMORY",
  "MAX_MEMORY",
  "USE_AIKAR_FLAGS",
  "JVM_OPTS",
  "TZ",
  "ICON",
  // Beacon-internal: the JRE/image override. Allowlisted + given a form field
  // so it rides the managed-env path, but stripped from the container env at
  // recreate (see java-runtime `isBeaconInternalEnvKey`).
  "BEACON_JAVA_VERSION",
] as const;

// ---------------------------------------------------------------------------
// Assembled catalog
// ---------------------------------------------------------------------------

// Every env key the UI may set, as a literal tuple so `ManagedEnvKey` keeps
// its string-literal union (the `isAllowedEnvKey` type guard relies on it).
export const ALLOWED_ENV_KEYS = [
  ...GENERATED_ENV_KEYS,
  ...EXTRA_ENV_KEYS,
  ...NON_FIELD_ENV_KEYS,
] as const;

export type ManagedEnvKey = (typeof ALLOWED_ENV_KEYS)[number];

// Metadata the generated file doesn't carry yet, applied over it at assembly
// time. The same facts live in the generator's REMOVED_OVERRIDES map, so the
// next `pnpm gen:server-settings` folds them into the generated file and this
// overlay shrinks to entries newer than the last regeneration. (The wiki
// History table is the scrape source; these predate its coverage.) `gameRule`
// links are curated here only.
const GENERATED_OVERLAY: Partial<
  Record<ManagedEnvKey, Partial<ServerSettingDescriptor>>
> = {
  // Beacon treats this as one cross-version product feature. Mojang owns the
  // implementation on 1.21.2+; the itzg fallback uses the same value on older
  // servers, so it must remain visible instead of looking like a dead knob.
  PAUSE_WHEN_EMPTY_SECONDS: {
    label: "Smart sleep after empty (seconds)",
    description:
      "Stop world ticks and idle CPU after the last player leaves, then wake automatically on the next connection. Uses Minecraft's native pause when available and Beacon's safe compatibility fallback otherwise. 0 disables smart sleep.",
    sinceMinecraft: undefined,
  },
  // Replaced by the announceAdvancements gamerule in 1.12.
  ANNOUNCE_PLAYER_ACHIEVEMENTS: {
    removedInMinecraft: "1.12",
    gameRule: "show_advancement_messages",
  },
  // Became game rules in 1.21.9; the server ignores the properties since.
  PVP: { removedInMinecraft: "1.21.9", gameRule: "pvp" },
  ALLOW_NETHER: {
    removedInMinecraft: "1.21.9",
    gameRule: "allow_entering_nether_using_portals",
  },
  SPAWN_MONSTERS: { removedInMinecraft: "1.21.9", gameRule: "spawn_monsters" },
  ENABLE_COMMAND_BLOCK: {
    removedInMinecraft: "1.21.9",
    gameRule: "command_blocks_work",
  },
  // itzg lists these as properties, but Minecraft only reads the game rules.
  MAX_ENTITY_CRAMMING: {
    removedInMinecraft: "1.11",
    gameRule: "max_entity_cramming",
  },
  MAX_COMMAND_CHAIN_LENGTH: {
    removedInMinecraft: "1.12",
    gameRule: "max_command_sequence_length",
  },
  // World height moved to dimension settings in 1.17; the property was dropped.
  MAX_BUILD_HEIGHT: { removedInMinecraft: "1.17" },
  // Removed from server.properties in 1.21.2 (mob spawning is gamerule-driven).
  SPAWN_ANIMALS: { removedInMinecraft: "1.21.2" },
  SPAWN_NPCS: { removedInMinecraft: "1.21.2" },
};

// Every setting with a form field: generated server.properties (with the
// overlay applied) + the hand-authored JVM/runtime extras.
export const SERVER_SETTINGS: readonly ServerSettingDescriptor[] = [
  ...GENERATED_SERVER_PROPERTIES.map((s) => {
    const patch = GENERATED_OVERLAY[s.envKey];
    return patch ? { ...s, ...patch } : s;
  }),
  ...EXTRA_SETTINGS,
];

// ---------------------------------------------------------------------------
// Version awareness
// ---------------------------------------------------------------------------

// Whether a setting exists on a server running `mcVersion`. Unknown or
// unparseable versions (LATEST, snapshots, null) show everything — better a
// possibly-inert knob than a hidden live one.
export function isSettingAvailableFor(
  setting: ServerSettingDescriptor,
  mcVersion: string | null | undefined,
): boolean {
  if (!mcVersion || parseMinecraftReleaseVersion(mcVersion) === null) {
    return true;
  }
  if (
    setting.sinceMinecraft &&
    (compareMinecraftReleaseVersions(mcVersion, setting.sinceMinecraft) ?? 0) < 0
  ) {
    return false;
  }
  if (
    setting.removedInMinecraft &&
    (compareMinecraftReleaseVersions(mcVersion, setting.removedInMinecraft) ??
      -1) >= 0
  ) {
    return false;
  }
  return true;
}

// The operator-facing note for a setting that doesn't exist on the running
// version, or null when it does (or the version is unknown).
export function settingUnavailableNote(
  setting: ServerSettingDescriptor,
  mcVersion: string | null | undefined,
): string | null {
  if (isSettingAvailableFor(setting, mcVersion)) return null;
  if (
    setting.removedInMinecraft &&
    (compareMinecraftReleaseVersions(
      mcVersion ?? "",
      setting.removedInMinecraft,
    ) ?? -1) >= 0
  ) {
    return setting.gameRule
      ? `A game rule since ${setting.removedInMinecraft}, so this has no effect on ${mcVersion}. Clear it and use Server → Game rules.`
      : `Removed in ${setting.removedInMinecraft} — has no effect on ${mcVersion}.`;
  }
  if (setting.sinceMinecraft) {
    return `Added in ${setting.sinceMinecraft} — has no effect on ${mcVersion}.`;
  }
  return null;
}

// Env keys that only take effect when a world is first generated (seed,
// world type, structures, hardcore, the world name itself). These are owned
// by the world — set in the Worlds create flow — not the live Server config
// form (where editing them is a silent no-op on an existing world) and not a
// loadout's env bundle (a loadout points at a world, which owns these).
// Derived from the catalog's `appliesAt` tag so the split has one source.
export const WORLD_CREATE_ENV_KEYS: readonly ManagedEnvKey[] = SERVER_SETTINGS
  .filter((s) => s.appliesAt === "world-create")
  .map((s) => s.envKey);

const WORLD_CREATE_ENV_KEY_SET = new Set<string>(WORLD_CREATE_ENV_KEYS);

export function isWorldCreateEnvKey(name: string): name is ManagedEnvKey {
  return WORLD_CREATE_ENV_KEY_SET.has(name.trim().toUpperCase());
}

// Env keys that contribute to the Minecraft JVM heap and therefore to the
// Docker cgroup memory cap. Derived from descriptor runtime metadata so adding
// a future heap knob is a catalog edit, not a recreate-path audit.
export const MINECRAFT_HEAP_ENV_KEYS: readonly ManagedEnvKey[] = SERVER_SETTINGS
  .filter((s) => s.runtimeRole === "minecraft-heap")
  .map((s) => s.envKey);

// Inclusive numeric bounds for the integer-valued keys, derived from the
// catalog so the form inputs and the verb-boundary validator share one source.
export const FIELD_RANGES: Record<string, { min?: number; max?: number }> =
  Object.fromEntries(
    SERVER_SETTINGS.filter((s) => s.range).map((s) => [s.envKey, s.range!]),
  );

// Settings grouped by category, in category declaration order, each group's
// fields sorted as the catalog emits them.
//
// `mcVersion` filters out settings that don't exist on that release (added
// later, or removed earlier) so the forms don't render dead knobs. A setting
// in `presentKeys` (i.e. one that currently has a value) is always kept even
// when unavailable — the operator needs the field to see and clear it; the
// form badges it with `settingUnavailableNote`.
export function settingsByCategory(options?: {
  mcVersion?: string | null;
  presentKeys?: ReadonlySet<string>;
}): {
  category: (typeof SETTING_CATEGORIES)[number];
  settings: ServerSettingDescriptor[];
}[] {
  const mcVersion = options?.mcVersion;
  const presentKeys = options?.presentKeys;
  return SETTING_CATEGORIES.map((category) => ({
    category,
    settings: SERVER_SETTINGS.filter(
      (s) =>
        s.category === category.id &&
        (isSettingAvailableFor(s, mcVersion) ||
          (presentKeys?.has(s.envKey) ?? false)),
    ),
  })).filter((g) => g.settings.length > 0);
}
