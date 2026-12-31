// The vanilla game rules Beacon can show and change, and how to talk to a
// server about them.
//
// Game rules live in the world, not in the container env, so they are read and
// written on the running server with the `gamerule` command. Two facts shape
// this module:
//
//   1. Minecraft 1.21.11 renamed every rule (`keepInventory` became
//      `keep_inventory`), and flipped the meaning of a few. Each entry carries
//      both names, and `GameRule.id` is the current one wherever it exists.
//   2. Rules come and go between releases, so the server is the authority on
//      which ones exist: a rule it doesn't answer for is left out, rather than
//      kept in step with a per-version table here.
//
// `log_admin_commands` is missing on purpose. Beacon holds it off so its own
// entity counter doesn't fill operators' chat (admin-rpc's entity-load.ts), so
// a switch for it would flip back within seconds.
//
// Dependency-free so the browser can use it.

export const GAME_RULE_CATEGORIES = [
  { id: "players", title: "Players", description: "Survival, death and movement." },
  { id: "mobs", title: "Mobs & spawning", description: "What spawns, and what mobs may do." },
  { id: "world", title: "World", description: "Time, weather, fire and growth." },
  { id: "drops", title: "Drops & explosions", description: "What breaking and blowing things up leaves behind." },
  { id: "chat", title: "Chat & feedback", description: "Messages the game posts by itself." },
  { id: "advanced", title: "Commands & limits", description: "Command blocks and server safety limits." },
] as const;

export type GameRuleCategoryId = (typeof GAME_RULE_CATEGORIES)[number]["id"];

export type GameRule = {
  /** Stable id: the current rule name, or the old one for a rule that's gone. */
  id: string;
  /** Rule name since 1.21.11. Absent when the rule no longer exists. */
  name?: string;
  /** Rule name before 1.21.11. Absent when the rule is newer than that. */
  legacyName?: string;
  /** The old rule means the opposite (`disableRaids` → `raids`). */
  legacyInverted?: boolean;
  label: string;
  description: string;
  category: GameRuleCategoryId;
  /** Vanilla's default; its type is the rule's type. */
  defaultValue: boolean | number;
  min?: number;
  max?: number;
};

type Extra = Partial<Pick<GameRule, "legacyInverted" | "min" | "max">>;

const rule = (
  category: GameRuleCategoryId,
  name: string,
  legacyName: string | undefined,
  defaultValue: boolean | number,
  label: string,
  description: string,
  extra: Extra = {},
): GameRule => ({
  id: name,
  name,
  ...(legacyName ? { legacyName } : {}),
  label,
  description,
  category,
  defaultValue,
  ...(typeof defaultValue === "number" ? { min: 0, max: 2_147_483_647 } : {}),
  ...extra,
});

