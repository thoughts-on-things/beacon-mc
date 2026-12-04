import { Suspense } from "react";
import type * as React from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  BarChart3,
  CalendarDays,
  Flame,
  MessageSquare,
  Trophy,
  ShieldCheck,
} from "lucide-react";

import { isRecipeAdvancementKey } from "@beacon/shared/activity-service";
import {
  formatDistance,
  formatPlaytime,
} from "@beacon/shared/leaderboard-service";

import { requireApprovedUser } from "@/lib/auth-guards";
import { lookupMilestone } from "@/lib/advancement-catalog";
import { MomentList } from "@/components/moment-list";
import { AdvancementChip } from "@/components/advancement-chip";
import { McIcon } from "@/components/ui/mc-icon";
import { getServerInfo } from "@/lib/server-info";
import { getServerPresence } from "@/lib/presence";
import { skinSrc } from "@/lib/avatar";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import {
  getPlayerProfile,
  type PlayerProfile,
  type ProfileStats,
} from "@/lib/profile";
import {
  getActiveStreak,
  getDailySummaryBundle,
  listSummaryDates,
  todayUtcDate,
  type PlayerSummary,
} from "@/lib/summary";
import { AppChrome } from "@/components/app-chrome";
import { ProfileLiveCard } from "@/components/profile-live";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { MinecraftHead } from "@thoughts-on-things/beacon-ui";
import { Skeleton } from "@thoughts-on-things/beacon-ui";
import { McIdentityPanel } from "@/components/mc-identity-panel";
import { cn } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ username: string }> };

export default async function PlayerProfilePage({ params }: Props) {
  const { username } = await params;
  const me = await requireApprovedUser();
  const decoded = decodeURIComponent(username).trim();
  if (!decoded) notFound();

  const profile = getPlayerProfile({
    mcUsernameLower: decoded.toLowerCase(),
  });
  if (!profile) notFound();

  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);

  const today = todayUtcDate();
  const streak = getActiveStreak({
    mcUsernameLower: profile.mcUsernameLower,
    today,
  });
  const latestDate = listSummaryDates({ limit: 1 })[0] ?? null;
  const latestPlayerSummary = latestDate
    ? (getDailySummaryBundle(latestDate).players.find(
        (p) => p.mcUsernameLower === profile.mcUsernameLower,
      ) ?? null)
    : null;
  // Viewer owns this profile when the linked account on the profile matches
  // the signed-in user. Used to surface their verified Minecraft identity.
  const isOwner = profile.linkedUser?.userId === me.session.user.id;

  // Standout advancements pulled from the recent feed, for the trophy case.
  const recentMilestones = collectRecentMilestones(
    profile.recentActivity.events,
  );

  return (
    <AppChrome me={me} joinModel={joinModel}>
      <div>
        <div className="-ml-2 mb-3 sm:mb-4">
          <Button asChild variant="ghost" size="sm">
            <Link href="/players">
              <ArrowLeft />
              Players
            </Link>
          </Button>
        </div>

        <ProfileHeader profile={profile} />

        {/* Presence comes from admin-rpc (up to an 8s timeout when the server
            is down), so it streams in behind the server-rendered profile
            instead of holding the whole page. */}
        <Suspense fallback={<LiveCardSkeleton />}>
          <LiveCard mcUsernameLower={profile.mcUsernameLower} />
        </Suspense>

        <div className="mt-4 grid grid-cols-2 gap-2 sm:mt-5 sm:grid-cols-4 sm:gap-3">
          <StatTile label="Last seen" value={lastSeenLabel(profile)} />
          <StatTile
            label="Advancements"
            value={profile.counts.advancements.toString()}
          />
          <StatTile
            label="Deaths"
            // Lifetime count from Minecraft's own stats when available,
            // falling back to the observed activity-event count.
            value={(
              profile.stats?.deaths ?? profile.counts.deaths
            ).toString()}
          />
          <StatTile
            label={
              <span className="inline-flex items-center gap-1">
                <Flame
                  aria-hidden
                  className={cn(
                    "size-3",
                    streak > 0 ? "text-warning" : "text-text-faint",
                  )}
                />
                Streak
              </span>
            }
            value={streak === 0 ? "—" : `${streak}d`}
          />
        </div>

        {recentMilestones.length > 0 ? (
          <MilestoneShowcase keys={recentMilestones} owner={isOwner} />
        ) : null}

        {isOwner ? (
          <Card className="mt-4 sm:mt-5">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck aria-hidden className="size-4 text-primary" />
                Minecraft login
              </CardTitle>
              <CardDescription>
                Your player identity is verified by Minecraft sign-in.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <McIdentityPanel
                mcUsername={me.profile.mcUsername}
                syncStatus={me.profile.mcSyncStatus}
                compact
              />
            </CardContent>
          </Card>
        ) : null}

        {latestPlayerSummary ? (
          <LatestRecapCard summary={latestPlayerSummary} />
        ) : null}

        <Card className="mt-4 sm:mt-5">
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            <CardDescription>
              Joins, deaths, advancements, and broadcasts captured from the
              server log.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {profile.recentActivity.events.length === 0 ? (
              <EmptyState
                icon={<MessageSquare aria-hidden />}
                title="Nothing recorded yet"
                description="Activity will appear here once this player joins, earns advancements, or shows up in chat."
              />
            ) : (
              <MomentList events={profile.recentActivity.events} />
            )}
          </CardContent>
        </Card>

        <TotalsCard stats={profile.stats} />
      </div>
    </AppChrome>
  );
}

