// A curated, dependency-free catalog of common Minecraft server commands and the
// shape of their arguments. This is the *static* knowledge that powers rich
// argument completion (e.g. `gamemode ` → survival/creative/…, `time set ` →
// day/night/…) without a single round-trip to the server.
//
// It is intentionally NOT a complete Brigadier grammar — modelling every
// argument tree of every command is a fool's errand and would rot. It captures
// the verbs operators actually reach for and the small, stable enums that make
// completion feel magic. Anything it doesn't know about still completes by name
// from the live server (`/help` harvest) and by player roster; see
// console-complete.ts.

export type ParamType =
  | "enum" // a fixed set of literals (uses `options` / `optionsByPrev`)
  | "player" // a player name or target selector
  | "selector" // a target selector specifically
  | "coords" // a position (x y z)
  | "int"
  | "float"
  | "string" // a single free word
  | "message" // greedy free text to end of line (say / me / tellraw body)
  | "item"
  | "block"
  | "entity"
  | "json"
  | "id"; // a generic namespaced id

export type Param = {
  name: string;
  type: ParamType;
  // For `enum`: the literal options at this position.
  options?: readonly string[];
  // For `enum`: options that depend on the previous token's value, e.g.
  // `time set` → [day, night, …] but `time query` → [daytime, gametime, …].
  optionsByPrev?: Readonly<Record<string, readonly string[]>>;
  optional?: boolean;
};

export type CommandSpec = {
  name: string;
  summary: string;
  params?: readonly Param[];
  aliases?: readonly string[];
};

const GAMEMODES = ["survival", "creative", "adventure", "spectator"] as const;
const DIFFICULTIES = ["peaceful", "easy", "normal", "hard"] as const;

// A representative slice of the vanilla gamerules — the ones operators toggle by
// hand. Not exhaustive; harvested rules still complete by name.
const GAMERULES = [
  "keepInventory",
  "doDaylightCycle",
  "doWeatherCycle",
  "doMobSpawning",
  "mobGriefing",
  "doFireTick",
  "randomTickSpeed",
  "doInsomnia",
  "doImmediateRespawn",
  "fallDamage",
  "naturalRegeneration",
  "showDeathMessages",
  "announceAdvancements",
  "commandBlockOutput",
  "sendCommandFeedback",
  "doMobLoot",
  "doTileDrops",
  "doEntityDrops",
  "spawnRadius",
  "playersSleepingPercentage",
  "doPatrolSpawning",
  "doTraderSpawning",
  "disableRaids",
  "doWardenSpawning",
  "maxCommandChainLength",
] as const;

const e = (
  name: string,
  options: readonly string[],
  optional = false,
): Param => ({ name, type: "enum", options, optional });
const p = (name = "target", optional = false): Param => ({
  name,
  type: "player",
  optional,
});

