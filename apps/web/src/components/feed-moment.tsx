"use client";

import Link from "next/link";
import { LogIn, LogOut, Megaphone, Skull } from "lucide-react";

import { cn, PlayerFace } from "@thoughts-on-things/beacon-ui";
import { McIcon } from "@/components/ui/mc-icon";
import { AdvancementChip } from "@/components/advancement-chip";
import { skinSrc } from "@/lib/avatar";
import { formatRelativeTime } from "@/lib/activity-format";
import type { MilestoneTier } from "@/lib/advancement-catalog";
import type {
  FeedActor,
  FeedAdvancement,
  FeedMoment as Moment,
} from "@/lib/activity-moments";

// Renders one feed "moment" (see activity-moments.ts). The visual weight is
// the whole point: a milestone gets a tinted wash, the real item texture, and
// a gold/diamond accent; routine progression and comings-and-goings stay
// quiet one-liners so the eye lands on what matters.

const TIER: Record<
  MilestoneTier,
  { slot: string; title: string; wash: string; rail: string; glow: boolean }
> = {
  legendary: {
    slot: "border-mc-gold/55 bg-mc-gold/15",
    title: "text-mc-gold",
    wash: "bg-mc-gold/[0.07]",
    rail: "border-l-mc-gold",
    glow: true,
  },
  epic: {
    slot: "border-mc-diamond/55 bg-mc-diamond/15",
    title: "text-mc-diamond",
    wash: "bg-mc-diamond/[0.06]",
    rail: "border-l-mc-diamond",
    glow: false,
  },
  notable: {
    slot: "border-primary/45 bg-primary/12",
    title: "text-accent-foreground",
    wash: "bg-primary/[0.05]",
    rail: "border-l-primary",
    glow: false,
  },
};

function profileHref(actor: FeedActor): string {
  return `/players/${encodeURIComponent(actor.mcUsernameLower)}`;
}

function Head({ actor, size = 28 }: { actor: FeedActor; size?: number }) {
  return (
    <PlayerFace
      src={skinSrc(actor.mcUuid ?? actor.mcUsername)}
      size={size}
      className="pixelated shrink-0 rounded-block bg-secondary/60 ring-1 ring-border-strong"
      alt=""
    />
  );
}

function ActorName({ actor }: { actor: FeedActor }) {
  // Unattributed actors ("A player") have no profile to link to.
  if (!actor.mcUsernameLower) {
    return <span className="font-medium text-foreground">{actor.mcUsername}</span>;
  }
  return (
    <Link
      href={profileHref(actor)}
      className="font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-[1px]"
    >
      {actor.mcUsername}
    </Link>
  );
}

function Time({ ts }: { ts: string }) {
  return (
    <time
      dateTime={new Date(ts).toISOString()}
      className="mt-0.5 shrink-0 font-display text-2xs tabular-nums text-text-faint"
    >
      {formatRelativeTime(ts)}
    </time>
  );
}

function AdvChips({ items, max = 4 }: { items: FeedAdvancement[]; max?: number }) {
  if (items.length === 0) return null;
  const shown = items.slice(0, max);
  const extra = items.length - shown.length;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {shown.map((a, i) => (
        <AdvancementChip key={`${a.key}-${i}`} advancementKey={a.key} />
      ))}
      {extra > 0 ? (
        <span className="inline-flex items-center rounded-block border border-border-strong bg-secondary/40 px-1.5 py-0.5 text-2xs text-text-faint">
          +{extra} more
        </span>
      ) : null}
    </div>
  );
}

// Shared row scaffold: hairline divider + optional left rail + wash.
function Row({
  children,
  rail,
  wash,
  divider,
  glow,
}: {
  children: React.ReactNode;
  rail?: string;
  wash?: string;
  divider: boolean;
  glow?: boolean;
}) {
  return (
    <li className={cn(divider && "border-t border-border/40")}>
      <div
        className={cn(
          "flex items-start gap-3 rounded-block border-l-2 px-2.5 py-2.5",
          rail ?? "border-l-transparent",
          wash,
          glow && "shadow-[inset_0_0_28px_-12px_color-mix(in_oklab,var(--color-mc-gold)_60%,transparent)]",
        )}
      >
        {children}
      </div>
    </li>
  );
}