async function LiveCard({ mcUsernameLower }: { mcUsernameLower: string }) {
  // Seed for the live-status card: a one-shot presence snapshot the client
  // component then refreshes on its own poll. admin-rpc caches presence for
  // 5s, so this render-time read collapses onto the dashboard's poll.
  const presence = await getServerPresence();
  return <ProfileLiveCard mcUsernameLower={mcUsernameLower} initial={presence} />;
}

function LiveCardSkeleton() {
  return (
    <Card className="mt-4 sm:mt-5" aria-busy="true" aria-label="Loading live status">
      <CardHeader>
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-4 w-56 max-w-full" />
      </CardHeader>
      <CardContent>
        <Skeleton className="h-16 w-full" />
      </CardContent>
    </Card>
  );
}

function ProfileHeader({ profile }: { profile: PlayerProfile }) {
  const avatarSeed = profile.mcUuid ?? profile.mcUsername;
  const linked = profile.linkedUser;
  const joined = joinedLabel(profile);

  return (
    <Card>
      <CardContent className="flex items-center gap-3 p-4 sm:gap-5 sm:p-5">
        {/* The 3D head's scene is 1.7× its size to leave room to rotate; pull
            the margins in so it doesn't pad the card. */}
        <MinecraftHead
          src={skinSrc(avatarSeed)}
          size={64}
          alt={`${profile.mcUsername}'s Minecraft head`}
          className="-m-4 shrink-0 sm:-m-3"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 truncate font-display text-2xl font-semibold text-foreground sm:text-3xl">
              {profile.mcUsername}
            </h1>
            {linked?.role === "admin" ? (
              <Badge tone="primary" size="sm">
                Admin
              </Badge>
            ) : null}
            {linked && linked.status !== "approved" ? (
              <Badge tone="muted" size="sm">
                {linked.status}
              </Badge>
            ) : null}
            {!linked ? (
              <Badge
                tone="muted"
                size="sm"
                title="Player on the allowlist without a linked account"
              >
                Guest
              </Badge>
            ) : null}
          </div>
          {linked ? (
            <p className="mt-1.5 text-xs text-text-faint sm:mt-2">
              Verified Beacon member
              {linked.mcSyncStatus === "synced" ? (
                <>
                  {" "}
                  &middot;{" "}
                  <Trophy
                    aria-hidden
                    className="inline size-3 text-text-secondary"
                  />{" "}
                  on allowlist
                </>
              ) : null}
              {joined !== "—" ? <> &middot; joined {joined}</> : null}
            </p>
          ) : (
            <p className="mt-1.5 text-xs text-text-faint sm:mt-2">
              No linked account &mdash; activity is attributed to this MC
              username only.
              {joined !== "—" ? <> First seen {joined}.</> : null}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function StatTile({
  label,
  value,
}: {
  label: React.ReactNode;
  value: string;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2.5 shadow-(--shadow-bevel) sm:px-3.5 sm:py-3">
      <div className="truncate font-pixel text-2xs uppercase tracking-[0.1em] text-text-fainter">
        {label}
      </div>
      <div className="mt-1 truncate font-display text-base font-semibold text-foreground tabular-nums sm:mt-1.5">
        {value}
      </div>
    </div>
  );
}

function LatestRecapCard({ summary }: { summary: PlayerSummary }) {
  const playDelta = summary.deltas?.playTimeTicks ?? 0;
  return (
    <Card className="mt-4 sm:mt-5">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarDays
            aria-hidden
            className="size-4 text-text-faint"
          />
          Latest daily recap
        </CardTitle>
        <CardDescription>
          {formatLongDate(summary.date)} &middot;{" "}
          <Link href={`/today/${summary.date}`} className="hover:underline">
            view full day &rarr;
          </Link>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <RecapTile
            label="Playtime"
            value={
              playDelta > 0
                ? `+${formatPlayTimeFromTicks(playDelta)}`
                : summary.deltas
                  ? "—"
                  : "first day"
            }
          />
          <RecapTile
            label="Sessions"
            value={summary.events.sessionsCount.toString()}
          />
          <RecapTile
            label="Advancements"
            value={summary.events.advancementsEarned.length.toString()}
          />
          <RecapTile
            label="Deaths"
            value={summary.events.deathsCount.toString()}
          />
        </div>
        {(() => {
          const advs = summary.events.advancementsEarned.filter(
            (a) => !isRecipeAdvancementKey(a.key),
          );
          return advs.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {advs.map((adv, idx) => (
                <AdvancementChip key={`${adv.key}-${idx}`} advancementKey={adv.key} />
              ))}
            </div>
          ) : null;
        })()}
      </CardContent>
    </Card>
  );
}

function RecapTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-block border border-border-strong/80 bg-muted/20 px-2.5 py-2">
      <div className="truncate font-pixel text-2xs font-semibold uppercase tracking-[0.04em] text-text-faint sm:tracking-[0.12em]">
        {label}
      </div>
      <div className="mt-0.5 truncate font-display text-sm font-semibold text-foreground tabular-nums">
        {value}
      </div>
    </div>
  );
}

// Fixed en-US grouping so the server-rendered count is locale-stable
// regardless of the host's default locale.
const COUNT_FORMAT = new Intl.NumberFormat("en-US");

function TotalsCard({ stats }: { stats: ProfileStats | null }) {
  return (
    <Card className="mt-4 sm:mt-5">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BarChart3 aria-hidden className="size-4 text-text-faint" />
          Totals to date
        </CardTitle>
        <CardDescription>
          Lifetime counters mirrored from the server&apos;s Minecraft stats
          files.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {stats ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <RecapTile
              label="Playtime"
              value={formatPlaytime(stats.playTimeTicks)}
            />
            <RecapTile
              label="Mob kills"
              value={COUNT_FORMAT.format(stats.mobKills)}
            />
            <RecapTile
              label="Distance"
              value={formatDistance(stats.distanceCm)}
            />
            <RecapTile
              label="Blocks mined"
              value={COUNT_FORMAT.format(stats.blocksMined)}
            />
          </div>
        ) : (
          <EmptyState
            icon={<BarChart3 aria-hidden />}
            title="No stats recorded yet"
            description="Lifetime totals appear once this player has been seen on the server and the stats ingester has run."
          />
        )}
      </CardContent>
    </Card>
  );
}