export const CONSOLE_COMMAND_CATALOG: readonly CommandSpec[] = [
  // — World & time —
  {
    name: "gamemode",
    summary: "Set a player's game mode",
    params: [e("mode", GAMEMODES), p("target", true)],
  },
  {
    name: "defaultgamemode",
    summary: "Set the default game mode for new players",
    params: [e("mode", GAMEMODES)],
  },
  {
    name: "difficulty",
    summary: "Set the world difficulty",
    params: [e("level", DIFFICULTIES)],
  },
  {
    name: "time",
    summary: "Change or query the world time",
    params: [
      e("action", ["set", "add", "query"]),
      {
        name: "value",
        type: "enum",
        optionsByPrev: {
          set: ["day", "night", "noon", "midnight"],
          query: ["daytime", "gametime", "day"],
        },
      },
    ],
  },
  {
    name: "weather",
    summary: "Set the weather",
    params: [e("type", ["clear", "rain", "thunder"]), { name: "duration", type: "int", optional: true }],
  },
  {
    name: "gamerule",
    summary: "View or change a game rule",
    params: [e("rule", GAMERULES), { name: "value", type: "string", optional: true }],
  },
  { name: "seed", summary: "Show the world seed" },
  { name: "setworldspawn", summary: "Set the world spawn point" },
  {
    name: "spawnpoint",
    summary: "Set a player's spawn point",
    params: [p("target", true), { name: "pos", type: "coords", optional: true }],
  },
  {
    name: "worldborder",
    summary: "Manage the world border",
    params: [e("action", ["add", "set", "center", "get", "damage", "warning"])],
  },
  {
    name: "forceload",
    summary: "Force-load chunks",
    params: [e("action", ["add", "remove", "query"])],
  },

  // — Players —
  {
    name: "teleport",
    summary: "Teleport entities",
    aliases: ["tp"],
    params: [p("target"), { name: "destination", type: "coords" }],
  },
  {
    name: "give",
    summary: "Give an item to a player",
    params: [p("target"), { name: "item", type: "item" }, { name: "count", type: "int", optional: true }],
  },
  {
    name: "clear",
    summary: "Clear items from a player's inventory",
    params: [p("target", true), { name: "item", type: "item", optional: true }],
  },
  {
    name: "effect",
    summary: "Add or remove a status effect",
    params: [e("action", ["give", "clear"]), p("target"), { name: "effect", type: "id", optional: true }],
  },
  {
    name: "enchant",
    summary: "Enchant a player's held item",
    params: [p("target"), { name: "enchantment", type: "id" }, { name: "level", type: "int", optional: true }],
  },
  {
    name: "experience",
    summary: "Add, set, or query experience",
    aliases: ["xp"],
    params: [e("action", ["add", "set", "query"]), p("target")],
  },
  {
    name: "kill",
    summary: "Kill entities (no target = self)",
    params: [{ name: "target", type: "entity", optional: true }],
  },
  { name: "list", summary: "List online players" },
  {
    name: "advancement",
    summary: "Grant or revoke advancements",
    params: [e("action", ["grant", "revoke"]), p("target"), e("mode", ["everything", "only", "from", "through", "until"])],
  },
  {
    name: "spectate",
    summary: "Make a spectator follow an entity",
    params: [{ name: "target", type: "entity", optional: true }],
  },

  // — Operators & moderation (also flagged by classifyConsoleCommand) —
  { name: "op", summary: "Grant operator status", params: [p("player")] },
  { name: "deop", summary: "Revoke operator status", params: [p("player")] },
  {
    name: "kick",
    summary: "Kick a player",
    params: [p("player"), { name: "reason", type: "message", optional: true }],
  },
  {
    name: "ban",
    summary: "Ban a player",
    params: [p("player"), { name: "reason", type: "message", optional: true }],
  },
  { name: "ban-ip", summary: "Ban an IP address" },
  { name: "pardon", summary: "Unban a player", params: [{ name: "player", type: "string" }] },
  { name: "pardon-ip", summary: "Unban an IP address" },
  {
    name: "whitelist",
    summary: "Manage the server allowlist",
    params: [e("action", ["add", "remove", "list", "on", "off", "reload"])],
  },
  { name: "banlist", summary: "Show the ban list", params: [e("kind", ["players", "ips"], true)] },

  // — World editing —
  {
    name: "setblock",
    summary: "Place a block at a position",
    params: [{ name: "pos", type: "coords" }, { name: "block", type: "block" }],
  },
  {
    name: "fill",
    summary: "Fill a region with a block",
    params: [{ name: "from", type: "coords" }, { name: "to", type: "coords" }, { name: "block", type: "block" }],
  },
  {
    name: "clone",
    summary: "Clone a region of blocks",
    params: [{ name: "from", type: "coords" }, { name: "to", type: "coords" }, { name: "destination", type: "coords" }],
  },
  {
    name: "summon",
    summary: "Summon an entity",
    params: [{ name: "entity", type: "id" }, { name: "pos", type: "coords", optional: true }],
  },
  {
    name: "data",
    summary: "Read or modify NBT data",
    params: [e("action", ["get", "merge", "modify", "remove"]), e("kind", ["block", "entity", "storage"])],
  },
  {
    name: "execute",
    summary: "Run a command in a modified context",
    params: [e("clause", ["as", "at", "positioned", "if", "unless", "store", "run", "rotated", "facing", "in", "on"])],
  },
  {
    name: "title",
    summary: "Show a title to a player",
    params: [p("target"), e("kind", ["title", "subtitle", "actionbar", "times", "clear", "reset"])],
  },
  {
    name: "tellraw",
    summary: "Send raw JSON text to a player",
    params: [p("target"), { name: "message", type: "json" }],
  },
  {
    name: "particle",
    summary: "Spawn particles",
    params: [{ name: "name", type: "id" }, { name: "pos", type: "coords", optional: true }],
  },
  {
    name: "playsound",
    summary: "Play a sound",
    params: [{ name: "sound", type: "id" }, e("source", ["master", "music", "record", "weather", "block", "hostile", "neutral", "player", "ambient", "voice"]), p("target")],
  },
  { name: "stopsound", summary: "Stop a sound", params: [p("target")] },

  // — Chat & messaging —
  { name: "say", summary: "Broadcast a message to chat", params: [{ name: "message", type: "message" }] },
  { name: "me", summary: "Broadcast an action message", params: [{ name: "action", type: "message" }] },
  {
    name: "tell",
    summary: "Send a private message",
    aliases: ["msg", "w"],
    params: [p("player"), { name: "message", type: "message" }],
  },
  { name: "teammsg", summary: "Message your team", aliases: ["tm"], params: [{ name: "message", type: "message" }] },

  // — Server lifecycle & persistence —
  { name: "stop", summary: "Stop the server" },
  { name: "save-all", summary: "Save the world to disk", params: [e("flush", ["flush"], true)] },
  { name: "save-on", summary: "Enable automatic world saving" },
  { name: "save-off", summary: "Disable automatic world saving" },
  { name: "reload", summary: "Reload datapacks / loot tables" },
  {
    name: "datapack",
    summary: "Manage datapacks",
    params: [e("action", ["list", "enable", "disable"])],
  },
  {
    name: "setidletimeout",
    summary: "Set the idle-kick timeout (minutes)",
    params: [{ name: "minutes", type: "int" }],
  },
  {
    name: "help",
    summary: "List commands or show usage",
    params: [{ name: "command", type: "string", optional: true }],
  },
] as const;

// Verb (lowercased, slash-stripped) → spec, including aliases.
const BY_NAME: Map<string, CommandSpec> = (() => {
  const m = new Map<string, CommandSpec>();
  for (const spec of CONSOLE_COMMAND_CATALOG) {
    m.set(spec.name, spec);
    for (const alias of spec.aliases ?? []) m.set(alias, spec);
  }
  return m;
})();

export function lookupCommandSpec(verb: string): CommandSpec | undefined {
  return BY_NAME.get(verb.toLowerCase());
}

// Every name + alias known to the static catalog (for verb completion).
export const CATALOG_COMMAND_NAMES: readonly string[] = (() => {
  const names = new Set<string>();
  for (const spec of CONSOLE_COMMAND_CATALOG) {
    names.add(spec.name);
    for (const alias of spec.aliases ?? []) names.add(alias);
  }
  return [...names].sort();
})();
