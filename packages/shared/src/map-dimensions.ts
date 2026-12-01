// The dimensions Beacon's map can show, and the three names each one answers
// to.
//
// Vantage 0.11.0 renders the nether and the end alongside the overworld, and
// every layer of Beacon spells a dimension differently:
//
//   - `slug` is Vantage's own render directory and world-index key
//     (`the_nether/manifest.json`). It is also what appears in a shared map
//     URL's hash, so it is the identifier Beacon routes on.
//   - `cli` is what `vantage --dimension` accepts, and — not by coincidence —
//     what `worlds-fs.ts` calls the dimension folders it finds on disk.
//   - `id` is the game's resource id, which is what a player roster reports
//     and what the viewer compares against to decide who is standing on
//     *this* map rather than another one.
//
// The overworld's Vantage slug is the empty string (its render stays at the
// render root so pre-0.11 deployments keep working), but a `world.json` entry
// must carry a non-empty slug, so the index calls it `overworld` while its
// files stay unprefixed. That asymmetry is exactly why `slug` and `prefix` are
// separate fields here rather than one derived from the other.

export const MAP_DIMENSION_SLUGS = [
  "overworld",
  "the_nether",
  "the_end",
] as const;

export type MapDimensionSlug = (typeof MAP_DIMENSION_SLUGS)[number];

// How `worlds-fs.ts` names the dimension folders it discovers, and what
// `vantage --dimension` accepts. Identical vocabularies, so one type serves
// both.
export const MAP_DIMENSION_KEYS = ["overworld", "nether", "end"] as const;
export type MapDimensionKey = (typeof MAP_DIMENSION_KEYS)[number];

export type MapDimensionKind = "overworld" | "nether" | "end";

export type MapDimensionDescriptor = {
  slug: MapDimensionSlug;
  // `vantage --dimension <cli>`, and the on-disk dimension key.
  cli: MapDimensionKey;
  // Minecraft resource id, as a player roster reports it.
  id: string;
  label: string;
  kind: MapDimensionKind;
  // Path prefix of this dimension's artifacts inside a render, relative to the
  // render root. Empty for the overworld, which stays at the root.
  prefix: string;
};

export const MAP_DIMENSIONS: readonly MapDimensionDescriptor[] = [
  {
    slug: "overworld",
    cli: "overworld",
    id: "minecraft:overworld",
    label: "Overworld",
    kind: "overworld",
    prefix: "",
  },
  {
    slug: "the_nether",
    cli: "nether",
    id: "minecraft:the_nether",
    label: "The Nether",
    kind: "nether",
    prefix: "the_nether/",
  },
  {
    slug: "the_end",
    cli: "end",
    id: "minecraft:the_end",
    label: "The End",
    kind: "end",
    prefix: "the_end/",
  },
];

export const OVERWORLD_DIMENSION = MAP_DIMENSIONS[0]!;

export function mapDimensionBySlug(
  slug: string,
): MapDimensionDescriptor | undefined {
  return MAP_DIMENSIONS.find((dimension) => dimension.slug === slug);
}

export function mapDimensionByKey(
  key: string,
): MapDimensionDescriptor | undefined {
  return MAP_DIMENSIONS.find((dimension) => dimension.cli === key);
}

// --- Which dimensions the map serves -----------------------------------
// "all" is the default: an empty Nether tab reads worse than a slightly
// slower first look at one, and the extra dimensions cost only their own
// cheap metadata scan while nobody is looking (background prebake stays on
// the overworld — see `map-supervisor.ts`). "overworld" is the escape hatch
// for hosts that would rather not spend the disk or the processes at all.
export const MAP_DIMENSION_MODES = ["all", "overworld"] as const;
export type MapDimensionMode = (typeof MAP_DIMENSION_MODES)[number];
export const MAP_DIMENSION_MODE_DEFAULT: MapDimensionMode = "all";

export function coerceMapDimensionMode(value: unknown): MapDimensionMode {
  return value === "all" || value === "overworld"
    ? value
    : MAP_DIMENSION_MODE_DEFAULT;
}

// The dimensions the map should serve: what the operator asked for, narrowed
// to what the save actually has on disk. The overworld is always included —
// a world without one isn't a world — so the result is never empty, and it
// keeps Vantage's own order (overworld, nether, end) whatever order the
// caller discovered them in.
export function servedMapDimensions(
  mode: MapDimensionMode,
  available: readonly string[],
): MapDimensionDescriptor[] {
  if (mode === "overworld") return [OVERWORLD_DIMENSION];
  const present = new Set(available);
  return MAP_DIMENSIONS.filter(
    (dimension) =>
      dimension.kind === "overworld" ||
      present.has(dimension.cli) ||
      present.has(dimension.slug),
  );
}
