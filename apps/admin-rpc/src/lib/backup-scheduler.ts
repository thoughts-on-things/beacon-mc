// Automatic-backup scheduler. Ticks once a minute; when the most
// recent due slot (from the admin's `backup.schedule` config) is newer
// than the last recorded automatic run, it enqueues a `snapshot.create`
// operation through the shared operations executor.
//
// The `backup.auto` row in `scheduled_jobs` is the dedupe cursor and
// survives restarts, so a slot missed during downtime fires exactly
// once on the next tick: never twice, never a storm of catch-ups.
// Saving the schedule re-arms that cursor (see `setBackupSchedule`), so
// editing the schedule can't trigger a backup for a past slot.

import { randomUUID } from "node:crypto";
import {
  BACKUP_AUTO_JOB,
  BACKUP_OFFSITE_JOB,
  getBackupJobState,
  getBackupSchedule,
  mostRecentDueTime,
  recordBackupJobRun,
} from "@beacon/shared/backup-policy-service";
import { getExecutor } from "./operations-executor-singleton.js";
import type { DB } from "../db/client.js";

const TICK_MS = 60 * 1000;
// A short post-boot tick so a backup missed during downtime fires
// promptly rather than waiting a full minute.
const BOOT_TICK_MS = 10 * 1000;

export type BackupScheduler = { stop: () => void };

export type StartBackupSchedulerOptions = {
  db: DB;
  // Override "now" (ms epoch) so tests can drive the clock.
  now?: () => number;
  onError?: (err: unknown) => void;
};

export function startBackupScheduler(
  opts: StartBackupSchedulerOptions,
): BackupScheduler {
  const now = opts.now ?? (() => Date.now());
  const onError = opts.onError ?? defaultOnError;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    try {
      runScheduledBackupTick(opts.db, now());
    } catch (err) {
      onError(err);
    }
  };

  const bootTimer = setTimeout(tick, BOOT_TICK_MS);
  const interval = setInterval(tick, TICK_MS);
  bootTimer.unref?.();
  interval.unref?.();

  return {
    stop: () => {
      stopped = true;
      clearTimeout(bootTimer);
      clearInterval(interval);
    },
  };
}

// One scheduler evaluation, pure aside from the db read/write and executor
// enqueue. Two independent clocks share the tick: the local snapshot cadence
// (`backup.auto`) and, when enabled, the decoupled offsite-copy cadence
// (`backup.offsite`) — so snapshotting locally every 15 minutes can still push
// offsite only hourly/daily. Exported for tests so the clocks can be driven
// without waiting on the real timers.
export function runScheduledBackupTick(db: DB, nowMs: number): void {
  const schedule = getBackupSchedule(db);
  if (!schedule.enabled) return;

  // Local snapshot cadence. Scheduled snapshots skip the inline offsite upload
  // (uploadOffsite:false); the offsite clock below copies them instead.
  evaluateClock(
    db,
    BACKUP_AUTO_JOB,
    mostRecentDueTime(schedule, nowMs),
    nowMs,
    "snapshot",
    () =>
      getExecutor().enqueue(
        "snapshot.create",
        {
          kind: "full",
          trigger: "scheduled",
          reason: "Scheduled snapshot",
          uploadOffsite: false,
        },
        { requestedByUserId: null, requestId: randomUUID() },
      ),
  );

  // Offsite-copy cadence: only when offsite is enabled. Reuses the local
  // hour/day anchor for daily/weekly offsite slots.
  if (schedule.offsiteEnabled) {
    evaluateClock(
      db,
      BACKUP_OFFSITE_JOB,
      mostRecentDueTime(schedule, nowMs, schedule.offsiteFrequency),
      nowMs,
      "offsite copy",
      () =>
        getExecutor().enqueue(
          "snapshot.offsiteSync",
          { reason: "Scheduled offsite copy" },
          { requestedByUserId: null, requestId: randomUUID() },
        ),
    );
  }
}

// Evaluate one scheduler clock: arm the cursor on first sight, skip when the
// due slot already ran, otherwise enqueue and advance the cursor — even if the
// executor was busy, so a missed slot never queues a pile-up of catch-ups.
function evaluateClock(
  db: DB,
  jobId: string,
  dueMs: number,
  nowMs: number,
  label: string,
  enqueue: () => { id: string; alreadyRunning: boolean },
): void {
  const { lastRunAt } = getBackupJobState(db, jobId);
  // No cursor yet (schedule never saved through `setBackupSchedule`): arm it
  // now rather than backfilling every missed slot since epoch.
  if (lastRunAt === null) {
    recordBackupJobRun(db, nowMs, "armed", jobId);
    return;
  }
  if (lastRunAt >= dueMs) return; // already ran for this slot

  const result = enqueue();
  // If the executor was busy, DON'T advance the cursor — leave this slot due so
  // the next tick retries it. This matters most when both clocks share a tick:
  // the local snapshot enqueues first and holds the serial executor, so a
  // same-slot offsite sync would be starved forever if we marked it consumed
  // here. No pile-up risk: a busy enqueue doesn't queue anything, and only one
  // slot per clock is ever outstanding (the cursor only advances on success).
  if (result.alreadyRunning) return;
  recordBackupJobRun(
    db,
    nowMs,
    `enqueued ${label} operation ${result.id}`,
    jobId,
  );
}

function defaultOnError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[backup-scheduler] tick failed: ${msg}`);
}