export const GAME_RULES: readonly GameRule[] = [
  rule("players", "keep_inventory", "keepInventory", false, "Keep inventory", "Players keep their items and experience when they die."),
  rule("players", "pvp", "pvp", true, "Player vs. player", "Players can hurt each other."),
  rule("players", "players_sleeping_percentage", "playersSleepingPercentage", 100, "Players needed to sleep (%)", "Share of players who must be in bed to skip the night. 0 means one is enough; above 100 turns skipping off."),
  rule("players", "natural_health_regeneration", "naturalRegeneration", true, "Natural regeneration", "A full hunger bar slowly restores health."),
  rule("players", "immediate_respawn", "doImmediateRespawn", false, "Respawn immediately", "Skip the death screen."),
  rule("players", "respawn_radius", "spawnRadius", 10, "Respawn radius (blocks)", "How far from world spawn players without a bed can appear."),
  rule("players", "locator_bar", "locatorBar", true, "Locator bar", "Show the direction of other players above the hotbar."),
  rule("players", "allow_entering_nether_using_portals", "allowEnteringNetherUsingPortals", true, "Nether portals", "Players can enter the Nether through portals."),
  rule("players", "players_nether_portal_default_delay", "playersNetherPortalDefaultDelay", 80, "Nether portal delay (ticks)", "How long a player stands in a portal before travelling. 20 ticks is one second."),
  rule("players", "players_nether_portal_creative_delay", "playersNetherPortalCreativeDelay", 0, "Nether portal delay in Creative (ticks)", "The same delay for players in Creative."),
  rule("players", "fall_damage", "fallDamage", true, "Fall damage", "Falling hurts players."),
  rule("players", "fire_damage", "fireDamage", true, "Fire damage", "Fire and lava hurt players."),
  rule("players", "drowning_damage", "drowningDamage", true, "Drowning damage", "Running out of air hurts players."),
  rule("players", "freeze_damage", "freezeDamage", true, "Freeze damage", "Powder snow hurts players."),
  rule("players", "ender_pearls_vanish_on_death", "enderPearlsVanishOnDeath", true, "Ender pearls vanish on death", "Thrown pearls disappear when their thrower dies."),
  rule("players", "limited_crafting", "doLimitedCrafting", false, "Limited crafting", "Players can only craft recipes they've unlocked."),
  rule("players", "spectators_generate_chunks", "spectatorsGenerateChunks", true, "Spectators generate terrain", "Flying through new areas in Spectator creates them."),
  rule("players", "player_movement_check", "disablePlayerMovementCheck", true, "Player speed check", "Move back players who go faster than the game allows.", { legacyInverted: true }),
  rule("players", "elytra_movement_check", "disableElytraMovementCheck", true, "Elytra speed check", "The same check while gliding. Turn it off if laggy players get pulled back.", { legacyInverted: true }),

  rule("mobs", "spawn_mobs", "doMobSpawning", true, "Mob spawning", "Mobs spawn naturally. Spawners and eggs still work when it's off."),
  rule("mobs", "spawn_monsters", "spawnMonsters", true, "Monster spawning", "Hostile mobs spawn naturally."),
  rule("mobs", "mob_griefing", "mobGriefing", true, "Mob griefing", "Mobs can change blocks: creeper holes, Enderman theft, trampled crops. Villagers need it to farm."),
  rule("mobs", "spawn_phantoms", "doInsomnia", true, "Phantoms", "Phantoms hunt players who haven't slept."),
  rule("mobs", "raids", "disableRaids", true, "Raids", "Bad Omen can start a village raid.", { legacyInverted: true }),
  rule("mobs", "spawn_patrols", "doPatrolSpawning", true, "Pillager patrols", "Pillagers roam the world in groups."),
  rule("mobs", "spawn_wandering_traders", "doTraderSpawning", true, "Wandering traders", "Traders visit with their llamas."),
  rule("mobs", "spawn_wardens", "doWardenSpawning", true, "Wardens", "Sculk shriekers can summon a Warden."),
  rule("mobs", "spawner_blocks_work", "spawnerBlocksEnabled", true, "Spawner blocks", "Monster and trial spawners are active."),
  rule("mobs", "forgive_dead_players", "forgiveDeadPlayers", true, "Forgive dead players", "Angry neutral mobs calm down once their target dies nearby."),
  rule("mobs", "universal_anger", "universalAnger", false, "Universal anger", "Angry neutral mobs attack any player, not only the one who hit them."),
  rule("mobs", "max_entity_cramming", "maxEntityCramming", 24, "Entity cramming limit", "Mobs that fit in one space before they take damage. 0 turns the limit off."),

  rule("world", "advance_time", "doDaylightCycle", true, "Day and night", "Time passes."),
  rule("world", "advance_weather", "doWeatherCycle", true, "Weather changes", "Rain and thunder come and go."),
  rule("world", "random_tick_speed", "randomTickSpeed", 3, "Random tick speed", "How fast crops, leaves and grass change. High values slow the server down."),
  rule("world", "fire_spread_radius_around_player", undefined, 128, "Fire spread radius (blocks)", "Fire spreads only this close to a player. 0 stops it, -1 lets it spread anywhere.", { min: -1 }),
  {
    id: "doFireTick",
    legacyName: "doFireTick",
    label: "Fire spread",
    description: "Fire spreads and burns out.",
    category: "world",
    defaultValue: true,
  },
  rule("world", "spread_vines", "doVinesSpread", true, "Vines spread", "Vines grow onto nearby blocks."),
  rule("world", "water_source_conversion", "waterSourceConversion", true, "Water makes new sources", "Flowing water between two sources becomes a source."),
  rule("world", "lava_source_conversion", "lavaSourceConversion", false, "Lava makes new sources", "The same for lava."),
  rule("world", "max_snow_accumulation_height", "snowAccumulationHeight", 1, "Snow depth (layers)", "How many layers snowfall can pile up.", { max: 8 }),

  rule("drops", "block_drops", "doTileDrops", true, "Blocks drop items", "Broken blocks drop items and experience."),
  rule("drops", "mob_drops", "doMobLoot", true, "Mobs drop loot", "Killed mobs drop items and experience."),
  rule("drops", "entity_drops", "doEntityDrops", true, "Other entities drop items", "Minecarts, boats, item frames and the like drop when broken."),
  rule("drops", "tnt_explodes", "tntExplodes", true, "TNT explodes", "Lit TNT goes off."),
  rule("drops", "projectiles_can_break_blocks", "projectilesCanBreakBlocks", true, "Projectiles break blocks", "Arrows and the like can break blocks such as decorated pots."),
  rule("drops", "block_explosion_drop_decay", "blockExplosionDropDecay", true, "Block explosions destroy drops", "Exploding beds and respawn anchors destroy some of the drops."),
  rule("drops", "mob_explosion_drop_decay", "mobExplosionDropDecay", true, "Mob explosions destroy drops", "The same for creepers and ghasts."),
  rule("drops", "tnt_explosion_drop_decay", "tntExplosionDropDecay", false, "TNT destroys drops", "The same for TNT."),

  rule("chat", "show_death_messages", "showDeathMessages", true, "Death messages", "Post how a player died."),
  rule("chat", "show_advancement_messages", "announceAdvancements", true, "Advancement messages", "Post when a player earns an advancement."),
  rule("chat", "send_command_feedback", "sendCommandFeedback", true, "Command feedback", "Show the result of a command to the player who ran it."),
  rule("chat", "command_block_output", "commandBlockOutput", true, "Command block output", "Tell operators when a command block runs."),
  rule("chat", "global_sound_events", "globalSoundEvents", true, "Global sounds", "Everyone hears the Wither, the Ender Dragon and End portals."),
  rule("chat", "reduced_debug_info", "reducedDebugInfo", false, "Hide coordinates in F3", "The debug screen shows less, including no coordinates."),

  rule("advanced", "command_blocks_work", "commandBlocksEnabled", true, "Command blocks", "Command blocks run their commands."),
  rule("advanced", "max_command_sequence_length", "maxCommandChainLength", 65_536, "Command chain limit", "Commands one chain or function may run in a tick."),
  rule("advanced", "max_command_forks", "maxCommandForkCount", 65_536, "Command fork limit", "Contexts one command may split into."),
  rule("advanced", "max_block_modifications", "commandModificationBlockLimit", 32_768, "Blocks per command", "Blocks one fill or clone may change.", { min: 1 }),
  // Only exists with the minecart experiment on.
  rule("advanced", "max_minecart_speed", "minecartMaxSpeed", 8, "Minecart top speed", "Blocks per second, with the minecart experiment.", { min: 1, max: 1000 }),
];

