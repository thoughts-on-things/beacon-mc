"use client";

import * as React from "react";
import Link from "next/link";
import { Activity, CalendarDays, Moon, Sun, Sunrise, Sunset, Users } from "lucide-react";

import type { ActivityEvent } from "@beacon/shared/activity-service";
import type { PresencePlayer, ServerPresence } from "@beacon/shared/server-presence";
import type { WorldPulse } from "@beacon/shared/server-pulse";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  StatusDot,
  cn,
} from "@thoughts-on-things/beacon-ui";
import { usePoll } from "@/lib/use-poll";
import { formatRelativeTime } from "@/lib/activity-format";
import { formatDimension } from "@/lib/vitals-format";
import { MomentList } from "@/components/moment-list";
import { CardLink } from "@/components/ui/card-link";
import { PlayerAvatar } from "@/components/ui/player-avatar";

export type HomeTodayStats = { sessions: number; advancements: number; deaths: number };

type LiveSnapshot = {
  presence: ServerPresence;
  pulse: WorldPulse;
  activity: ActivityEvent[];
};

const POLL_MS = 10_000;
const RECENT_LIMIT = 6;

/**
 * Everything on home that moves: the stat strip, the live feed, and who's
 * around. Seeded from the server render, then refreshed from the one shared
 * /api/live snapshot (visibility-aware, so a backgrounded tab stops polling).
 */
export function HomeLiveBoard({
  initial,
  maxPlayers,
  today,
}: {
  initial: LiveSnapshot;
  maxPlayers: number | null;
  today: HomeTodayStats | null;
}) {
  const [live, setLive] = React.useState(initial);
  usePoll(async () => {
    try {
      const res = await fetch("/api/live", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<LiveSnapshot>;
      setLive((prev) => ({
        presence: data.presence ?? prev.presence,
        pulse: data.pulse ?? prev.pulse,
        activity: data.activity ?? prev.activity,
      }));
    } catch {
      /* transient: keep the last snapshot */
    }
  }, POLL_MS);

  const { presence, pulse, activity } = live;
  const online = presence.online;

  return (
    <div className="space-y-5">
      <StatStrip online={online} maxPlayers={maxPlayers} presenceUp={presence.source !== "unavailable"} pulse={pulse} today={today} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Live feed</CardTitle>
            <CardAction><CardLink href="/today">All activity</CardLink></CardAction>
          </CardHeader>
          <CardContent>
            {activity.length > 0 ? (
              <MomentList events={activity} />
            ) : (
              <EmptyState icon={<Activity />} title="Quiet so far" description="Joins, advancements, and deaths show up here as they happen." />
            )}
          </CardContent>
        </Card>
        <PlayersCard online={online} recent={presence.recent} />
      </div>
    </div>
  );
}

/** Skeleton the page streams while the first live snapshot is on its way. */
export function HomeLiveBoardSkeleton() {
  return (
    <div aria-hidden className="space-y-5">
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-border-strong bg-border-strong sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-start gap-3 bg-card px-4 py-3.5">
            <span className="size-9 shrink-0 rounded-block bg-muted/60" />
            <div className="flex-1 space-y-2 pt-0.5">
              <span className="block h-2.5 w-16 rounded-block bg-muted/60 animate-(--animate-pixel-shimmer)" />
              <span className="block h-5 w-24 rounded-block bg-muted/60 animate-(--animate-pixel-shimmer)" />
            </div>
          </div>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="h-64 rounded-lg border border-border bg-card" />
        <div className="h-64 rounded-lg border border-border bg-card" />
      </div>
    </div>
  );
}

function StatStrip({
  online,
  maxPlayers,
  presenceUp,
  pulse,
  today,
}: {
  online: PresencePlayer[];
  maxPlayers: number | null;
  presenceUp: boolean;
  pulse: WorldPulse;
  today: HomeTodayStats | null;
}) {
  const clock = worldClock(pulse);
  return (
    <section
      aria-label="Server at a glance"
      className={cn(
        "relative overflow-hidden rounded-lg border border-border-strong bg-border-strong shadow-(--shadow-block-md)",
        "before:pointer-events-none before:absolute before:inset-0 before:z-10 before:rounded-lg before:shadow-(--shadow-bevel)",
      )}
    >
      <dl className="grid grid-cols-1 gap-px sm:grid-cols-3">
        <Stat
          icon={<Users />}
          label="Online now"
          tone={online.length > 0 ? "primary" : undefined}
          value={
            <span className="inline-flex items-baseline gap-1">
              {presenceUp ? online.length : "–"}
              {maxPlayers != null && presenceUp ? <span className="text-base text-text-faint">/ {maxPlayers}</span> : null}
            </span>
          }
          hint={
            !presenceUp
              ? "Roster unavailable"
              : online.length === 0
                ? "Nobody's on. Be the first."
                : online.slice(0, 3).map((p) => p.mcUsername).join(", ") + (online.length > 3 ? ` +${online.length - 3}` : "")
          }
        />
        <Stat icon={clock.icon} label="In-game" value={clock.value} hint={clock.hint} />
        <Stat
          icon={<CalendarDays />}
          label="Today"
          value={today ? `${today.sessions} ${today.sessions === 1 ? "session" : "sessions"}` : "–"}
          hint={today ? `${today.advancements} advancements · ${today.deaths} deaths` : "Recap compiles as people play"}
        />
      </dl>
    </section>
  );
}

function Stat({
  icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  hint: string;
  tone?: "primary";
}) {
  return (
    <div className="flex items-start gap-3 bg-card px-4 py-3.5">
      <span
        aria-hidden
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm) [&_svg]:size-4",
          tone === "primary" ? "border-primary/45 bg-primary/12 text-primary" : "border-border-strong bg-muted/40 text-text-muted",
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <dt className="truncate font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-faint">{label}</dt>
        <dd className="mt-1 font-display text-xl leading-none text-foreground">{value}</dd>
        <dd className="mt-1.5 truncate text-xs text-text-muted">{hint}</dd>
      </div>
    </div>
  );
}

