import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { Trophy } from "lucide-react";

import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import {
  getLeaderboards,
  type LeaderboardBoard,
  type LeaderboardEntry,
  type LeaderboardMetric,
} from "@/lib/leaderboards";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { Badge } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { McIcon } from "@/components/ui/mc-icon";
import { PlayerAvatar } from "@/components/ui/player-avatar";
import { RankChip } from "@/components/ui/rank-chip";
import { cn } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

const BOARD_ORDER: LeaderboardMetric[] = [
  "playtime",
  "advancements",
  "mob_kills",
  "deaths",
  "distance",
  "blocks_mined",
];

// Each board category gets a Minecraft icon: leaderboard categories are
// game concepts, so they leave the Lucide chrome set.
const METRIC_ICON: Record<LeaderboardMetric, ReactNode> = {
  playtime: <McIcon name="clock" size={20} />,
  advancements: <McIcon name="experience-bottle" size={20} />,
  mob_kills: <McIcon name="diamond-sword" size={20} />,
  deaths: <McIcon name="creeper-head" size={20} />,
  distance: <McIcon name="compass" size={20} />,
  blocks_mined: <McIcon name="diamond-pickaxe" size={20} />,
};

// A Minecraft palette accent per board, so each category reads as its own
// thing instead of six identical lists. Drives the value bars + champion cards.
const METRIC_ACCENT: Record<LeaderboardMetric, string> = {
  playtime: "var(--color-mc-diamond)",
  advancements: "var(--color-mc-xp)",
  mob_kills: "var(--color-mc-redstone)",
  deaths: "var(--color-mc-stone)",
  distance: "var(--color-mc-gold)",
  blocks_mined: "var(--color-mc-emerald)",
};

export default async function LeaderboardsPage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);
  // Pull every ranked row so the viewer's own standing can be pinned under a
  // board they don't make the top of; the visible list is still capped.
  const boards = getLeaderboards({ limit: 100 });
  const viewerLower = me.profile.mcUsername?.toLowerCase() ?? null;

  // The rank-1 holder of each board, for the celebratory champions strip.
  const champions = BOARD_ORDER.map((metric) => ({
    metric,
    board: boards[metric],
    leader: boards[metric].entries[0] ?? null,
  })).filter((c) => c.leader);

  return (
    <AppChrome me={me} active="leaderboards" joinModel={joinModel}>
      <PageHeader
        eyebrow={
          <>
            <Trophy className="size-3.5" /> Leaderboards
          </>
        }
        title="Top of the server"
        description="Snapshots from Minecraft stats and the activity feed. Ties share a rank."
      />

      {champions.length === 0 ? (
        <EmptyState
          icon={<Trophy aria-hidden />}
          title="No standings yet"
          description="Boards fill in once players log time on the server: playtime, advancements, kills, distance, and blocks mined all count."
        />
      ) : (
        <>
          <section aria-label="Current champions" className="mb-5 sm:mb-6">
            <h2 className="mb-2.5 font-pixel text-2xs uppercase tracking-[0.12em] text-text-faint">
              Current champions
            </h2>
            {/* A swipeable strip on phones (six stacked cards cost a full
                screen), a grid from sm up. */}
            <div className="no-scrollbar -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-2 overflow-x-auto px-4 sm:mx-0 sm:grid sm:grid-cols-3 sm:gap-3 sm:overflow-visible sm:px-0">
              {champions.map(({ metric, board, leader }) => (
                <ChampionCard
                  key={metric}
                  metric={metric}
                  board={board}
                  leader={leader as LeaderboardEntry}
                  isViewer={leader!.mcUsernameLower === viewerLower}
                />
              ))}
            </div>
          </section>

          <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2">
            {BOARD_ORDER.map((metric) => (
              <BoardCard
                key={metric}
                board={boards[metric]}
                accent={METRIC_ACCENT[metric]}
                viewerLower={viewerLower}
              />
            ))}
          </div>
        </>
      )}
    </AppChrome>
  );
}

function ChampionCard({
  metric,
  board,
  leader,
  isViewer,
}: {
  metric: LeaderboardMetric;
  board: LeaderboardBoard;
  leader: LeaderboardEntry;
  isViewer: boolean;
}) {
  const accent = METRIC_ACCENT[metric];
  return (
    <Link
      href={`/players/${encodeURIComponent(leader.mcUsernameLower)}`}
      className={cn(
        "group relative flex w-46 shrink-0 snap-start flex-col gap-2.5 overflow-hidden rounded-lg border border-border bg-card p-3 sm:w-auto sm:p-3.5",
        "shadow-(--shadow-bevel) transition-colors hover:border-border-strong hover:bg-surface",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        isViewer && "ring-1 ring-inset ring-primary/30",
      )}
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px"
        style={{ background: accent }}
      />
      <span className="flex min-w-0 items-center gap-2 font-pixel text-2xs uppercase tracking-[0.1em] text-text-faint">
        <span className="shrink-0" style={{ color: accent }}>{METRIC_ICON[metric]}</span>
        <span className="truncate">{board.title}</span>
      </span>
      <div className="flex items-center gap-2.5">
        <PlayerAvatar
          name={leader.mcUsername}
          uuid={leader.mcUuid}
          className="size-9 sm:size-10"
          glyphClassName="text-sm"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold text-foreground group-hover:underline">
            {leader.mcUsername}
          </div>
          <div
            className="font-mono text-sm font-bold tabular-nums"
            style={{ color: accent }}
          >
            {leader.display}
          </div>
        </div>
      </div>
    </Link>
  );
}

