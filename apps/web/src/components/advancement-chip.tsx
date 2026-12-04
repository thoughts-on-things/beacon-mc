import { cn } from "@thoughts-on-things/beacon-ui";
import { McIcon } from "@/components/ui/mc-icon";
import {
  advancementLabel,
  lookupMilestone,
  type MilestoneTier,
} from "@/lib/advancement-catalog";

// One advancement, rendered as a chip. Milestones carry their item texture and
// a tier-coloured surface (gold / diamond / green); routine advancements get a
// quiet neutral chip. Server-safe (no client hooks) so the daily recap and
// player profile render it directly, and the live feed reuses it too.

const TIER_CHIP: Record<MilestoneTier, string> = {
  legendary:
    "border-mc-gold/45 bg-mc-gold/12 text-mc-gold",
  epic: "border-mc-diamond/45 bg-mc-diamond/12 text-mc-diamond",
  notable:
    "border-primary/40 bg-primary/12 text-accent-foreground",
};

export function AdvancementChip({
  advancementKey,
  className,
}: {
  advancementKey: string;
  className?: string;
}) {
  const milestone = lookupMilestone(advancementKey);
  return (
    <span
      title={advancementKey}
      className={cn(
        "inline-flex items-center gap-1 rounded-block border px-1.5 py-0.5 text-2xs",
        milestone
          ? TIER_CHIP[milestone.tier]
          : "border-border-strong bg-secondary/40 text-text-secondary",
        className,
      )}
    >
      {milestone ? (
        <McIcon name={milestone.icon} size={12} className="pixelated" />
      ) : null}
      {advancementLabel(advancementKey)}
    </span>
  );
}
