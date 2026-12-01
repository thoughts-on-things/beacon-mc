import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  BACKUP_AUTO_JOB,
  BACKUP_OFFSITE_JOB,
  DEFAULT_BACKUP_ANNOUNCE,
  DEFAULT_BACKUP_SCHEDULE,
  getBackupAnnounce,
  getBackupJobState,
  getBackupSchedule,
  mostRecentDueTime,
  nextRunTime,
  recordBackupJobRun,
  selectExpiredSnapshots,
  setBackupAnnounce,
  setBackupSchedule,
  type BackupFrequency,
  type BackupSchedule,
} from "@beacon/shared/backup-policy-service";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-policy-"));
  const path = join(dir, "test.sqlite");
  runMigrations(path);
  const db = createDb(path);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw
      // EPERM. retryDelay/maxRetries ride out any residual transient lock.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

const DAY = 24 * 60 * 60 * 1000;

test("getBackupSchedule / getBackupAnnounce return defaults when unset", () => {
  const { db, cleanup } = withDb();
  try {
    assert.deepEqual(getBackupSchedule(db), DEFAULT_BACKUP_SCHEDULE);
    assert.deepEqual(getBackupAnnounce(db), DEFAULT_BACKUP_ANNOUNCE);
  } finally {
    cleanup();
  }
});

test("setBackupSchedule round-trips and arms the clock", () => {
  const { db, cleanup } = withDb();
  try {
    assert.equal(getBackupJobState(db).lastRunAt, null);
    const next: BackupSchedule = {
      enabled: true,
      frequency: "weekly",
      hourUtc: 3,
      dayOfWeek: 2,
      retentionLimit: 14,
      keepHourly: 0,
      keepDaily: 0,
      keepWeekly: 0,
      keepMonthly: 0,
      offsiteEnabled: false,
      offsiteFrequency: "daily",
    };
    setBackupSchedule(db, next);
    assert.deepEqual(getBackupSchedule(db), next);
    // Saving the schedule arms the `backup.auto` cursor so a past slot
    // isn't backfilled.
    const armed = getBackupJobState(db).lastRunAt;
    assert.ok(armed !== null && Math.abs(armed - Date.now()) < 5000);
  } finally {
    cleanup();
  }
});

test("setBackupAnnounce round-trips", () => {
  const { db, cleanup } = withDb();
  try {
    const next = {
      enabled: true,
      startMessage: "backing up",
      finishMessage: "done",
    };
    setBackupAnnounce(db, next);
    assert.deepEqual(getBackupAnnounce(db), next);
  } finally {
    cleanup();
  }
});

test("recordBackupJobRun upserts the clock cursor", () => {
  const { db, cleanup } = withDb();
  try {
    recordBackupJobRun(db, 1_700_000_000_000, "first");
    assert.deepEqual(getBackupJobState(db), {
      lastRunAt: 1_700_000_000_000,
      lastStatus: "first",
    });
    recordBackupJobRun(db, 1_700_000_600_000, "second");
    assert.deepEqual(getBackupJobState(db), {
      lastRunAt: 1_700_000_600_000,
      lastStatus: "second",
    });
  } finally {
    cleanup();
  }
});

// ---- due-time math (daily) ----

const daily = (hourUtc: number): BackupSchedule => ({
  enabled: true,
  frequency: "daily",
  hourUtc,
  dayOfWeek: 0,
  retentionLimit: 0,
  keepHourly: 0,
  keepDaily: 0,
  keepWeekly: 0,
  keepMonthly: 0,
  offsiteEnabled: false,
  offsiteFrequency: "daily",
});

test("daily due-time: slot already passed today", () => {
  const now = Date.UTC(2026, 4, 17, 15, 30); // 15:30 UTC
  assert.equal(mostRecentDueTime(daily(4), now), Date.UTC(2026, 4, 17, 4));
  assert.equal(nextRunTime(daily(4), now), Date.UTC(2026, 4, 18, 4));
});

test("daily due-time: slot still ahead today", () => {
  const now = Date.UTC(2026, 4, 17, 15, 30);
  assert.equal(mostRecentDueTime(daily(20), now), Date.UTC(2026, 4, 16, 20));
  assert.equal(nextRunTime(daily(20), now), Date.UTC(2026, 4, 17, 20));
});

// ---- due-time math (weekly) ----

