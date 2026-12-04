import { cn } from "@thoughts-on-things/beacon-ui";

// Top-three ranks get a medal-tinted chip — gold, silver (stone), bronze
// (dirt) from the MC palette. Lower ranks render a plain numeral. Shared by
// the leaderboards page and the home hall-of-fame card so ranks read the
// same everywhere.
const MEDAL_CLASS: Record<number, string> = {
  1: "border-mc-gold/55 bg-mc-gold/15 text-mc-gold",
  2: "border-mc-stone/55 bg-mc-stone/15 text-text-secondary",
  3: "border-mc-dirt/60 bg-mc-dirt/20 text-mc-dirt",
};

export function RankChip({
  rank,
  size = "md",
  className,
}: {
  rank: number;
  size?: "sm" | "md";
  className?: string;
}) {
  const medal = MEDAL_CLASS[rank];
  const box = size === "sm" ? "size-5 text-xs" : "size-6 text-sm";
  if (!medal) {
    return (
      <span
        className={cn(
          "shrink-0 text-center font-display font-semibold tabular-nums text-text-faint",
          size === "sm" ? "w-5 text-xs" : "w-6 text-sm",
          className,
        )}
      >
        {rank}
      </span>
    );
  }
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-block border font-display font-semibold tabular-nums shadow-(--shadow-block-sm)",
        box,
        medal,
        className,
      )}
    >
      {rank}
    </span>
  );
}