function formatLongDate(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  return d.toLocaleDateString(undefined, {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatPlayTimeFromTicks(ticks: number): string {
  const seconds = Math.max(0, Math.round(ticks / 20));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours === 0 && minutes === 0) return seconds > 0 ? "<1m" : "0m";
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

// Distinct milestone advancement keys from the recent feed, newest first.
function collectRecentMilestones(
  events: { kind: string; payload: unknown }[],
): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const event of events) {
    if (event.kind !== "advancement") continue;
    const key = (event.payload as { key?: unknown } | null)?.key;
    if (typeof key !== "string" || !lookupMilestone(key) || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

// A trophy case of the player's standout advancements — the item texture in a
// gold-bevelled slot with the in-game name. The strongest "look what I did
// here" signal on a profile.
function MilestoneShowcase({ keys, owner }: { keys: string[]; owner: boolean }) {
  return (
    <Card className="mt-4 sm:mt-5">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Trophy aria-hidden className="size-4 text-mc-gold" />
          Milestones
        </CardTitle>
        <CardDescription>
          {owner ? "Your standout" : "Standout"} advancements, most recent first.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {keys.slice(0, 9).map((key) => {
            const milestone = lookupMilestone(key)!;
            return (
              <li
                key={key}
                className="flex items-center gap-2.5 rounded-block border border-border-strong bg-muted/25 px-2.5 py-2 shadow-(--shadow-block-sm)"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-block border border-mc-gold/35 bg-mc-gold/10 shadow-(--shadow-bevel)">
                  <McIcon name={milestone.icon} size={22} className="pixelated" />
                </span>
                <span className="min-w-0 truncate font-display text-xs font-semibold text-foreground">
                  {milestone.title}
                </span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function joinedLabel(profile: PlayerProfile): string {
  const date = profile.linkedUser?.joinedAt
    ? new Date(profile.linkedUser.joinedAt)
    : profile.presence?.firstSeenAt
      ? new Date(profile.presence.firstSeenAt)
      : null;
  if (!date) return "—";
  return formatRelative(date);
}

function lastSeenLabel(profile: PlayerProfile): string {
  if (!profile.presence) return "—";
  return formatRelative(new Date(profile.presence.lastSeenAt));
}

function formatRelative(date: Date): string {
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "just now";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.round(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}
