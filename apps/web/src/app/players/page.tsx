import { Suspense } from "react";
import { eq } from "drizzle-orm";
import Link from "next/link";
import { Clock, Heart, Trophy, Users } from "lucide-react";

import { user, userProfile } from "@beacon/shared/db";
import type { PlayerVitals } from "@/lib/presence";
import { db } from "@/db/client";
import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { getServerPresence } from "@/lib/presence";
import { getLeaderboards } from "@/lib/leaderboards";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { PlayerAvatar } from "@/components/ui/player-avatar";
import { Badge, EmptyState, Skeleton, StatusDot, cn } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

interface MemberView {
  name: string;
  nameLower: string;
  uuid: string | null;
  isAdmin: boolean;
  online: boolean;
  vitals: PlayerVitals | null;
  activity: string | null;
  lastSeenAt: string | null;
  memberSince: Date | null;
  playtime: string | null;
  playtimeRank: number | null;
  brag: { label: string; rank: number } | null;
  isViewer: boolean;
}

const METRIC_LABELS: Record<string, string> = {
  playtime: "Playtime",
  advancements: "Advancements",
  mob_kills: "Mob kills",
  deaths: "Deaths",
  distance: "Distance",
  blocks_mined: "Blocks mined",
};

function dimensionLabel(dimension: string | undefined): string | null {
  if (!dimension) return null;
  if (dimension.includes("nether")) return "In the Nether";
  if (dimension.includes("the_end")) return "In the End";
  if (dimension.includes("overworld")) return "In the Overworld";
  return null;
}

function relTime(iso: string, now = Date.now()): string {
  const secs = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (secs < 90) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.round(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return `${Math.round(days / 30)}mo ago`;
}

export default async function PlayersPage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);
  const viewerLower = me.profile.mcUsername?.toLowerCase() ?? null;

  return (
    <AppChrome me={me} active="players" joinModel={joinModel}>
      <PageHeader
        eyebrow={
          <>
            <Users className="size-3.5" /> The community
          </>
        }
        title="Players"
        description="Everyone on the server: who's online now, who was around recently, and who leads the boards."
      />
      {/* Presence is an admin-rpc round trip (up to an 8s timeout when the
          server is down), so the roster streams in behind the shell. */}
      <Suspense fallback={<RosterSkeleton />}>
        <Roster viewerLower={viewerLower} />
      </Suspense>
    </AppChrome>
  );
}

async function Roster({ viewerLower }: { viewerLower: string | null }) {
  const presence = await getServerPresence();
  const boards = getLeaderboards({ limit: 1000 });

  // Approved players only — the directory is the community roster, not the
  // moderation queue. Pending/revoked accounts never surface here.
  const rows = db
    .select({
      name: user.name,
      role: userProfile.role,
      status: userProfile.status,
      mcUsername: userProfile.mcUsername,
      mcUuid: userProfile.mcUuid,
      createdAt: userProfile.createdAt,
    })
    .from(user)
    .leftJoin(userProfile, eq(userProfile.userId, user.id))
    .all()
    .filter((r) => r.status === "approved" && r.mcUsername);

  const onlineByName = new Map(
    presence.online.map((p) => [p.mcUsername.toLowerCase(), p]),
  );
  const recentByName = new Map(
    presence.recent.map((p) => [p.mcUsername.toLowerCase(), p]),
  );
  const playtimeByName = new Map(
    boards.playtime.entries.map((e) => [e.mcUsernameLower, e]),
  );

  // The best podium finish (rank ≤ 3) a player holds across the boards, so a
  // standout gets a brag badge on their card. Deaths are excluded — leading the
  // death count is not a flex.
  const bragByName = new Map<string, { label: string; rank: number }>();
  for (const [metric, board] of Object.entries(boards)) {
    if (metric === "deaths") continue;
    for (const e of board.entries) {
      if (e.rank > 3) continue;
      const cur = bragByName.get(e.mcUsernameLower);
      if (!cur || e.rank < cur.rank) {
        bragByName.set(e.mcUsernameLower, {
          label: METRIC_LABELS[metric] ?? metric,
          rank: e.rank,
        });
      }
    }
  }

  const members: MemberView[] = rows.map((r) => {
    const name = r.mcUsername as string;
    const nameLower = name.toLowerCase();
    const live = onlineByName.get(nameLower);
    const pt = playtimeByName.get(nameLower);
    return {
      name,
      nameLower,
      uuid: r.mcUuid,
      isAdmin: r.role === "admin",
      online: Boolean(live),
      vitals: live?.vitals ?? null,
      activity: live ? dimensionLabel(live.vitals?.dimension) : null,
      lastSeenAt: live ? null : (recentByName.get(nameLower)?.lastSeenAt ?? null),
      memberSince: r.createdAt ?? null,
      playtime: pt?.display ?? null,
      playtimeRank: pt?.rank ?? null,
      brag: bragByName.get(nameLower) ?? null,
      isViewer: nameLower === viewerLower,
    };
  });

  // Online first, then most recently seen, then alphabetical — the people you
  // can actually catch right now float to the top.
  members.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    const seen = (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
    if (seen !== 0) return seen;
    return a.name.localeCompare(b.name);
  });

  const online = members.filter((m) => m.online);
  const offline = members.filter((m) => !m.online);
  const mostActive = boards.playtime.entries[0] ?? null;

  if (members.length === 0) {
    return (
      <EmptyState
        icon={<Users aria-hidden />}
        title="No members yet"
        description="Players show up here once they join with an invite and sign in with Minecraft."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <StatTile label="Online" value={String(online.length)} tone="primary" />
        <StatTile label="Members" value={String(members.length)} />
        <StatTile
          label="MVP"
          value={mostActive?.mcUsername ?? "—"}
          sub={mostActive?.display ?? undefined}
        />
      </div>

      {online.length > 0 ? (
        <MemberSection title="Online now" count={online.length} members={online} />
      ) : null}
      {offline.length > 0 ? (
        <MemberSection
          title={online.length > 0 ? "Offline" : "Members"}
          count={offline.length}
          members={offline}
        />
      ) : null}
    </div>
  );
}

