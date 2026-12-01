// The LEVEL_TYPE vocabulary, in the modern `minecraft:*` form the game itself
// uses (and the settings catalog's LEVEL_TYPE select offers). itzg accepts
// more (CUSTOM, BUFFET, …) but for a friends-and-family server these four
// cover the useful range.
//
// Older Beacon versions stored the itzg legacy ALL-CAPS spellings (DEFAULT /
// FLAT / LARGEBIOMES / AMPLIFIED) — two vocabularies for the same option,
// depending on which page wrote the value. Legacy rows are normalized on read
// (worlds-service's schema transform); everything written from here on is the
// modern form.
//
// Dependency-free on purpose: the worlds create dialog (a client component)
// renders these options, so this module must not pull drizzle into the
// browser bundle the way worlds-service would.

export const WORLD_LEVEL_TYPES = [
  "minecraft:normal",
  "minecraft:flat",
  "minecraft:large_biomes",
  "minecraft:amplified",
] as const;
export type WorldLevelType = (typeof WORLD_LEVEL_TYPES)[number];

export const WORLD_LEVEL_TYPE_LABELS: Record<WorldLevelType, string> = {
  "minecraft:normal": "Normal",
  "minecraft:flat": "Superflat",
  "minecraft:large_biomes": "Large biomes",
  "minecraft:amplified": "Amplified",
};

const LEGACY_LEVEL_TYPE_ALIASES: Record<string, WorldLevelType> = {
  DEFAULT: "minecraft:normal",
  NORMAL: "minecraft:normal",
  FLAT: "minecraft:flat",
  LARGEBIOMES: "minecraft:large_biomes",
  AMPLIFIED: "minecraft:amplified",
};

// Normalize any historical spelling to the modern form; unknown values fall
// back to "minecraft:normal" rather than failing the row (a staged world with
// an exotic type is still a world).
export function normalizeWorldLevelType(value: string): WorldLevelType {
  const trimmed = value.trim();
  if ((WORLD_LEVEL_TYPES as readonly string[]).includes(trimmed)) {
    return trimmed as WorldLevelType;
  }
  return LEGACY_LEVEL_TYPE_ALIASES[trimmed.toUpperCase()] ?? "minecraft:normal";
}