test("weekly due-time straddles 'now' and consecutive slots are 7 days apart", () => {
  const now = Date.UTC(2026, 4, 17, 15, 30);
  for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
    const s: BackupSchedule = {
      enabled: true,
      frequency: "weekly",
      hourUtc: 9,
      dayOfWeek,
      retentionLimit: 0,
      keepHourly: 0,
      keepDaily: 0,
      keepWeekly: 0,
      keepMonthly: 0,
      offsiteEnabled: false,
      offsiteFrequency: "daily",
    };
    const due = mostRecentDueTime(s, now);
    const next = nextRunTime(s, now);
    assert.ok(due <= now, `due (${dayOfWeek}) is at or before now`);
    assert.ok(next > now, `next (${dayOfWeek}) is after now`);
    assert.equal(new Date(due).getUTCDay(), dayOfWeek);
    assert.equal(new Date(next).getUTCDay(), dayOfWeek);
    assert.equal(new Date(due).getUTCHours(), 9);
    // The most-recent slot and the next slot are exactly one week apart.
    assert.equal(next - due, 7 * DAY);
  }
} );

// ---- GFS retention selection ----

const DAY_MS = 24 * 60 * 60 * 1000;

test("selectExpiredSnapshots: empty policy keeps everything", () => {
  const items = [
    { id: "a", createdAt: 1000 },
    { id: "b", createdAt: 2000 },
  ];
  assert.deepEqual(
    selectExpiredSnapshots(items, { keepLast: 0, keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 }),
    [],
  );
});

test("selectExpiredSnapshots: keep-last keeps the newest N", () => {
  const items = [
    { id: "a", createdAt: 1000 },
    { id: "b", createdAt: 2000 },
    { id: "c", createdAt: 3000 },
    { id: "d", createdAt: 4000 },
  ];
  // newest two (c,d) kept; a,b expire.
  assert.deepEqual(
    selectExpiredSnapshots(items, { keepLast: 2, keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 }).sort(),
    ["a", "b"],
  );
});

test("selectExpiredSnapshots: keep-daily keeps the newest per day across the last N days", () => {
  const base = Date.UTC(2026, 5, 10, 12, 0, 0);
  // Two snapshots on each of three consecutive days (older→newer ids).
  const items = [
    { id: "d1-early", createdAt: base - 2 * DAY_MS },
    { id: "d1-late", createdAt: base - 2 * DAY_MS + 3_600_000 },
    { id: "d2-early", createdAt: base - 1 * DAY_MS },
    { id: "d2-late", createdAt: base - 1 * DAY_MS + 3_600_000 },
    { id: "d3-early", createdAt: base },
    { id: "d3-late", createdAt: base + 3_600_000 },
  ];
  // keepDaily 2: keep the newest snapshot of the two most-recent days (d3, d2);
  // within a kept day only the newest survives, and day d1 expires entirely.
  const expired = selectExpiredSnapshots(items, {
    keepLast: 0,
    keepHourly: 0,
    keepDaily: 2,
    keepWeekly: 0,
    keepMonthly: 0,
  }).sort();
  assert.deepEqual(expired, ["d1-early", "d1-late", "d2-early", "d3-early"]);
});

test("selectExpiredSnapshots: tiers union (keep-last protects an otherwise-expired one)", () => {
  const base = Date.UTC(2026, 5, 10, 12, 0, 0);
  const items = [
    { id: "old-day", createdAt: base - 5 * DAY_MS },
    { id: "today-1", createdAt: base },
    { id: "today-2", createdAt: base + 60_000 },
  ];
  // keepDaily 1 would keep only today-2; keepLast 2 also protects today-1.
  const expired = selectExpiredSnapshots(items, {
    keepLast: 2,
    keepHourly: 0,
    keepDaily: 1,
    keepWeekly: 0,
    keepMonthly: 0,
  });
  assert.deepEqual(expired, ["old-day"]);
});

