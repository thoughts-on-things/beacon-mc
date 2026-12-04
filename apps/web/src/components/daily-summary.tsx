import Link from "next/link";
import {
  CalendarDays,
  Megaphone,
  Skull,
  Sparkles,
  Trophy,
} from "lucide-react";

import type {
  DailyNotableEvent,
  DailySummaryBundle,
  DailyTotals,
  PlayerSummary,
  WorldSummary,
} from "@/lib/summary";
import { isRecipeAdvancementKey } from "@beacon/shared/activity-service";
import { AdvancementChip } from "@/components/advancement-chip";
import { skinSrc } from "@/lib/avatar";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { PlayerFace } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

interface DailySummaryViewProps {
  bundle: DailySummaryBundle;
  archive: string[];
  latestDate: string | null;
}

export function DailySummaryView({
  bundle,
  archive,
  latestDate,
}: DailySummaryViewProps) {
  return (
    <div className="space-y-5">
      <ArchiveNav
        currentDate={bundle.date}
        dates={archive}
        latestDate={latestDate}
      />

      {bundle.world ? (
        <WorldRecapCard world={bundle.world} />
      ) : (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<CalendarDays aria-hidden />}
              title="No recap yet for this day"
              description="Summaries are compiled shortly after midnight UTC. If this is today, the recap will appear after the scheduler runs."
            />
          </CardContent>
        </Card>
      )}

      <PlayerSummariesGrid players={bundle.players} />
    </div>
  );
}

