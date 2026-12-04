import Link from "next/link";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Compass,
  Flag,
  Footprints,
  Gem,
  MapPinned,
  Pickaxe,
  Skull,
  Sparkles,
  Swords,
  Trophy,
  Users,
} from "lucide-react";

import { formatDistance, formatPlaytime } from "@beacon/shared/leaderboard-service";
import type { ChroniclePlayer, DailyNotableEvent } from "@/lib/summary";
import type { ChroniclePageData } from "@/lib/chronicle";
import { skinSrc } from "@/lib/avatar";
import { AdvancementChip } from "@/components/advancement-chip";
import { ChronicleMapImage, ShareChronicleButton } from "@/components/chronicle-client";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  PlayerFace,
  cn,
} from "@thoughts-on-things/beacon-ui";

export function WorldChronicle({ data }: { data: ChroniclePageData }) {
  const { chronicle } = data;
  const topPlayer = chronicle.players[0] ?? null;
  const discoveries = chronicle.players
    .flatMap((player) =>
      player.advancements.map((advancement) => ({ player, advancement })),
    )
    .sort((a, b) => b.advancement.ts.localeCompare(a.advancement.ts));
  const totals = chronicle.players.reduce(
    (sum, player) => ({
      playtime: sum.playtime + player.deltas.playTimeTicks,
      distance: sum.distance + player.deltas.distanceCm,
      blocks: sum.blocks + player.deltas.blocksMined,
      kills: sum.kills + player.deltas.mobKills,
    }),
    { playtime: 0, distance: 0, blocks: 0, kills: 0 },
  );
  const worldDay = worldDayNumber(data.world?.startedAt ?? null, chronicle.weekEnd);

  return (
    <div className="space-y-5 sm:space-y-8">
      <section className="group relative min-h-88 overflow-hidden sm:min-h-120 rounded-lg border border-border-strong bg-card shadow-(--shadow-window) motion-safe:animate-(--animate-fade-in-scale)">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_76%_18%,var(--color-accent),transparent_40%),linear-gradient(135deg,var(--color-muted),var(--color-card))]" />
        <div className="absolute inset-y-0 right-0 w-full opacity-45 transition duration-(--duration-slower) ease-(--ease-emphasized) group-hover:scale-[1.015] group-hover:opacity-55 sm:w-2/3">
          <ChronicleMapImage className="[mask-image:linear-gradient(to_right,transparent,black_32%)]" />
        </div>
        <div className="absolute inset-0 bg-[linear-gradient(90deg,var(--color-card)_0%,var(--color-card)_46%,transparent_82%)]" />
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />
        <div className="relative flex min-h-88 max-w-3xl flex-col justify-between p-5 sm:min-h-120 sm:p-10 lg:p-12">
          <div>
            <div className="inline-flex items-center gap-2 rounded-block border border-primary/40 bg-primary/10 px-2.5 py-1 font-pixel text-2xs uppercase tracking-[0.14em] text-accent-foreground shadow-(--shadow-block-sm) motion-safe:animate-(--animate-block-pop)">
              <Sparkles className="size-3 text-primary" aria-hidden />
              Edition {formatShortDate(chronicle.weekStart)} · {chronicle.daysRecorded}/7 days remembered
            </div>
            <h2 className="mt-5 max-w-2xl font-display text-3xl font-extrabold leading-[0.98] tracking-tight text-balance text-foreground motion-safe:animate-(--animate-slide-up) sm:mt-7 sm:text-5xl lg:text-6xl">
              {chronicleHeadline(chronicle.activePlayerCount, chronicle.totalAdvancements)}
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-text-secondary motion-safe:animate-(--animate-slide-up) sm:mt-5 sm:text-lg">
              {chronicleNarrative({
                topPlayer,
                discoveries: discoveries.length,
                deaths: chronicle.totalDeaths,
                waypoints: data.newWaypoints.length,
              })}
            </p>
          </div>
          <div className="mt-6 flex flex-wrap items-end justify-between gap-4 border-t border-border-strong/70 pt-4 sm:mt-10 sm:gap-5 sm:pt-5">
            <div>
              <p className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
                {data.world?.name ?? "Our world"}
              </p>
              <p className="mt-1 font-display text-base font-bold text-foreground sm:text-lg">
                {formatWeekRange(chronicle.weekStart, chronicle.weekEnd)}
                {worldDay ? ` · world day ${worldDay}` : ""}
              </p>
            </div>
            <ShareChronicleButton weekStart={chronicle.weekStart} />
          </div>
        </div>
      </section>

      <ChronicleWeekNav
        current={chronicle.weekStart}
        archive={data.archive}
        latest={data.latestWeek}
      />

      <ChronicleStats
        players={chronicle.activePlayerCount}
        sessions={chronicle.totalSessions}
        playtime={totals.playtime}
        distance={totals.distance}
        advancements={chronicle.totalAdvancements}
        deaths={chronicle.totalDeaths}
      />

      {chronicle.activePlayerCount === 0 ? (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<CalendarDays aria-hidden />}
              title="This page is waiting for a story"
              description="The Chronicle fills itself as people play. Sessions, discoveries, close calls, and landmarks from this week will gather here."
            />
          </CardContent>
        </Card>
      ) : (
        <section className="space-y-5">
          <div className="max-w-2xl">
            <p className="font-pixel text-2xs uppercase tracking-[0.14em] text-primary">Stories from this week</p>
            <h3 className="mt-2 font-display text-xl font-extrabold text-foreground sm:text-3xl">The moments behind the numbers</h3>
            <p className="mt-2 text-sm leading-relaxed text-text-muted sm:text-base">A living record of who showed up, what changed, and which stories are already becoming server lore.</p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.65fr)]">
          <div className="space-y-3 sm:space-y-5">
            <PartyCard players={chronicle.players} />
            <DiscoveriesCard discoveries={discoveries} />
            <MomentsCard events={chronicle.notableEvents} />
          </div>
          <div className="space-y-3 sm:space-y-5">
            <MilestonesCard
              worldDay={worldDay}
              totalWaypoints={data.totalPublicWaypoints}
              newWaypoints={data.newWaypoints.length}
              blocks={totals.blocks}
              kills={totals.kills}
              topPlayer={topPlayer}
            />
            <LandmarksCard waypoints={data.newWaypoints} />
          </div>
          </div>
        </section>
      )}
    </div>
  );
}