// Minecraft's clock: tick 0 is 06:00 and a day is 24000 ticks.
function worldClock(pulse: WorldPulse): { icon: React.ReactNode; value: string; hint: string } {
  if (pulse.sleeping) return { icon: <Moon />, value: "Asleep", hint: "The world wakes when someone joins" };
  if (pulse.dayTime == null) return { icon: <Sun />, value: "–", hint: "World clock unavailable" };
  const hour = (pulse.dayTime / 1000 + 6) % 24;
  const phase =
    hour >= 5 && hour < 7 ? { icon: <Sunrise />, label: "Sunrise" }
      : hour >= 7 && hour < 17.5 ? { icon: <Sun />, label: "Daytime" }
        : hour >= 17.5 && hour < 19 ? { icon: <Sunset />, label: "Sunset" }
          : { icon: <Moon />, label: "Night" };
  const hh = Math.floor(hour);
  const mm = Math.floor((hour - hh) * 60);
  const time = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  return {
    icon: phase.icon,
    value: pulse.dayNumber != null ? `Day ${pulse.dayNumber.toLocaleString("en-US")}` : phase.label,
    hint: `${phase.label} · ${time}`,
  };
}

function PlayersCard({ online, recent }: { online: PresencePlayer[]; recent: PresencePlayer[] }) {
  const onlineNames = new Set(online.map((p) => p.mcUsername.toLowerCase()));
  const away = recent.filter((p) => !onlineNames.has(p.mcUsername.toLowerCase())).slice(0, RECENT_LIMIT);
  return (
    // First on phones (who's around matters more than the full feed), the
    // right-hand rail from lg.
    <Card className="order-first min-w-0 lg:order-last">
      <CardHeader>
        <CardTitle>Players</CardTitle>
        <CardAction><CardLink href="/players">Everyone</CardLink></CardAction>
      </CardHeader>
      <CardContent className="space-y-5">
        <PlayerGroup label="Online" players={online} online empty="Nobody's in the world right now." />
        {away.length > 0 ? <PlayerGroup label="Recently seen" players={away} /> : null}
      </CardContent>
    </Card>
  );
}

function PlayerGroup({
  label,
  players,
  online = false,
  empty,
}: {
  label: string;
  players: PresencePlayer[];
  online?: boolean;
  empty?: string;
}) {
  return (
    <section>
      <h3 className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
        {label}{online && players.length > 0 ? ` · ${players.length}` : ""}
      </h3>
      {players.length === 0 ? (
        empty ? <p className="mt-2 text-sm text-text-muted">{empty}</p> : null
      ) : (
        <ul className="mt-2 flex flex-col gap-1">
          {players.map((p) => (
            <li key={p.mcUuid ?? p.mcUsername}>
              <Link
                href={`/players/${encodeURIComponent(p.mcUsername.toLowerCase())}`}
                className="-mx-2 flex items-center gap-3 rounded px-2 py-1.5 transition-colors duration-(--duration-fast) hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="relative">
                  <PlayerAvatar name={p.mcUsername} uuid={p.mcUuid} className="size-8" glyphClassName="text-sm" />
                  {online ? <StatusDot tone="online" size="sm" className="absolute -bottom-0.5 -right-0.5 ring-2 ring-card rounded-full" /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{p.mcUsername}</span>
                  <span className="block truncate text-xs text-text-muted">
                    {online
                      ? p.vitals ? formatDimension(p.vitals.dimension) : "In the world"
                      : formatRelativeTime(p.lastSeenAt)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
