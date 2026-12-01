import "server-only";
import {
  getLeaderboards as getLeaderboardsShared,
  type Leaderboards,
} from "@beacon/shared/leaderboard-service";
import { db } from "@/db/client";

export type {
  Leaderboards,
  LeaderboardEntry,
  LeaderboardBoard,
  LeaderboardMetric,
} from "@beacon/shared/leaderboard-service";

export function getLeaderboards(opts: { limit?: number } = {}): Leaderboards {
  return getLeaderboardsShared(db, opts);
}