function ChronicleWeekNav({
  current,
  archive,
  latest,
}: {
  current: string;
  archive: string[];
  latest: string;
}) {
  const index = archive.indexOf(current);
  const newer = index > 0 ? archive[index - 1] : null;
  const older = index >= 0 ? archive[index + 1] : null;
  return (
    <nav
      aria-label="Chronicle archive"
      className="flex items-center justify-between gap-3 border-y border-border px-1 py-2"
    >
      {older ? (
        <Link
          href={`/chronicle/${older}`}
          className="inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-sm font-semibold text-text-muted transition-colors hover:bg-surface hover:text-foreground"
        >
          <ChevronLeft className="size-4" aria-hidden /> Older
        </Link>
      ) : (
        <span />
      )}
      <div className="text-center">
        <p className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
          {current === latest ? "Latest edition" : "From the archive"}
        </p>
        <p className="mt-1 font-display text-base font-bold text-foreground">
          Week of {formatShortDate(current)}
        </p>
      </div>
      {newer ? (
        <Link
          href={newer === latest ? "/chronicle" : `/chronicle/${newer}`}
          className="inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-sm font-semibold text-text-muted transition-colors hover:bg-surface hover:text-foreground"
        >
          Newer <ChevronRight className="size-4" aria-hidden />
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

function ChronicleStats(props: {
  players: number;
  sessions: number;
  playtime: number;
  distance: number;
  advancements: number;
  deaths: number;
}) {
  const items = [
    { icon: Users, label: "Players", value: props.players.toString() },
    { icon: Flag, label: "Sessions", value: props.sessions.toString() },
    { icon: Clock3, label: "Together", value: formatPlaytime(props.playtime) },
    { icon: Footprints, label: "Traveled", value: formatDistance(props.distance) },
    { icon: Sparkles, label: "Discoveries", value: props.advancements.toString() },
    { icon: Skull, label: "Close calls", value: props.deaths.toString() },
  ];
  return (
    <section className="relative overflow-hidden rounded-lg border border-border-strong bg-border-strong shadow-(--shadow-block-md) before:pointer-events-none before:absolute before:inset-0 before:z-10 before:rounded-lg before:shadow-(--shadow-bevel)">
      <div className="grid grid-cols-2 gap-px sm:grid-cols-3">
        {items.map((item) => (
          <div key={item.label} className="flex min-w-0 items-center gap-2.5 bg-card px-3 py-2.5 sm:gap-3 sm:px-3.5 sm:py-3.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-block border border-primary/25 bg-primary/10 text-primary shadow-(--shadow-bevel) sm:size-9">
              <item.icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="truncate font-pixel text-2xs uppercase tracking-[0.08em] text-text-faint sm:tracking-[0.12em]">
                {item.label}
              </p>
              <p className="truncate font-display text-base font-extrabold tabular-nums text-foreground sm:text-lg">
                {item.value}
              </p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function PartyCard({ players }: { players: ChroniclePlayer[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Users className="size-4 text-primary" aria-hidden /> The party
        </CardTitle>
        <CardDescription>The people who made this edition possible.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-border-strong bg-border-strong md:grid-cols-2">
          {players.map((player, index) => (
            <Link
              key={player.mcUsernameLower}
              href={`/players/${encodeURIComponent(player.mcUsernameLower)}`}
              className="group flex items-center gap-3 bg-card p-3 transition-colors duration-(--duration-fast) hover:bg-surface sm:p-3.5"
            >
              <PlayerFace
                src={skinSrc(player.mcUuid ?? player.mcUsername)}
                size={44}
                className="pixelated size-10 shrink-0 rounded-block sm:size-11 bg-secondary/60 ring-1 ring-border-strong"
                alt=""
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate font-display text-base font-bold text-foreground">
                    {player.mcUsername}
                  </p>
                  {index === 0 ? <Badge tone="gold" size="sm">MVP</Badge> : null}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  {formatPlaytime(player.deltas.playTimeTicks)} · {player.activeDays} active {player.activeDays === 1 ? "day" : "days"}
                </p>
              </div>
              <div className="text-right">
                <p className="font-display text-lg font-extrabold tabular-nums text-foreground">
                  {player.advancements.length}
                </p>
                <p className="font-pixel text-2xs uppercase tracking-[0.1em] text-text-faint">finds</p>
              </div>
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function DiscoveriesCard({
  discoveries,
}: {
  discoveries: Array<{ player: ChroniclePlayer; advancement: { key: string; ts: string } }>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Gem className="size-4 text-mc-diamond" aria-hidden /> New discoveries
        </CardTitle>
        <CardDescription>New skills, strange places, and hard-won firsts.</CardDescription>
      </CardHeader>
      <CardContent>
        {discoveries.length === 0 ? (
          <p className="text-sm text-text-faint">No new advancements were recorded this week.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {discoveries.slice(0, 18).map(({ player, advancement }) => (
              <div
                key={`${player.mcUsernameLower}-${advancement.key}-${advancement.ts}`}
                className="flex items-center gap-2 rounded-block border border-border bg-muted/30 p-1.5 pr-2.5 transition-colors duration-(--duration-fast) hover:border-primary/30 hover:bg-primary/5"
              >
                <AdvancementChip advancementKey={advancement.key} />
                <span className="text-xs text-text-faint">{player.mcUsername}</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function MomentsCard({ events }: { events: DailyNotableEvent[] }) {
  if (events.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Swords className="size-4 text-mc-redstone" aria-hidden /> Moments worth keeping
        </CardTitle>
        <CardDescription>The triumphs and disasters people will still mention next week.</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="relative ml-2 border-l border-border-strong pl-5">
          {events.slice(0, 10).map((event, index) => (
            <li key={`${event.ts}-${index}`} className={cn("relative py-3", index === 0 && "pt-0")}>
              <span className="absolute -left-[1.55rem] top-4 size-2 rounded-full border border-card bg-primary ring-4 ring-card" />
              <p className="text-sm font-medium text-foreground">{describeNotable(event)}</p>
              <p className="mt-1 font-mono text-2xs text-text-faint">{formatMomentTime(event.ts)}</p>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function MilestonesCard(props: {
  worldDay: number | null;
  totalWaypoints: number;
  newWaypoints: number;
  blocks: number;
  kills: number;
  topPlayer: ChroniclePlayer | null;
}) {
  const milestones = [
    props.worldDay
      ? { icon: CalendarDays, label: `World day ${props.worldDay}`, detail: "and still growing" }
      : null,
    { icon: MapPinned, label: `${props.totalWaypoints} landmarks`, detail: props.newWaypoints ? `+${props.newWaypoints} this week` : "mapped together" },
    { icon: Pickaxe, label: `${props.blocks.toLocaleString()} blocks mined`, detail: "this week's footprint" },
    { icon: Swords, label: `${props.kills.toLocaleString()} mobs defeated`, detail: "the world fought back" },
  ].filter(Boolean) as Array<{ icon: typeof CalendarDays; label: string; detail: string }>;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Trophy className="size-4 text-mc-gold" aria-hidden /> Milestones
        </CardTitle>
        <CardDescription>Small numbers that became part of the world&apos;s history.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {milestones.map((milestone) => (
          <div key={milestone.label} className="flex items-center gap-3 rounded-block border border-border bg-muted/20 p-3">
            <span className="grid size-9 place-items-center rounded-block border border-mc-gold/30 bg-mc-gold/10 text-mc-gold">
              <milestone.icon className="size-4" aria-hidden />
            </span>
            <div>
              <p className="font-display text-sm font-bold text-foreground">{milestone.label}</p>
              <p className="text-xs text-text-faint">{milestone.detail}</p>
            </div>
          </div>
        ))}
        {props.topPlayer ? (
          <p className="px-1 pt-2 text-xs leading-relaxed text-text-muted">
            <strong className="text-foreground">{props.topPlayer.mcUsername}</strong> spent the most time in-world this edition: {formatPlaytime(props.topPlayer.deltas.playTimeTicks)}.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function LandmarksCard({ waypoints }: { waypoints: ChroniclePageData["newWaypoints"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Compass className="size-4 text-mc-grass" aria-hidden /> Places made permanent
        </CardTitle>
        <CardDescription>New public landmarks pinned to the map this week.</CardDescription>
      </CardHeader>
      <CardContent>
        {waypoints.length === 0 ? (
          <p className="text-sm text-text-faint">No new landmarks were pinned this week.</p>
        ) : (
          <ul className="space-y-2">
            {waypoints.map((waypoint) => (
              <li key={waypoint.id} className="rounded-block border border-border bg-muted/20 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-display text-sm font-bold text-foreground">{waypoint.name}</p>
                    {waypoint.note ? <p className="mt-0.5 text-xs text-text-muted">{waypoint.note}</p> : null}
                  </div>
                  <Badge tone="muted" size="sm">{waypoint.icon}</Badge>
                </div>
                <p className="mt-2 font-mono text-2xs text-text-faint">{waypoint.x}, {waypoint.y}, {waypoint.z} · {waypoint.mapId}</p>
              </li>
            ))}
          </ul>
        )}
        <Link href="/map" className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
          Explore the live map <ChevronRight className="size-4" aria-hidden />
        </Link>
      </CardContent>
    </Card>
  );
}

function chronicleHeadline(players: number, advancements: number): string {
  if (players === 0) return "A quiet week, waiting to be written.";
  if (advancements >= 8) return "The world gave up some of its secrets.";
  if (players >= 4) return "Everyone found their way back home.";
  return "Another week became part of the world.";
}

function chronicleNarrative(args: {
  topPlayer: ChroniclePlayer | null;
  discoveries: number;
  deaths: number;
  waypoints: number;
}): string {
  if (!args.topPlayer) return "No sessions were recorded, but the world is still here when everyone returns.";
  const details = [
    args.discoveries ? `${args.discoveries} new ${args.discoveries === 1 ? "discovery" : "discoveries"}` : null,
    args.waypoints ? `${args.waypoints} new ${args.waypoints === 1 ? "landmark" : "landmarks"}` : null,
    args.deaths ? `${args.deaths} ${args.deaths === 1 ? "close call" : "close calls"}` : null,
  ].filter(Boolean);
  return `${args.topPlayer.mcUsername} led the expedition. ${details.length ? `${humanList(details as string[])} made this edition.` : "The week moved at its own pace—and that counts too."}`;
}

function humanList(values: string[]): string {
  if (values.length <= 1) return values[0] ?? "";
  if (values.length === 2) return values.join(" and ");
  return `${values.slice(0, -1).join(", ")}, and ${values.at(-1)}`;
}

function describeNotable(event: DailyNotableEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (typeof payload.text === "string" && payload.text) return payload.text;
  if (event.kind === "death") {
    const player = typeof payload.mcUsername === "string" ? payload.mcUsername : "Someone";
    const verb = typeof payload.verb === "string" ? payload.verb : "died";
    return `${player} ${verb}`;
  }
  return event.kind === "broadcast" ? "A message echoed across the server" : event.kind;
}

function formatMomentTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatWeekRange(start: string, end: string): string {
  return `${formatShortDate(start)} – ${formatShortDate(end)}`;
}

function formatShortDate(date: string): string {
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

function worldDayNumber(createdAt: number | null, throughDate: string): number | null {
  if (!createdAt) return null;
  const created = new Date(createdAt);
  const through = new Date(`${throughDate}T23:59:59.999Z`);
  if (!Number.isFinite(created.getTime()) || created > through) return null;
  return Math.floor((through.getTime() - created.getTime()) / 86_400_000) + 1;
}
