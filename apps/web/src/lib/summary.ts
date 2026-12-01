import "server-only";
import { and, gte, lt } from "drizzle-orm";
import {
  addDays,
  computeStreakFromDailySummaries as computeStreakShared,
  formatUtcDate,
  getDailySummariesForDate as getBundleShared,
  getWeeklyChronicle as getWeeklyChronicleShared,
  listDailySummaryDates as listDatesShared,
  startOfUtcWeek,
  type DailySummaryBundle,
} from "@beacon/shared/summary-service";
import { dailySummaries } from "@beacon/shared/db";
import { db } from "@/db/client";

export type {
  DailySummaryBundle,
  DailyTotals,
  DailyNotableEvent,
  PlayerSummary,
  WorldSummary,
  ChroniclePlayer,
  WeeklyChronicle,
} from "@beacon/shared/summary-service";

export function todayUtcDate(): string {
  return formatUtcDate(new Date());
}

export function getDailySummaryBundle(date: string): DailySummaryBundle {
  return getBundleShared(db, date);
}

export function getWeeklyChronicle(weekStart: string) {
  return getWeeklyChronicleShared(db, weekStart);
}

/** True when the requested week has at least one persisted daily edition. */
export function chronicleWeekExists(weekStart: string): boolean {
  return Boolean(
    db
      .select({ date: dailySummaries.date })
      .from(dailySummaries)
      .where(
        and(
          gte(dailySummaries.date, weekStart),
          lt(dailySummaries.date, addDays(weekStart, 7)),
        ),
      )
      .limit(1)
      .all()[0],
  );
}

export function listChronicleWeeks(opts: { limit?: number } = {}): string[] {
  const weeks = new Set(
    listDatesShared(db, { limit: Math.min((opts.limit ?? 12) * 7, 365) }).map(
      startOfUtcWeek,
    ),
  );
  return [...weeks].sort().reverse().slice(0, opts.limit ?? 12);
}

export function latestChronicleWeek(): string {
  const latestDate = listDatesShared(db, { limit: 1 })[0] ?? todayUtcDate();
  return startOfUtcWeek(latestDate);
}

export function listSummaryDates(opts: { limit?: number } = {}): string[] {
  return listDatesShared(db, opts);
}

export function getActiveStreak(args: {
  mcUsernameLower: string;
  today: string;
}): number {
  return computeStreakShared(db, args);
}
