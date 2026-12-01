// Presentation for biomes, derived entirely from the biome's resource id —
// no hand-maintained per-biome table (so modded/unknown biomes still get a
// sensible name, colour and wiki link).
//
//   - displayName: the id, namespace-stripped and title-cased.
//   - wikiUrl: the canonical minecraft.wiki page for that name.
//   - colour: a tint chosen from keywords in the id (oceans blue, deserts
//     sandy, forests green, …) with a small per-id hue jitter so sibling
//     biomes stay visually distinct. Keyword heuristics over a lookup table
//     mean a brand-new biome still lands in the right colour family.

export type Rgb = [number, number, number];

export function biomeLocalId(id: string): string {
  const colon = id.indexOf(":");
  return (colon === -1 ? id : id.slice(colon + 1)).toLowerCase();
}

export function biomeDisplayName(id: string): string {
  return biomeLocalId(id)
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function biomeWikiUrl(id: string): string {
  const title = biomeDisplayName(id).replace(/ /g, "_");
  return `https://minecraft.wiki/w/${encodeURIComponent(title)}`;
}

// Hue/saturation/lightness family for a keyword group. Lightness and a touch
// of hue are nudged per-biome by a hash so neighbours don't blur together.
interface ColorFamily {
  h: number;
  s: number;
  l: number;
}

const FAMILIES: Array<{ test: RegExp; family: ColorFamily }> = [
  { test: /nether|crimson|soul|basalt_delta/, family: { h: 5, s: 60, l: 38 } },
  { test: /warped/, family: { h: 175, s: 55, l: 38 } },
  { test: /end|void/, family: { h: 280, s: 30, l: 80 } },
  { test: /mushroom/, family: { h: 295, s: 35, l: 62 } },
  { test: /ocean|river/, family: { h: 210, s: 55, l: 45 } },
  { test: /frozen|snow|ice|icy|grove/, family: { h: 195, s: 25, l: 82 } },
  { test: /cold/, family: { h: 200, s: 30, l: 60 } },
  { test: /swamp|mangrove/, family: { h: 80, s: 35, l: 35 } },
  { test: /jungle|bamboo/, family: { h: 110, s: 60, l: 42 } },
  { test: /desert|badlands|mesa|dune/, family: { h: 38, s: 60, l: 60 } },
  { test: /savanna/, family: { h: 55, s: 45, l: 55 } },
  { test: /beach|shore|stony_shore/, family: { h: 48, s: 40, l: 70 } },
  { test: /peak|mountain|hill|windswept|slope|stony|gravel/, family: { h: 30, s: 8, l: 62 } },
  { test: /dark|deep_dark|dripstone|cave|lush/, family: { h: 265, s: 18, l: 38 } },
  { test: /taiga|forest|birch|wooded|grove|flower|meadow|cherry/, family: { h: 100, s: 45, l: 45 } },
  { test: /plains|sunflower|field/, family: { h: 88, s: 50, l: 55 } },
];

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function biomeColor(id: string): Rgb {
  const local = biomeLocalId(id);
  const match = FAMILIES.find((f) => f.test.test(local));
  const base = match?.family ?? { h: hashString(local) % 360, s: 45, l: 55 };
  // Deterministic ±jitter keyed on the id so sibling biomes diverge a little.
  const hash = hashString(local);
  const h = (base.h + (((hash >> 3) % 24) - 12) + 360) % 360;
  const l = clamp(base.l + (((hash >> 9) % 16) - 8), 20, 88);
  return hslToRgb(h, base.s, l);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const sN = s / 100;
  const lN = l / 100;
  const c = (1 - Math.abs(2 * lN - 1)) * sN;
  const hP = h / 60;
  const x = c * (1 - Math.abs((hP % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hP < 1) [r, g, b] = [c, x, 0];
  else if (hP < 2) [r, g, b] = [x, c, 0];
  else if (hP < 3) [r, g, b] = [0, c, x];
  else if (hP < 4) [r, g, b] = [0, x, c];
  else if (hP < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = lN - c / 2;
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}