test("selectExpiredSnapshots: keep-hourly keeps the newest per hour across the last N hours", () => {
  const base = Date.UTC(2026, 5, 10, 12, 0, 0);
  const HOUR = 60 * 60 * 1000;
  // Two snapshots in each of three consecutive hours (10 minutes apart so they
  // share an hour bucket).
  const items = [
    { id: "h1-early", createdAt: base - 2 * HOUR },
    { id: "h1-late", createdAt: base - 2 * HOUR + 600_000 },
    { id: "h2-early", createdAt: base - 1 * HOUR },
    { id: "h2-late", createdAt: base - 1 * HOUR + 600_000 },
    { id: "h3-early", createdAt: base },
    { id: "h3-late", createdAt: base + 600_000 },
  ];
  // keepHourly 2: keep the newest of the two most-recent hours (h3, h2); within
  // a kept hour only the newest survives, and hour h1 expires entirely.
  const expired = selectExpiredSnapshots(items, {
    keepLast: 0,
    keepHourly: 2,
    keepDaily: 0,
    keepWeekly: 0,
    keepMonthly: 0,
  }).sort();
  assert.deepEqual(expired, ["h1-early", "h1-late", "h2-early", "h3-early"]);
});

// ---- due-time math (sub-daily) ----

// A sub-daily schedule; the hour/day anchor is deliberately odd to prove the
// interval-aligned slots ignore it.
const subDaily = (frequency: BackupFrequency): BackupSchedule => ({
  ...DEFAULT_BACKUP_SCHEDULE,
  enabled: true,
  frequency,
  hourUtc: 7,
  dayOfWeek: 3,
});

test("sub-daily due-time aligns to UTC interval boundaries, ignoring the hour anchor", () => {
  const now = Date.UTC(2026, 4, 17, 15, 37, 22); // 15:37:22 UTC
  const cases: Array<[BackupFrequency, number, number]> = [
    ["15m", Date.UTC(2026, 4, 17, 15, 30), Date.UTC(2026, 4, 17, 15, 45)],
    ["30m", Date.UTC(2026, 4, 17, 15, 30), Date.UTC(2026, 4, 17, 16, 0)],
    ["hourly", Date.UTC(2026, 4, 17, 15, 0), Date.UTC(2026, 4, 17, 16, 0)],
    ["6h", Date.UTC(2026, 4, 17, 12, 0), Date.UTC(2026, 4, 17, 18, 0)],
    ["12h", Date.UTC(2026, 4, 17, 12, 0), Date.UTC(2026, 4, 18, 0, 0)],
  ];
  for (const [freq, due, next] of cases) {
    assert.equal(mostRecentDueTime(subDaily(freq), now), due, `${freq} due`);
    assert.equal(nextRunTime(subDaily(freq), now), next, `${freq} next`);
  }
});

test("sub-daily next-run crosses the UTC midnight boundary cleanly", () => {
  const now = Date.UTC(2026, 4, 17, 23, 52, 0); // 23:52 UTC
  assert.equal(
    mostRecentDueTime(subDaily("15m"), now),
    Date.UTC(2026, 4, 17, 23, 45),
  );
  // Next slot rolls into the following day at 00:00.
  assert.equal(
    nextRunTime(subDaily("15m"), now),
    Date.UTC(2026, 4, 18, 0, 0),
  );
});

// ---- the two scheduler clocks ----

test("the offsite job cursor is independent of the local cursor", () => {
  const { db, cleanup } = withDb();
  try {
    recordBackupJobRun(db, 1_000, "local run", BACKUP_AUTO_JOB);
    recordBackupJobRun(db, 2_000, "offsite run", BACKUP_OFFSITE_JOB);
    // The default jobId is the local clock.
    assert.deepEqual(getBackupJobState(db), {
      lastRunAt: 1_000,
      lastStatus: "local run",
    });
    assert.deepEqual(getBackupJobState(db, BACKUP_OFFSITE_JOB), {
      lastRunAt: 2_000,
      lastStatus: "offsite run",
    });
  } finally {
    cleanup();
  }
});

test("setBackupSchedule arms both the local and offsite clocks", () => {
  const { db, cleanup } = withDb();
  try {
    setBackupSchedule(db, {
      ...DEFAULT_BACKUP_SCHEDULE,
      enabled: true,
      frequency: "15m",
      offsiteEnabled: true,
      offsiteFrequency: "daily",
    });
    const local = getBackupJobState(db, BACKUP_AUTO_JOB).lastRunAt;
    const offsite = getBackupJobState(db, BACKUP_OFFSITE_JOB).lastRunAt;
    assert.ok(local !== null && Math.abs(local - Date.now()) < 5000);
    assert.ok(offsite !== null && Math.abs(offsite - Date.now()) < 5000);
  } finally {
    cleanup();
  }
});
