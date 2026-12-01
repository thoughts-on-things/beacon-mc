// Backup policy: the scheduled-backup config, the local-retention
// limit, and the in-game announcement config. All settings-table backed
// (singleton keys), mirroring `managed-env-service` / `vantage-config-
// service` / `backup-remotes-service`.
//
// Two concerns live here because they share a home (the backups feature
// area) and both the admin-rpc scheduler and the web UI need them:
//   - `backup.schedule` : when automatic backups run + how many local
//                          copies to keep.
//   - `backup.announce` : whether a backup posts a message in-game.
//
// The automatic-backup clock is tracked in the `scheduled_jobs` table
// under the `backup.auto` row: `lastRunAt` is the dedupe cursor the
// scheduler compares against the most-recent due slot.

import { z } from "zod";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { scheduledJobs, settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type BackupPolicyDb = BetterSQLite3Database<typeof schema>;

const SCHEDULE_KEY = "backup.schedule";
const ANNOUNCE_KEY = "backup.announce";

// The `scheduled_jobs` row ids the backup scheduler tracks its last-run
// cursors under. The local-snapshot clock and the (decoupled) offsite-copy
// clock advance independently, so each gets its own row.
export const BACKUP_AUTO_JOB = "backup.auto";
export const BACKUP_OFFSITE_JOB = "backup.offsite";

// ---------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------

// Restic is incremental + deduplicated, so a sub-hourly snapshot of a barely-
// changed world costs only the delta. Cadences below "daily" run on interval
// boundaries within the UTC day; "daily"/"weekly" run at the configured anchor.
export const BACKUP_FREQUENCIES = [
  "15m",
  "30m",
  "hourly",
  "6h",
  "12h",
  "daily",
  "weekly",
] as const;
export type BackupFrequency = (typeof BACKUP_FREQUENCIES)[number];

// Cadence of each frequency in minutes. The sub-daily values all divide evenly
// into a day (1440 min) so their slots land on clean UTC boundaries
// (15m → :00/:15/:30/:45, 6h → 00/06/12/18 UTC).
const FREQUENCY_MINUTES: Record<BackupFrequency, number> = {
  "15m": 15,
  "30m": 30,
  hourly: 60,
  "6h": 6 * 60,
  "12h": 12 * 60,
  daily: 24 * 60,
  weekly: 7 * 24 * 60,
};

const FREQUENCY_LABELS: Record<BackupFrequency, string> = {
  "15m": "Every 15 minutes",
  "30m": "Every 30 minutes",
  hourly: "Hourly",
  "6h": "Every 6 hours",
  "12h": "Every 12 hours",
  daily: "Daily",
  weekly: "Weekly",
};

export function frequencyIntervalMs(f: BackupFrequency): number {
  return FREQUENCY_MINUTES[f] * 60_000;
}

// Sub-daily cadences run on interval boundaries within the UTC day and ignore
// the hour/day anchor; daily & weekly run at the configured slot.
export function isSubDailyFrequency(f: BackupFrequency): boolean {
  return FREQUENCY_MINUTES[f] < 24 * 60;
}

export function frequencyLabel(f: BackupFrequency): string {
  return FREQUENCY_LABELS[f];
}

// Snapshots produced per day at this cadence — the UI's "≈ N/day" readout.
// (< 1 for weekly; the caller decides how to present that.)
export function snapshotsPerDay(f: BackupFrequency): number {
  return (24 * 60) / FREQUENCY_MINUTES[f];
}

// Upper bound on the local-retention count. 0 always means "keep every
// backup"; a positive value keeps the newest N and prunes the rest.
export const RETENTION_MAX = 365;

export const backupScheduleSchema = z.object({
  enabled: z.boolean(),
  frequency: z.enum(BACKUP_FREQUENCIES),
  // Hour of day, UTC. Minute is fixed at :00: hour granularity is
  // plenty for backups and keeps the UI a single dropdown.
  hourUtc: z.number().int().min(0).max(23),
  // 0 = Sunday … 6 = Saturday (matches `Date#getUTCDay`). Only
  // meaningful when `frequency` is "weekly".
  dayOfWeek: z.number().int().min(0).max(6),
  // Keep-last: the newest-N safety net, always applied. 0 = keep all.
  // (Maps to restic `forget --keep-last N`; the tar engine prunes by count.)
  retentionLimit: z.number().int().min(0).max(RETENTION_MAX),
  // Grandfather-father-son tiers. Each keeps the most recent N snapshots of
  // that cadence on top of `retentionLimit`. 0 = that tier is off. Together
  // they let "keep a day of hourlies, a week of dailies, a month of weeklies,
  // a year of monthlies" cost a fraction of N full copies once dedup is in
  // play. Restic applies these natively via
  // `forget --keep-{hourly,daily,weekly,monthly}`. The hourly tier matters most
  // at sub-hourly cadences (96 snapshots/day at 15m).
  keepHourly: z.number().int().min(0).max(RETENTION_MAX).default(0),
  keepDaily: z.number().int().min(0).max(RETENTION_MAX).default(0),
  keepWeekly: z.number().int().min(0).max(RETENTION_MAX).default(0),
  keepMonthly: z.number().int().min(0).max(RETENTION_MAX).default(0),
  // Offsite copy runs on its own, slower clock so a fast local cadence (e.g.
  // every 15m) doesn't push to S3 96 times a day. When enabled, the
  // `snapshot.offsiteSync` job copies recent un-synced snapshots to enabled
  // remotes on `offsiteFrequency` and prunes the remote to the same policy.
  offsiteEnabled: z.boolean().default(false),
  offsiteFrequency: z.enum(BACKUP_FREQUENCIES).default("daily"),
});
export type BackupSchedule = z.infer<typeof backupScheduleSchema>;

// Sane defaults for a normal server: a nightly local backup at 04:00
// UTC keeping a week of history. Disabled until the admin opts in so a
// fresh install never runs a surprise backup. GFS tiers start off so the
// simple keep-last count is the only policy until the admin opts into them.
export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = {
  enabled: false,
  frequency: "daily",
  hourUtc: 4,
  dayOfWeek: 0,
  retentionLimit: 7,
  keepHourly: 0,
  keepDaily: 0,
  keepWeekly: 0,
  keepMonthly: 0,
  offsiteEnabled: false,
  offsiteFrequency: "daily",
};

// The retention policy expressed as restic `forget` keep-counts. A tier of 0
// is omitted (restic treats a missing flag as "no limit for that tier", so we
// must drop zeros rather than pass `--keep-daily 0`). When every tier is 0 the
// policy is empty and the caller should keep everything.
export type RetentionPolicy = {
  keepLast: number;
  keepHourly: number;
  keepDaily: number;
  keepWeekly: number;
  keepMonthly: number;
};

export function retentionPolicyFromSchedule(s: BackupSchedule): RetentionPolicy {
  return {
    keepLast: s.retentionLimit,
    keepHourly: s.keepHourly,
    keepDaily: s.keepDaily,
    keepWeekly: s.keepWeekly,
    keepMonthly: s.keepMonthly,
  };
}

export function retentionPolicyIsEmpty(p: RetentionPolicy): boolean {
  return (
    p.keepLast < 1 &&
    p.keepHourly < 1 &&
    p.keepDaily < 1 &&
    p.keepWeekly < 1 &&
    p.keepMonthly < 1
  );
}

// Grandfather-father-son selection (mirrors `restic forget`): given the
// prunable snapshots (callers exclude pinned + safety captures), return the ids
// to PRUNE — those not kept by any tier. A snapshot is kept if it's among the
// newest `keepLast`, or it's the newest in one of the most-recent `keepDaily`
// days / `keepWeekly` weeks / `keepMonthly` months. Pure + UTC, so the
// scheduler and any preview agree.
export function selectExpiredSnapshots(
  items: ReadonlyArray<{ id: string; createdAt: number }>,
  policy: RetentionPolicy,
): string[] {
  if (retentionPolicyIsEmpty(policy)) return []; // keep everything
  const sorted = [...items].sort((a, b) => b.createdAt - a.createdAt); // newest first
  const keep = new Set<string>();

  if (policy.keepLast > 0) {
    for (const s of sorted.slice(0, policy.keepLast)) keep.add(s.id);
  }

  // Keep the newest snapshot in each of the most-recent `n` distinct buckets.
  const keepByBucket = (n: number, bucketKey: (d: Date) => string): void => {
    if (n <= 0) return;
    const seen = new Set<string>();
    for (const s of sorted) {
      const key = bucketKey(new Date(s.createdAt));
      if (seen.has(key)) continue;
      if (seen.size >= n) break; // older buckets fall outside this tier
      seen.add(key);
      keep.add(s.id); // newest in this bucket
    }
  };
  keepByBucket(
    policy.keepHourly,
    (d) =>
      `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}-${d.getUTCHours()}`,
  );
  keepByBucket(
    policy.keepDaily,
    (d) => `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`,
  );
  keepByBucket(policy.keepWeekly, isoWeekKey);
  keepByBucket(
    policy.keepMonthly,
    (d) => `${d.getUTCFullYear()}-${d.getUTCMonth()}`,
  );

  return sorted.filter((s) => !keep.has(s.id)).map((s) => s.id);
}

// ISO-8601 week key (year-Www), UTC. Used by the weekly retention tier.
function isoWeekKey(d: Date): string {
  const date = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  const dayNum = (date.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  date.setUTCDate(date.getUTCDate() - dayNum + 3); // shift to the week's Thursday
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week =
    1 +
    Math.round(
      (date.getTime() - firstThursday.getTime()) / 86_400_000 / 7,
    );
  return `${date.getUTCFullYear()}-W${week}`;
}

// ---------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------

export const backupAnnounceSchema = z.object({
  enabled: z.boolean(),
  // Posted in-game when a backup starts / finishes. An empty string
  // skips that message, so an admin can announce only one of the two.
  startMessage: z.string().trim().max(200),
  finishMessage: z.string().trim().max(200),
});
export type BackupAnnounce = z.infer<typeof backupAnnounceSchema>;

export const DEFAULT_BACKUP_ANNOUNCE: BackupAnnounce = {
  enabled: false,
  startMessage: "Server backup starting: you may notice a brief pause.",
  finishMessage: "Server backup complete.",
};

// ---------------------------------------------------------------------
// Due-time math: pure, shared by the scheduler and the UI's "next
// backup" readout. All timestamps are ms epoch, all slots UTC.
// ---------------------------------------------------------------------

function slotAt(nowMs: number, dayOffset: number, hourUtc: number): number {
  const d = new Date(nowMs);
  return Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() + dayOffset,
    hourUtc,
    0,
    0,
    0,
  );
}

// UTC midnight of `nowMs`'s day — the anchor sub-daily intervals step from, so
// slots land on clean boundaries (:00/:15/:30/:45) regardless of the wall clock.
function utcDayStart(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

// The most recent scheduled slot at or before `nowMs`. The scheduler
// runs a backup when this slot is newer than the last recorded run. For a
// frequency `f` (defaults to the local cadence) so the same math serves the
// offsite clock.
export function mostRecentDueTime(
  s: BackupSchedule,
  nowMs: number,
  f: BackupFrequency = s.frequency,
): number {
  if (isSubDailyFrequency(f)) {
    const interval = frequencyIntervalMs(f);
    const dayStart = utcDayStart(nowMs);
    const slots = Math.floor((nowMs - dayStart) / interval);
    return dayStart + slots * interval;
  }
  if (f === "weekly") {
    const back = (new Date(nowMs).getUTCDay() - s.dayOfWeek + 7) % 7;
    const cand = slotAt(nowMs, -back, s.hourUtc);
    return cand <= nowMs ? cand : slotAt(nowMs, -back - 7, s.hourUtc);
  }
  const today = slotAt(nowMs, 0, s.hourUtc);
  return today <= nowMs ? today : slotAt(nowMs, -1, s.hourUtc);
}

// The next scheduled slot strictly after `nowMs`: the UI's "next
// backup" time. `f` defaults to the local cadence; the offsite readout passes
// `offsiteFrequency`.
export function nextRunTime(
  s: BackupSchedule,
  nowMs: number,
  f: BackupFrequency = s.frequency,
): number {
  if (isSubDailyFrequency(f)) {
    return mostRecentDueTime(s, nowMs, f) + frequencyIntervalMs(f);
  }
  if (f === "weekly") {
    const ahead = (s.dayOfWeek - new Date(nowMs).getUTCDay() + 7) % 7;
    const cand = slotAt(nowMs, ahead, s.hourUtc);
    return cand > nowMs ? cand : slotAt(nowMs, ahead + 7, s.hourUtc);
  }
  const today = slotAt(nowMs, 0, s.hourUtc);
  return today > nowMs ? today : slotAt(nowMs, 1, s.hourUtc);
}

// ---------------------------------------------------------------------
// Settings storage
// ---------------------------------------------------------------------

function readSetting<T>(
  db: BackupPolicyDb,
  key: string,
  parser: z.ZodType<T>,
  fallback: T,
): T {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1)
    .all()[0];
  if (!row) return fallback;
  try {
    const parsed = parser.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

function writeSetting(db: BackupPolicyDb, key: string, value: unknown): void {
  const json = JSON.stringify(value);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, key))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, key))
      .run();
  } else {
    db.insert(settings).values({ key, valueJson: json }).run();
  }
}