const BY_ID = new Map(GAME_RULES.map((r) => [r.id, r]));

export function getGameRule(id: string): GameRule | undefined {
  return BY_ID.get(id);
}

/** Which set of rule names a server speaks. */
export type GameRuleNaming = "current" | "legacy";

// The release that renamed the rules.
export const GAME_RULES_RENAMED_IN = "1.21.11";

/** The rule's name on a server, or null when it doesn't exist there. */
export function gameRuleName(rule: GameRule, naming: GameRuleNaming): string | null {
  return (naming === "current" ? rule.name : rule.legacyName) ?? null;
}

function flip(value: string): string {
  return value === "true" ? "false" : "true";
}

/** Translate a value between the rule as Beacon shows it and the server's own. */
export function translateGameRuleValue(
  rule: GameRule,
  naming: GameRuleNaming,
  value: string,
): string {
  return naming === "legacy" && rule.legacyInverted ? flip(value) : value;
}

/** The canonical form of a value, or null when the rule can't hold it. */
export function normalizeGameRuleValue(rule: GameRule, value: string): string | null {
  const v = value.trim().toLowerCase();
  if (typeof rule.defaultValue === "boolean") {
    return v === "true" || v === "false" ? v : null;
  }
  if (!/^-?\d{1,10}$/.test(v)) return null;
  const n = Number(v);
  if (n < (rule.min ?? 0) || n > (rule.max ?? Infinity)) return null;
  return String(n);
}

/**
 * The value in a `gamerule` reply ("Gamerule pvp is currently set to: true",
 * "... is now set to: false"), or null when the server refused the command.
 */
export function parseGameRuleReply(reply: string): string | null {
  const m = reply.replace(/§./g, "").match(/set to:\s*(true|false|-?\d+)/i);
  return m ? m[1]!.toLowerCase() : null;
}