function ArchiveNav({
  currentDate,
  dates,
  latestDate,
}: {
  currentDate: string;
  dates: string[];
  latestDate: string | null;
}) {
  if (dates.length === 0) return null;
  return (
    <nav
      aria-label="Daily summary archive"
      className="no-scrollbar flex gap-2 overflow-x-auto rounded-block border border-border-strong bg-card/50 p-2 shadow-(--shadow-block-sm)"
    >
      {dates.map((date) => {
        const isActive = date === currentDate;
        const isLatest = date === latestDate;
        return (
          <Link
            key={date}
            href={isLatest ? "/today" : `/today/${date}`}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-block px-3 py-1.5 font-display text-xs font-medium transition-colors",
              "border",
              isActive
                ? "border-primary/45 bg-primary/15 text-accent-foreground shadow-(--shadow-block-sm)"
                : "border-transparent text-text-secondary hover:bg-secondary/40 hover:text-foreground",
            )}
          >
            <span className="tabular-nums">{formatShortDate(date)}</span>
            {isLatest ? (
              <Badge tone="primary" size="sm">
                Latest
              </Badge>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

function WorldRecapCard({ world }: { world: WorldSummary }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarDays className="size-4 text-text-faint" aria-hidden />
          World recap
        </CardTitle>
        <CardDescription>
          {formatLongDate(world.date)} &middot;{" "}
          {world.activePlayerCount === 0
            ? "Quiet day: no players logged activity."
            : `${world.activePlayerCount} active ${world.activePlayerCount === 1 ? "player" : "players"}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-block border border-border-strong bg-border-strong sm:grid-cols-4">
          <StatTile label="Sessions" value={world.totalSessions.toString()} />
          <StatTile
            label="Advancements"
            value={world.totalAdvancements.toString()}
          />
          <StatTile label="Deaths" value={world.totalDeaths.toString()} />
          <StatTile
            label="Broadcasts"
            value={world.totalBroadcasts.toString()}
          />
        </div>

        {world.topPlaytime.length > 0 || world.topAdvancements.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <TopList
              title="Top playtime"
              icon={<Trophy className="size-4 text-text-faint" aria-hidden />}
              empty="No tracked playtime today."
              items={world.topPlaytime.map((p) => ({
                username: p.mcUsername,
                usernameLower: p.mcUsernameLower,
                display: formatPlayTimeFromTicks(p.deltaTicks),
              }))}
            />
            <TopList
              title="Top advancements"
              icon={<Sparkles className="size-4 text-text-faint" aria-hidden />}
              empty="No advancements earned today."
              items={world.topAdvancements.map((p) => ({
                username: p.mcUsername,
                usernameLower: p.mcUsernameLower,
                display: p.count.toString(),
              }))}
            />
          </div>
        ) : null}

        <NotableFeed events={world.notableEvents} />
      </CardContent>
    </Card>
  );
}

function PlayerSummariesGrid({ players }: { players: PlayerSummary[] }) {
  if (players.length === 0) {
    return (
      <Card>
        <CardContent className="p-6">
          <EmptyState
            icon={<CalendarDays aria-hidden />}
            title="No player activity captured"
            description="Player recaps appear here once anyone joins, dies, or earns an advancement during the day."
          />
        </CardContent>
      </Card>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-2">
      {players.map((p) => (
        <PlayerSummaryCard key={p.mcUsernameLower} player={p} />
      ))}
    </div>
  );
}

function PlayerSummaryCard({ player }: { player: PlayerSummary }) {
  const avatarSeed = player.mcUuid ?? player.mcUsername;
  const avatarUrl = skinSrc(avatarSeed);
  const playDeltaTicks = player.deltas?.playTimeTicks ?? 0;
  // Belt-and-suspenders for summaries compiled before the recipe filter
  // landed: drop recipe unlocks at read time so old recaps read clean too.
  const advancements = player.events.advancementsEarned.filter(
    (a) => !isRecipeAdvancementKey(a.key),
  );
  return (
    <Card>
      <CardHeader className="p-4 pb-2.5 sm:p-5 sm:pb-3">
        <div className="flex items-center gap-3">
          <PlayerFace
            src={avatarUrl}
            size={40}
            className="pixelated size-10 rounded-block bg-secondary/60 ring-1 ring-border-strong shadow-(--shadow-block-sm)"
            alt=""
          />
          <div className="min-w-0 flex-1">
            <CardTitle>
              <Link
                href={`/players/${encodeURIComponent(player.mcUsernameLower)}`}
                className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {player.mcUsername}
              </Link>
            </CardTitle>
            <CardDescription>
              {playDeltaTicks > 0
                ? `+${formatPlayTimeFromTicks(playDeltaTicks)} today`
                : player.deltas
                  ? "No new playtime captured"
                  : "First day on record"}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0 sm:p-5 sm:pt-0">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-block border border-border-strong bg-border-strong sm:grid-cols-4">
          <DeltaTile
            label="Sessions"
            value={player.events.sessionsCount.toString()}
          />
          <DeltaTile
            label="Advancements"
            value={advancements.length.toString()}
          />
          <DeltaTile
            label="Deaths"
            value={player.events.deathsCount.toString()}
          />
          <DeltaTile
            label="Mob kills"
            value={formatDeltaCount(player.deltas?.mobKills)}
          />
        </div>

        {advancements.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {advancements.map((adv, idx) => (
              <AdvancementChip key={`${adv.key}-${idx}`} advancementKey={adv.key} />
            ))}
          </div>
        ) : null}

        {player.events.notableEvents.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm text-text-secondary">
            {player.events.notableEvents.map((event, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <Skull
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-destructive/80"
                />
                <span className="min-w-0">{describeNotable(event)}</span>
              </li>
            ))}
          </ul>
        ) : null}

        <TotalsFooter totals={player.totals} deltas={player.deltas} />
      </CardContent>
    </Card>
  );
}

function NotableFeed({ events }: { events: DailyNotableEvent[] }) {
  if (events.length === 0) return null;
  return (
    <div>
      <h3 className="mb-2 font-pixel text-2xs font-semibold uppercase tracking-[0.14em] text-text-faint">
        Notable events
      </h3>
      <ul className="flex flex-col">
        {events.map((event, idx) => (
          <li
            key={idx}
            className={cn(
              "flex items-start gap-3 px-1 py-2",
              idx > 0 && "border-t border-border/40",
            )}
          >
            <NotableIcon kind={event.kind} />
            <div className="min-w-0 flex-1">
              <div className="text-sm text-foreground">
                {describeNotable(event)}
              </div>
              <div className="mt-0.5 text-2xs text-text-faint tabular-nums">
                {formatTimeOfDay(event.ts)} UTC
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NotableIcon({ kind }: { kind: DailyNotableEvent["kind"] }) {
  if (kind === "broadcast") {
    return (
      <Badge tone="warning" size="sm" className="mt-0.5 shrink-0">
        <Megaphone aria-hidden /> broadcast
      </Badge>
    );
  }
  if (kind === "death") {
    return (
      <Badge tone="danger" size="sm" className="mt-0.5 shrink-0">
        <Skull aria-hidden /> death
      </Badge>
    );
  }
  return (
    <Badge tone="muted" size="sm" className="mt-0.5 shrink-0">
      {kind}
    </Badge>
  );
}

function TopList({
  title,
  icon,
  items,
  empty,
}: {
  title: string;
  icon: React.ReactNode;
  empty: string;
  items: Array<{ username: string; usernameLower: string; display: string }>;
}) {
  return (
    <div className="rounded-block border border-border-strong bg-muted/20 p-3 shadow-(--shadow-block-sm)">
      <div className="mb-2 flex items-center gap-2 font-pixel text-2xs font-semibold uppercase tracking-[0.14em] text-text-faint">
        {icon}
        {title}
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-text-faint">{empty}</p>
      ) : (
        <ol className="flex flex-col">
          {items.map((item, idx) => (
            <li
              key={item.usernameLower}
              className={cn(
                "flex items-center gap-2 py-1",
                idx > 0 && "border-t border-border/40",
              )}
            >
              <span className="w-5 text-center text-xs font-semibold tabular-nums text-text-faint">
                {idx + 1}
              </span>
              <Link
                href={`/players/${encodeURIComponent(item.usernameLower)}`}
                className="min-w-0 flex-1 truncate text-sm font-medium text-foreground hover:underline"
              >
                {item.username}
              </Link>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
                {item.display}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-card px-2.5 py-2.5 sm:px-3 sm:py-3">
      <div className="truncate font-pixel text-2xs font-semibold uppercase tracking-[0.06em] text-text-faint sm:tracking-[0.14em]">
        {label}
      </div>
      <div className="mt-1 truncate font-display text-base font-semibold text-foreground tabular-nums sm:text-lg">
        {value}
      </div>
    </div>
  );
}

function DeltaTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-card px-2.5 py-2">
      <div className="truncate font-pixel text-2xs font-semibold uppercase tracking-[0.08em] text-text-faint sm:tracking-[0.12em]">
        {label}
      </div>
      <div className="mt-0.5 truncate font-display text-sm font-semibold text-foreground tabular-nums">
        {value}
      </div>
    </div>
  );
}

function TotalsFooter({
  totals,
  deltas,
}: {
  totals: DailyTotals;
  deltas: DailyTotals | null;
}) {
  return (
    <div className="border-t border-border/40 pt-3 text-2xs text-text-faint">
      <span className="block font-pixel font-semibold uppercase tracking-[0.12em] sm:inline">
        Totals to date
      </span>
      <span className="mt-0.5 block tabular-nums sm:ml-2 sm:mt-0 sm:inline">
        {formatPlayTimeFromTicks(totals.playTimeTicks)} played &middot;{" "}
        {totals.deaths} deaths &middot; {totals.mobKills} kills &middot;{" "}
        {formatDistance(totals.distanceCm)} traveled
      </span>
      {!deltas ? (
        <span className="italic sm:ml-2">first day on record</span>
      ) : null}
    </div>
  );
}

function describeNotable(event: DailyNotableEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (event.kind === "broadcast") {
    return (
      (typeof payload.text === "string" && payload.text) || "Server broadcast"
    );
  }
  if (event.kind === "death") {
    if (typeof payload.text === "string") return payload.text;
    const name =
      typeof payload.mcUsername === "string"
        ? payload.mcUsername
        : "A player";
    const verb = typeof payload.verb === "string" ? payload.verb : "died";
    return `${name} ${verb}`;
  }
  return event.kind;
}

function formatPlayTimeFromTicks(ticks: number): string {
  // 20 ticks/sec. Render as `Xh Ym` for clarity. 0 → "0m".
  const seconds = Math.max(0, Math.round(ticks / 20));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours === 0 && minutes === 0) return seconds > 0 ? "<1m" : "0m";
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

function formatDeltaCount(n: number | undefined): string {
  if (n === undefined || n === null) return "—";
  return n.toString();
}

function formatDistance(cm: number): string {
  if (cm <= 0) return "0 m";
  const meters = cm / 100;
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function formatShortDate(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  return d.toLocaleDateString(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

function formatLongDate(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  return d.toLocaleDateString(undefined, {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatTimeOfDay(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString(undefined, {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
