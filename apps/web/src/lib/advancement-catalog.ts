import type { McIconName } from "@/components/ui/mc-icon";

// Curated catalog of vanilla advancements worth celebrating. Minecraft fires
// hundreds of advancements (and the recipe-book noise we already filter), but
// only a handful read as real "moments" in a server's story. Keys are the
// namespaced advancement id with the namespace stripped
// (`minecraft:story/mine_diamond` -> `story/mine_diamond`).
//
// Anything NOT in this catalog is a "routine" advancement: still shown in the
// feed, but folded into a quiet burst ("earned 4 advancements") rather than
// given a celebratory row. This keeps the feed about meaningful progression
// without hard-coding an exhaustive list.

export type MilestoneTier = "legendary" | "epic" | "notable";

export type Milestone = {
  /** Player-facing title (the in-game advancement name). */
  title: string;
  icon: McIconName;
  tier: MilestoneTier;
};

const MILESTONES: Record<string, Milestone> = {
  // --- Overworld / story line ---
  "story/iron_tools": { title: "Isn't It Iron Pick", icon: "iron-pickaxe", tier: "notable" },
  "story/mine_diamond": { title: "Diamonds!", icon: "diamond", tier: "epic" },
  "story/shiny_gear": { title: "Cover Me With Diamonds", icon: "diamond", tier: "notable" },
  "story/form_obsidian": { title: "Ice Bucket Challenge", icon: "obsidian", tier: "notable" },
  "story/enter_the_nether": { title: "We Need to Go Deeper", icon: "obsidian", tier: "notable" },
  "story/enchant_item": { title: "Enchanter", icon: "enchanting-table", tier: "notable" },
  "story/cure_zombie_villager": { title: "Zombie Doctor", icon: "enchanted-golden-apple", tier: "notable" },
  "story/follow_ender_eye": { title: "Eye Spy", icon: "ender-eye", tier: "notable" },
  "story/enter_the_end": { title: "The End?", icon: "ender-eye", tier: "notable" },

  // --- The Nether ---
  "nether/find_bastion": { title: "Those Were the Days", icon: "chest", tier: "notable" },
  "nether/obtain_ancient_debris": { title: "Hidden in the Depths", icon: "netherite-ingot", tier: "epic" },
  "nether/netherite_armor": { title: "Cover Me in Debris", icon: "netherite-ingot", tier: "legendary" },
  "nether/get_wither_skull": { title: "Spooky Scary Skeleton", icon: "creeper-head", tier: "notable" },
  "nether/summon_wither": { title: "Withering Heights", icon: "nether-star", tier: "epic" },
  "nether/create_beacon": { title: "Bring Home the Beacon", icon: "beacon", tier: "epic" },
  "nether/create_full_beacon": { title: "Beaconator", icon: "beacon", tier: "legendary" },
  "nether/all_effects": { title: "How Did We Get Here?", icon: "enchanted-golden-apple", tier: "legendary" },
  "nether/all_potions": { title: "A Furious Cocktail", icon: "enchanted-golden-apple", tier: "epic" },
  "nether/explore_nether": { title: "Hot Tourist Destinations", icon: "map", tier: "notable" },

  // --- The End ---
  "end/kill_dragon": { title: "Free the End", icon: "dragon-egg", tier: "legendary" },
  "end/dragon_egg": { title: "The Next Generation", icon: "dragon-egg", tier: "notable" },
  "end/respawn_dragon": { title: "The End... Again...", icon: "dragon-egg", tier: "notable" },
  "end/find_end_city": { title: "The City at the End of the Game", icon: "ender-eye", tier: "notable" },
  "end/elytra": { title: "Sky's the Limit", icon: "elytra", tier: "legendary" },
  "end/levitate": { title: "Great View From Up Here", icon: "elytra", tier: "notable" },

  // --- Adventure ---
  "adventure/adventuring_time": { title: "Adventuring Time", icon: "map", tier: "epic" },
  "adventure/totem_of_undying": { title: "Postmortal", icon: "totem-of-undying", tier: "epic" },
  "adventure/hero_of_the_village": { title: "Hero of the Village", icon: "totem-of-undying", tier: "notable" },
  "adventure/arbalistic": { title: "Arbalistic", icon: "diamond-sword", tier: "legendary" },
  "adventure/kill_all_mobs": { title: "Monsters Hunted", icon: "diamond-sword", tier: "legendary" },

  // --- Husbandry ---
  "husbandry/balanced_diet": { title: "A Balanced Diet", icon: "cake", tier: "epic" },
  "husbandry/obtain_netherite_hoe": { title: "Serious Dedication", icon: "netherite-ingot", tier: "legendary" },
  "husbandry/complete_catalogue": { title: "A Complete Catalogue", icon: "wheat", tier: "notable" },
  "husbandry/breed_all_animals": { title: "Two by Two", icon: "wheat", tier: "notable" },
  "husbandry/tame_an_animal": { title: "Best Friends Forever", icon: "wheat", tier: "notable" },
};

function stripNamespace(key: string): string {
  return key.includes(":") ? key.split(":").slice(1).join(":") : key;
}

/** Returns curated milestone metadata for an advancement key, or `null` when
 *  it's a routine advancement (shown but not celebrated). */
export function lookupMilestone(key: string): Milestone | null {
  return MILESTONES[stripNamespace(key)] ?? null;
}

export function isMilestone(key: string): boolean {
  return lookupMilestone(key) !== null;
}

// Short, friendly label for any advancement. Milestones use their catalog
// title; routine advancements use the last path segment, title-cased
// ("husbandry/tactical_fishing" -> "Tactical Fishing") so chips stay compact.
export function advancementLabel(key: string): string {
  const milestone = lookupMilestone(key);
  if (milestone) return milestone.title;
  const last = stripNamespace(key).split("/").pop() ?? key;
  return last
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// Tier ordering for "pick the headline" when a burst contains several
// milestones: legendary > epic > notable > (routine).
const TIER_RANK: Record<MilestoneTier, number> = {
  legendary: 3,
  epic: 2,
  notable: 1,
};

export function milestoneRank(key: string): number {
  const m = lookupMilestone(key);
  return m ? TIER_RANK[m.tier] : 0;
}