export function FeedMoment({
  moment,
  divider = false,
}: {
  moment: Moment;
  divider?: boolean;
}) {
  switch (moment.kind) {
    case "milestone": {
      const tier = TIER[moment.headline.milestone?.tier ?? "notable"];
      return (
        <Row rail={tier.rail} wash={tier.wash} glow={tier.glow} divider={divider}>
          {/* Item texture in a bevelled slot — the celebratory anchor. It pops
              in once on mount (guarded by prefers-reduced-motion) so a fresh
              milestone landing in the live feed feels earned. */}
          <span
            className={cn(
              "grid size-11 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm) animate-(--animate-block-pop)",
              tier.slot,
            )}
          >
            {moment.headline.milestone ? (
              <McIcon name={moment.headline.milestone.icon} size={26} className="pixelated" />
            ) : null}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Head actor={moment.actor} size={18} />
              <span className="min-w-0 truncate text-xs text-text-faint">
                <ActorName actor={moment.actor} /> earned an advancement
              </span>
            </div>
            <p className={cn("mt-0.5 font-display text-base font-semibold", tier.title)}>
              {moment.headline.label}
            </p>
            {moment.others.length > 0 ? <AdvChips items={moment.others} /> : null}
          </div>
          <Time ts={moment.ts} />
        </Row>
      );
    }

    case "advancements": {
      const n = moment.items.length;
      return (
        <Row divider={divider}>
          <span className="relative mt-0.5 shrink-0">
            <Head actor={moment.actor} size={28} />
            <span className="absolute -bottom-1 -right-1 grid size-4 place-items-center rounded-block border border-primary/40 bg-primary/15 text-accent-foreground ring-2 ring-card">
              <McIcon name="experience-bottle" size={10} className="pixelated" />
            </span>
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-snug text-foreground">
              <ActorName actor={moment.actor} />{" "}
              <span className="text-text-secondary">
                earned {n === 1 ? "an advancement" : `${n} advancements`}
              </span>
            </p>
            <AdvChips items={moment.items} />
          </div>
          <Time ts={moment.ts} />
        </Row>
      );
    }

    case "death": {
      return (
        <Row divider={divider}>
          <span className="relative mt-0.5 shrink-0">
            <Head actor={moment.actor} size={28} />
            <span className="absolute -bottom-1 -right-1 grid size-4 place-items-center rounded-block border border-destructive/45 bg-destructive/15 text-destructive ring-2 ring-card">
              <Skull aria-hidden className="size-2.5" />
            </span>
          </span>
          <p className="min-w-0 flex-1 text-sm leading-snug text-text-secondary">
            {moment.text}
          </p>
          <Time ts={moment.ts} />
        </Row>
      );
    }

    case "arrival": {
      return (
        <Row rail="border-l-success/60" wash="bg-success/[0.04]" divider={divider}>
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-block border border-success/40 bg-success/12 text-accent-foreground shadow-(--shadow-block-sm)">
            <LogIn aria-hidden className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-snug text-foreground">
              <ActorList actors={moment.actors} />{" "}
              <span className="text-text-secondary">
                {moment.actors.length === 1 ? "joined" : "are on the server"}
              </span>
            </p>
          </div>
          <Time ts={moment.ts} />
        </Row>
      );
    }

    case "departure": {
      const n = moment.actors.length;
      return (
        <Row divider={divider}>
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-block border border-border-strong bg-muted/40 text-text-faint">
            <LogOut aria-hidden className="size-3.5" />
          </span>
          <p className="min-w-0 flex-1 text-sm leading-snug text-text-faint">
            {n === 1 ? (
              <>
                <ActorName actor={moment.actors[0]!} /> left
              </>
            ) : (
              `${n} players left`
            )}
          </p>
          <Time ts={moment.ts} />
        </Row>
      );
    }

    case "broadcast": {
      return (
        <Row rail="border-l-mc-gold/70" wash="bg-mc-gold/[0.05]" divider={divider}>
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-block border border-mc-gold/45 bg-mc-gold/12 text-mc-gold shadow-(--shadow-block-sm)">
            <Megaphone aria-hidden className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <span className="font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-mc-gold">
              Server
            </span>
            <p className="mt-0.5 text-sm leading-snug text-foreground">{moment.text}</p>
          </div>
          <Time ts={moment.ts} />
        </Row>
      );
    }
  }
}

// "Alex", "Alex & Sam", "Alex, Sam & 2 others"
function ActorList({ actors }: { actors: FeedActor[] }) {
  if (actors.length === 1) return <ActorName actor={actors[0]!} />;
  if (actors.length === 2) {
    return (
      <>
        <ActorName actor={actors[0]!} /> &amp; <ActorName actor={actors[1]!} />
      </>
    );
  }
  const rest = actors.length - 2;
  return (
    <>
      <ActorName actor={actors[0]!} />, <ActorName actor={actors[1]!} /> &amp; {rest}{" "}
      {rest === 1 ? "other" : "others"}
    </>
  );
}