// Rows shown per board. Long boards stay scannable; the viewer's own row is
// pinned underneath when they rank below the cut.
const VISIBLE_ROWS = 10;

function BoardCard({
  board,
  accent,
  viewerLower,
}: {
  board: LeaderboardBoard;
  accent: string;
  viewerLower: string | null;
}) {
  const leaderValue = board.entries[0]?.value ?? 0;
  const visible = board.entries.slice(0, VISIBLE_ROWS);
  const viewerEntry =
    viewerLower && !visible.some((e) => e.mcUsernameLower === viewerLower)
      ? (board.entries.find((e) => e.mcUsernameLower === viewerLower) ?? null)
      : null;
  const hidden = board.entries.length - visible.length;
  const pct = (entry: LeaderboardEntry) =>
    leaderValue > 0 ? entry.value / leaderValue : 0;
  return (
    <Card id={`board-${board.metric}`} className="scroll-mt-20">
      <CardHeader className="p-4 pb-2.5 sm:p-5 sm:pb-3">
        <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
          <span style={{ color: accent }}>{METRIC_ICON[board.metric]}</span>
          {board.title}
        </CardTitle>
        <CardDescription className="text-xs sm:text-sm">{board.caption}</CardDescription>
      </CardHeader>
      <CardContent className="p-4 pt-0 sm:p-5 sm:pt-0">
        {board.entries.length === 0 ? (
          <EmptyState
            icon={<Trophy aria-hidden />}
            title="No data yet"
            description="This board fills in once players accumulate the stat or the activity feed records events."
            className="p-5"
          />
        ) : (
          <ol className="flex flex-col gap-0.5">
            {visible.map((entry, idx) => (
              <BoardRow
                key={`${entry.mcUsernameLower}-${idx}`}
                entry={entry}
                accent={accent}
                pct={pct(entry)}
                isViewer={entry.mcUsernameLower === viewerLower}
              />
            ))}
            {viewerEntry ? (
              <>
                <li
                  aria-hidden
                  className="px-2 py-0.5 text-center font-mono text-2xs text-text-faint"
                >
                  ···
                </li>
                <BoardRow entry={viewerEntry} accent={accent} pct={pct(viewerEntry)} isViewer />
              </>
            ) : hidden > 0 ? (
              <li className="px-2 pt-1 font-mono text-2xs text-text-faint">
                +{hidden} more ranked
              </li>
            ) : null}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

function BoardRow({
  entry,
  accent,
  pct,
  isViewer = false,
}: {
  entry: LeaderboardEntry;
  accent: string;
  pct: number;
  isViewer?: boolean;
}) {
  return (
    <li
      className={cn(
        "relative flex items-center gap-2.5 overflow-hidden rounded-block px-2 py-1.5 sm:gap-3 sm:py-2",
        isViewer && "ring-1 ring-inset ring-primary/25",
      )}
    >
      {/* value bar, scaled to the leader, behind the row content */}
      <div
        className="pointer-events-none absolute inset-y-0 left-0 rounded-block"
        style={
          {
            width: `${Math.max(2, Math.round(pct * 100))}%`,
            background: `linear-gradient(90deg, color-mix(in srgb, ${accent} 24%, transparent), color-mix(in srgb, ${accent} 5%, transparent))`,
          } as CSSProperties
        }
        aria-hidden
      />
      <RankChip rank={entry.rank} className="relative" />
      <Link
        href={`/players/${encodeURIComponent(entry.mcUsernameLower)}`}
        className="group relative flex min-w-0 flex-1 items-center gap-2 rounded-block py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <PlayerAvatar
          name={entry.mcUsername}
          uuid={entry.mcUuid}
          className="size-6"
          glyphClassName="text-2xs"
        />
        <span className="truncate text-sm font-medium text-foreground group-hover:underline">
          {entry.mcUsername}
        </span>
        {isViewer ? (
          <Badge tone="primary" size="sm">
            You
          </Badge>
        ) : entry.linked?.role === "admin" ? (
          <Badge tone="primary" size="sm">
            Admin
          </Badge>
        ) : !entry.linked ? (
          <Badge
            tone="muted"
            size="sm"
            title="Player on the allowlist without a linked account"
          >
            Guest
          </Badge>
        ) : null}
      </Link>
      <span className="relative shrink-0 text-sm font-semibold tabular-nums text-foreground">
        {entry.display}
      </span>
    </li>
  );
}