function MemberSection({
  title,
  count,
  members,
}: {
  title: string;
  count: number;
  members: MemberView[];
}) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2.5 flex items-center gap-2 font-pixel text-2xs uppercase tracking-[0.12em] text-text-faint">
        {title}
        <span className="font-mono tabular-nums text-text-fainter">{count}</span>
      </h2>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
        {members.map((m) => (
          <li key={m.nameLower}>
            <MemberCard member={m} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function RosterSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading players">
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-17 rounded-lg" />
        ))}
      </div>
      <div>
        <Skeleton className="mb-2.5 h-3 w-24" />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-26 rounded-lg" />
          ))}
        </div>
      </div>
    </div>
  );
}

function StatTile({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "primary";
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2.5 shadow-(--shadow-bevel) sm:px-3.5 sm:py-3">
      <div className="truncate font-pixel text-2xs uppercase tracking-[0.08em] text-text-fainter sm:tracking-[0.1em]">
        {label}
      </div>
      <div
        className={cn(
          "mt-1.5 truncate text-base font-bold leading-none sm:text-lg",
          tone === "primary" ? "text-primary" : "text-foreground",
        )}
      >
        {value}
      </div>
      {sub ? (
        <div className="mt-1 truncate font-mono text-2xs text-text-faint">
          {sub}
        </div>
      ) : null}
    </div>
  );
}

/** A compact in-game HUD read for an online player: hearts + an XP bar/level. */
function Vitals({ v }: { v: PlayerVitals }) {
  const hearts = Math.round(v.health / 2);
  return (
    <div className="flex flex-col gap-2 rounded-md bg-secondary/40 px-2.5 py-2">
      <div className="flex gap-[3px]" aria-label={`${v.health / 2} hearts`}>
        {Array.from({ length: 10 }, (_, i) => (
          <Heart
            key={i}
            className={cn(
              "size-3",
              i < hearts
                ? "fill-mc-redstone text-mc-redstone"
                : "fill-transparent text-text-fainter/60",
            )}
          />
        ))}
      </div>
      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full bg-mc-xp"
            style={{ width: `${Math.round(v.xpProgress * 100)}%` }}
          />
        </div>
        <span className="shrink-0 font-mono text-2xs font-bold text-mc-xp">
          Lvl {v.xpLevel}
        </span>
      </div>
    </div>
  );
}

const RANK_TONE: Record<number, string> = {
  1: "text-mc-gold",
  2: "text-text-secondary",
  3: "text-mc-redstone",
};

function MemberCard({ member }: { member: MemberView }) {
  const statusLine = member.online
    ? (member.activity ?? "Online now")
    : member.lastSeenAt
      ? `Seen ${relTime(member.lastSeenAt)}`
      : "Offline";
  const since = member.memberSince?.toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
  });

  return (
    <Link
      href={`/players/${encodeURIComponent(member.nameLower)}`}
      title={since ? `${member.name} · member since ${since}` : member.name}
      className={cn(
        "group flex h-full flex-col gap-2.5 rounded-lg border border-border bg-card p-3 sm:gap-3 sm:p-3.5",
        "transition-colors duration-(--duration-fast)",
        "hover:border-border-strong hover:bg-surface",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        member.isViewer && "ring-1 ring-inset ring-primary/30",
      )}
    >
      <div className="flex items-center gap-3">
        <PlayerAvatar
          name={member.name}
          uuid={member.uuid}
          className={cn("size-10 sm:size-11", member.online && "ring-primary/45")}
          glyphClassName="text-base"
        />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-bold text-foreground group-hover:underline">
              {member.name}
            </span>
            {member.isViewer ? (
              <span className="shrink-0 font-mono text-2xs text-text-faint">
                you
              </span>
            ) : null}
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-1.5">
            <Badge size="sm" tone={member.isAdmin ? "primary" : "muted"}>
              {member.isAdmin ? "Admin" : "Member"}
            </Badge>
            {member.brag ? (
              <span
                className={cn(
                  "inline-flex min-w-0 items-center gap-1 font-mono text-2xs font-bold",
                  RANK_TONE[member.brag.rank] ?? "text-text-faint",
                )}
                title={`#${member.brag.rank} ${member.brag.label}`}
              >
                <Trophy className="size-3 shrink-0" aria-hidden />
                <span className="truncate">
                  #{member.brag.rank} {member.brag.label}
                </span>
              </span>
            ) : null}
          </div>
        </div>
        <StatusDot
          tone={member.online ? "online" : "neutral"}
          pulse={member.online}
          size="sm"
        />
      </div>

      {member.online && member.vitals ? <Vitals v={member.vitals} /> : null}

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/70 pt-2">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {member.playtime ? (
            <>
              <Clock className="size-3 shrink-0 text-text-faint" aria-hidden />
              <span className="truncate font-mono text-xs font-bold text-text-secondary">
                {member.playtime}
              </span>
              {member.playtimeRank ? (
                <span className="shrink-0 font-mono text-2xs text-text-faint">
                  #{member.playtimeRank}
                </span>
              ) : null}
            </>
          ) : (
            <span className="font-mono text-2xs text-text-faint">
              No playtime yet
            </span>
          )}
        </span>
        <span
          className={cn(
            "shrink-0 font-mono text-2xs",
            member.online ? "text-primary" : "text-text-faint",
          )}
        >
          {statusLine}
        </span>
      </div>
    </Link>
  );
}
