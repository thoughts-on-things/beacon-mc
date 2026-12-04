import { cn } from "@thoughts-on-things/beacon-ui";

// Minecraft icon artwork, vendored as static PNGs under
// `apps/web/public/mc-icons/` by the `mc-icons` skill. See that folder's
// `manifest.json` for per-icon provenance. Lucide still covers generic UI
// chrome; these cover game concepts (deaths, advancements, leaderboard
// categories).
export type McIconName =
  | "creeper-head"
  | "experience-bottle"
  | "clock"
  | "diamond-sword"
  | "compass"
  | "diamond-pickaxe"
  // waypoint categories.
  | "oak-sign"
  | "red-bed"
  | "crafting-table"
  | "wheat"
  | "obsidian"
  | "bricks"
  | "tnt"
  | "respawn-anchor"
  | "chest"
  // milestone advancements (see advancement-catalog.ts).
  | "diamond"
  | "netherite-ingot"
  | "elytra"
  | "beacon"
  | "nether-star"
  | "dragon-egg"
  | "enchanted-golden-apple"
  | "ender-eye"
  | "enchanting-table"
  | "totem-of-undying"
  | "iron-pickaxe"
  | "map"
  | "cake";

export function McIcon({
  name,
  size = 20,
  className,
}: {
  name: McIconName;
  size?: number;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/mc-icons/${name}.png`}
      alt=""
      width={size}
      height={size}
      aria-hidden
      loading="lazy"
      decoding="async"
      draggable={false}
      className={cn("shrink-0", className)}
    />
  );
}