export function getBackupSchedule(db: BackupPolicyDb): BackupSchedule {
  return readSetting(
    db,
    SCHEDULE_KEY,
    backupScheduleSchema,
    DEFAULT_BACKUP_SCHEDULE,
  );
}

// Persists the schedule and re-arms the automatic-backup clock: the
// `backup.auto` cursor is set to now, so editing the schedule never
// triggers a catch-up backup for a slot already in the past.
export function setBackupSchedule(
  db: BackupPolicyDb,
  schedule: BackupSchedule,
): BackupSchedule {
  const cleaned = backupScheduleSchema.parse(schedule);
  writeSetting(db, SCHEDULE_KEY, cleaned);
  // Re-arm BOTH clocks so editing the schedule never backfills a past slot for
  // the local cadence or the offsite copy.
  const at = Date.now();
  recordBackupJobRun(db, at, "schedule saved: clock armed", BACKUP_AUTO_JOB);
  recordBackupJobRun(db, at, "schedule saved: clock armed", BACKUP_OFFSITE_JOB);
  return cleaned;
}

export function getBackupAnnounce(db: BackupPolicyDb): BackupAnnounce {
  return readSetting(
    db,
    ANNOUNCE_KEY,
    backupAnnounceSchema,
    DEFAULT_BACKUP_ANNOUNCE,
  );
}

