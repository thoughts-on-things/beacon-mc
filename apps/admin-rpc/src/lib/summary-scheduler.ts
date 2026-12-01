// Daily-summary scheduler. Fires once per UTC day a few
// minutes after midnight, generates yesterday's recap, records the
// run into `scheduled_jobs`, and schedules the next tick.
//
// Restart safety: on boot we compute the next 00:05 UTC and wait for
// it. Missed days from outages are NOT auto-backfilled: the admin
// `summary.regenerate` verb is the recovery path. This keeps the
// scheduler dead simple (one timer, no catch-up loop) and matches the
// spec's "scheduled job" language. If a long outage becomes a real
// problem we'll add a bounded backfill; for now it's deliberately
// out of scope.

import { scheduledJobs } from "@beacon/shared/db";
import {
  addDays,
  formatUtcDate,
  generateDailySummariesForDate,
} from "@beacon/shared/summary-service";
import type { DB } from "../db/client.js";

const SUMMARY_JOB_NAME = "daily_summary";
// 5 minutes after midnight UTC. Late enough that the log tail and
// stats ingestor have flushed any "last few seconds of the day"
// data, early enough that the totals snapshot we capture is still
// close to "end of day".
const SUMMARY_HOUR_UTC = 0;
const SUMMARY_MINUTE_UTC = 5;

export type SummaryScheduler = {
  // Force a run immediately for the given date (or yesterday if
  // omitted). Used by the admin verb and by tests.
  runOnce: (date?: string) => Promise<{
    date: string;
    playerSummariesWritten: number;
  }>;
  stop: () => void;
};

export type StartSummarySchedulerOptions = {
  db: DB;
  // Override "now" so tests can fast-forward through a day rollover.
  now?: () => Date;
  onError?: (err: unknown) => void;
};

export function startSummaryScheduler(
  opts: StartSummarySchedulerOptions,
): SummaryScheduler {
  const now = opts.now ?? (() => new Date());
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;

  const runOnce = async (date?: string) => {
    const targetDate = date ?? addDays(formatUtcDate(now()), -1);
    let result;
    try {
      result = generateDailySummariesForDate(opts.db, targetDate, { now });
      recordJobRun(opts.db, "ok", `wrote ${result.playerSummariesWritten} player(s) for ${targetDate}`, now());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordJobRun(opts.db, "error", `${targetDate}: ${msg}`, now());
      throw err;
    }
    return {
      date: result.date,
      playerSummariesWritten: result.playerSummariesWritten,
    };
  };

  const scheduleNext = () => {
    if (stopped) return;
    const delay = msUntilNextRun(now());
    timer = setTimeout(async () => {
      if (stopped) return;
      try {
        await runOnce();
      } catch (err) {
        (opts.onError ?? defaultOnError)(err);
      } finally {
        scheduleNext();
      }
    }, delay);
  };

  scheduleNext();

  return {
    runOnce,
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export function msUntilNextRun(now: Date): number {
  const next = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      SUMMARY_HOUR_UTC,
      SUMMARY_MINUTE_UTC,
      0,
      0,
    ),
  );
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.getTime() - now.getTime();
}

function recordJobRun(
  db: DB,
  status: "ok" | "error",
  summary: string,
  at: Date,
): void {
  db.insert(scheduledJobs)
    .values({
      id: SUMMARY_JOB_NAME,
      lastRunAt: at,
      lastStatus: `${status}: ${summary}`,
    })
    .onConflictDoUpdate({
      target: scheduledJobs.id,
      set: {
        lastRunAt: at,
        lastStatus: `${status}: ${summary}`,
      },
    })
    .run();
}

function defaultOnError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[summary-scheduler] tick failed: ${msg}`);
}
