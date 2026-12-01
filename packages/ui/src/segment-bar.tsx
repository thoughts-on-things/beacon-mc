import { cn } from "./cn";

type SegmentTone = "health" | "hunger" | "xp";

// Each tone's full / half / empty pip colour. Empty pips dim the same hue
// so a bar reads as one colour. mc-redstone / mc-dirt / mc-xp match the
// prototype's hearts / drumsticks / experience palette.
const PIP: Record<SegmentTone, { full: string; half: string; empty: string }> =
  {
    health: {
      full: "bg-mc-redstone",
      half: "bg-mc-redstone/45",
      empty: "bg-mc-redstone/15",
    },
    hunger: {
      full: "bg-mc-dirt",
      half: "bg-mc-dirt/45",
      empty: "bg-mc-dirt/15",
    },
    xp: {
      full: "bg-mc-xp",
      half: "bg-mc-xp/45",
      empty: "bg-mc-xp/15",
    },
  };

interface SegmentBarProps {
  /** Current amount on a 0–`max` scale. */
  value: number;
  /** Full-scale amount: `20` for health/hunger, `1` for an XP fraction. */
  max?: number;
  /** Pip count. Health/hunger use 10 (one per two HP); XP uses more. */
  segments?: number;
  tone: SegmentTone;
  /** Hover tooltip: the bar itself is decorative (`aria-hidden`). */
  title?: string;
  className?: string;
}

export function SegmentBar({
  value,
  max = 20,
  segments = 10,
  tone,
  title,
  className,
}: SegmentBarProps) {
  const pip = PIP[tone];
  const exact = Math.max(0, Math.min(1, value / max)) * segments;
  const full = Math.floor(exact);
  const frac = exact - full;
  return (
    <div
      data-slot="segment-bar"
      title={title}
      className={cn("flex items-center gap-px", className)}
      aria-hidden
    >
      {Array.from({ length: segments }, (_, i) => {
        const state =
          i < full || (i === full && frac >= 0.75)
            ? pip.full
            : i === full && frac >= 0.25
              ? pip.half
              : pip.empty;
        return (
          <span
            key={i}
            className={cn(
              "size-[7px] rounded-[1px] transition-colors duration-(--duration-base)",
              "ease-(--ease-emphasized) motion-reduce:transition-none",
              state,
            )}
          />
        );
      })}
    </div>
  );
}