export function setBackupAnnounce(
  db: BackupPolicyDb,
  announce: BackupAnnounce,
): BackupAnnounce {
  const cleaned = backupAnnounceSchema.parse(announce);
  writeSetting(db, ANNOUNCE_KEY, cleaned);
  return cleaned;
}

// ---------------------------------------------------------------------
// Automatic-backup clock (`scheduled_jobs` row `backup.auto`)
// ---------------------------------------------------------------------

export type BackupJobState = {
  lastRunAt: number | null;
  lastStatus: string | null;
};

export function getBackupJobState(
  db: BackupPolicyDb,
  jobId: string = BACKUP_AUTO_JOB,
): BackupJobState {
  const row = db
    .select()
    .from(scheduledJobs)
    .where(eq(scheduledJobs.id, jobId))
    .limit(1)
    .all()[0];
  if (!row) return { lastRunAt: null, lastStatus: null };
  return {
    lastRunAt: row.lastRunAt ? row.lastRunAt.getTime() : null,
    lastStatus: row.lastStatus ?? null,
  };
}

// Upserts a scheduler cursor (`backup.auto` for local snapshots,
// `backup.offsite` for offsite copies). `lastRunAt` doubles as the dedupe
// cursor (vs the most-recent due slot) and the UI's "last run" readout.
export function recordBackupJobRun(
  db: BackupPolicyDb,
  atMs: number,
  status: string,
  jobId: string = BACKUP_AUTO_JOB,
): void {
  const at = new Date(atMs);
  db.insert(scheduledJobs)
    .values({
      id: jobId,
      lastRunAt: at,
      lastStatus: status,
    })
    .onConflictDoUpdate({
      target: scheduledJobs.id,
      set: { lastRunAt: at, lastStatus: status },
    })
    .run();
}
