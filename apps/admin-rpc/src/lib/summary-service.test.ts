import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { insertActivityEvent } from "@beacon/shared/activity-service";
import {
  addDays,
  computeStreakFromDailySummaries,
  formatUtcDate,
  generateDailySummariesForDate,
  getDailySummary,
  listDailySummaryDates,
  type PlayerSummary,
  type WorldSummary,
} from "@beacon/shared/summary-service";
import { dailySummaries, mcPlayerStats } from "@beacon/shared/db";
import { msUntilNextRun } from "./summary-scheduler.js";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";

test("generator writes one row per active player + a world row, idempotent on re-run", async () => {
  await withTempDb(async (db) => {
    const date = "2026-05-12";
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${date}T10:00:00.000Z`, dedupeKey: "j1" });
    seedActivity(db, { mcUsername: "Luis", kind: "advancement", at: `${date}T10:30:00.000Z`, payload: { key: "minecraft:story/mine_diamond" }, dedupeKey: "a1" });
    seedActivity(db, { mcUsername: "Other", kind: "join", at: `${date}T11:00:00.000Z`, dedupeKey: "j2" });

    const first = generateDailySummariesForDate(db, date);
    assert.equal(first.playerSummariesWritten, 2);
    assert.equal(first.worldSummaryWritten, true);
    assert.equal(first.activePlayerCount, 2);

    const rowsAfterFirst = db.select().from(dailySummaries).where(eq(dailySummaries.date, date)).all();
    assert.equal(rowsAfterFirst.length, 3); // world + 2 players

    // Re-run produces the same row count: idempotent by composite PK.
    const second = generateDailySummariesForDate(db, date);
    assert.equal(second.playerSummariesWritten, 2);
    const rowsAfterSecond = db.select().from(dailySummaries).where(eq(dailySummaries.date, date)).all();
    assert.equal(rowsAfterSecond.length, 3);
  });
});

test("regenerate replaces the entire date: stale rows from a hand-edit don't survive", async () => {
  await withTempDb(async (db) => {
    const date = "2026-05-12";
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${date}T10:00:00.000Z`, dedupeKey: "j1" });
    generateDailySummariesForDate(db, date);

    // Hand-insert a stale player row that the next regen has no
    // activity for. Could simulate a username rename that left the
    // old `mc_username_lower` orphaned, or a manual DB edit.
    seedDailySummary(db, date, "player:ghost", { /* shape doesn't matter */ } as unknown as PlayerSummary);

    generateDailySummariesForDate(db, date);

    const scopes = db
      .select({ scope: dailySummaries.scope })
      .from(dailySummaries)
      .where(eq(dailySummaries.date, date))
      .all()
      .map((r) => r.scope)
      .sort();
    // Ghost is wiped by the delete-then-insert; world + luis are
    // re-derived from activity_events.
    assert.deepEqual(scopes, ["player:luis", "world"]);
  });
});

test("regenerate over a day with no activity drops every previous player row", async () => {
  await withTempDb(async (db) => {
    const date = "2026-05-12";
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${date}T10:00:00.000Z`, dedupeKey: "j1" });
    generateDailySummariesForDate(db, date);
    assert.equal(
      db.select().from(dailySummaries).where(eq(dailySummaries.date, date)).all().length,
      2, // world + Luis
    );

    // Wipe the activity (e.g. log was repaired and the duplicate
    // events removed) and regenerate. Luis's stale row must NOT
    // survive: only the world row remains.
    db.run(`DELETE FROM activity_events WHERE id IN (SELECT id FROM activity_events)`);
    generateDailySummariesForDate(db, date);

    const rows = db.select().from(dailySummaries).where(eq(dailySummaries.date, date)).all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.scope, "world");
    const world = JSON.parse(rows[0]!.payloadJson) as WorldSummary;
    assert.equal(world.activePlayerCount, 0);
  });
});

test("generator computes deltas from yesterday's summary when available", async () => {
  await withTempDb(async (db) => {
    const day1 = "2026-05-11";
    const day2 = "2026-05-12";

    // Day 1: Luis plays, snapshot at gen time captures totals.
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${day1}T10:00:00.000Z`, dedupeKey: "j1" });
    seedStats(db, { mcUsername: "Luis", playTimeTicks: 1_000, deaths: 1, mobKills: 5 });
    generateDailySummariesForDate(db, day1);

    const day1Summary = getDailySummary(db, { date: day1, scope: "player:luis" }) as PlayerSummary | null;
    assert.equal(day1Summary?.deltas, null, "first day for a player has no prior: delta is null");
    assert.equal(day1Summary?.totals.playTimeTicks, 1_000);

    // Day 2: more activity, totals grow.
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${day2}T10:00:00.000Z`, dedupeKey: "j2" });
    updateStats(db, "Luis", { playTimeTicks: 7_000, deaths: 3, mobKills: 12 });
    generateDailySummariesForDate(db, day2);

    const day2Summary = getDailySummary(db, { date: day2, scope: "player:luis" }) as PlayerSummary | null;
    assert.deepEqual(day2Summary?.deltas, {
      playTimeTicks: 6_000,
      deaths: 2,
      mobKills: 7,
      distanceCm: 0,
      blocksMined: 0,
    });
    assert.equal(day2Summary?.totals.playTimeTicks, 7_000);
  });
});

test("world summary aggregates events and ranks top playtime + advancements", async () => {
  await withTempDb(async (db) => {
    const day0 = "2026-05-11";
    const day1 = "2026-05-12";
    // Establish day0 baseline so day1 deltas have a reference for both players.
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${day0}T10:00:00.000Z`, dedupeKey: "j0a" });
    seedActivity(db, { mcUsername: "Bob", kind: "join", at: `${day0}T10:00:00.000Z`, dedupeKey: "j0b" });
    seedStats(db, { mcUsername: "Luis", playTimeTicks: 1_000 });
    seedStats(db, { mcUsername: "Bob", playTimeTicks: 1_000 });
    generateDailySummariesForDate(db, day0);

    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${day1}T10:00:00.000Z`, dedupeKey: "j1" });
    seedActivity(db, { mcUsername: "Luis", kind: "advancement", at: `${day1}T10:01:00.000Z`, payload: { key: "minecraft:story/mine_stone" }, dedupeKey: "a1" });
    seedActivity(db, { mcUsername: "Luis", kind: "advancement", at: `${day1}T10:02:00.000Z`, payload: { key: "minecraft:story/mine_diamond" }, dedupeKey: "a2" });
    seedActivity(db, { mcUsername: "Bob", kind: "join", at: `${day1}T11:00:00.000Z`, dedupeKey: "j2" });
    seedActivity(db, { mcUsername: "Bob", kind: "death", at: `${day1}T11:30:00.000Z`, payload: { verb: "drowned" }, dedupeKey: "d1" });
    seedActivity(db, { kind: "broadcast", at: `${day1}T12:00:00.000Z`, payload: { text: "Server restarting" }, dedupeKey: "b1" });

    updateStats(db, "Luis", { playTimeTicks: 7_000 });
    updateStats(db, "Bob", { playTimeTicks: 4_000 });

    generateDailySummariesForDate(db, day1);

    const world = getDailySummary(db, { date: day1, scope: "world" }) as WorldSummary | null;
    assert.ok(world);
    assert.equal(world.activePlayerCount, 2);
    assert.equal(world.totalSessions, 2);
    assert.equal(world.totalDeaths, 1);
    assert.equal(world.totalAdvancements, 2);
    assert.equal(world.totalBroadcasts, 1);
    assert.equal(world.topPlaytime[0]!.mcUsername, "Luis");
    assert.equal(world.topPlaytime[0]!.deltaTicks, 6_000);
    assert.equal(world.topAdvancements[0]!.mcUsername, "Luis");
    assert.equal(world.topAdvancements[0]!.count, 2);
    // Notable events include the broadcast and the attributed death,
    // newest-first.
    assert.equal(world.notableEvents.length, 2);
    assert.equal(world.notableEvents[0]!.kind, "broadcast");
    assert.equal(world.notableEvents[1]!.kind, "death");
    assert.equal(
      (world.notableEvents[1]!.payload as { mcUsername?: string }).mcUsername,
      "Bob",
    );
  });
});

test("getDailySummariesForDate bundles world + sorted players", async () => {
  const { getDailySummariesForDate } = await import("@beacon/shared/summary-service");
  await withTempDb(async (db) => {
    const day0 = "2026-05-11";
    const day1 = "2026-05-12";
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${day0}T10:00:00.000Z`, dedupeKey: "j0a" });
    seedActivity(db, { mcUsername: "Bob", kind: "join", at: `${day0}T10:00:00.000Z`, dedupeKey: "j0b" });
    seedStats(db, { mcUsername: "Luis", playTimeTicks: 1_000 });
    seedStats(db, { mcUsername: "Bob", playTimeTicks: 1_000 });
    generateDailySummariesForDate(db, day0);

    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${day1}T10:00:00.000Z`, dedupeKey: "j1" });
    seedActivity(db, { mcUsername: "Bob", kind: "join", at: `${day1}T11:00:00.000Z`, dedupeKey: "j2" });
    updateStats(db, "Luis", { playTimeTicks: 7_000 });
    updateStats(db, "Bob", { playTimeTicks: 2_000 });
    generateDailySummariesForDate(db, day1);

    const bundle = getDailySummariesForDate(db, day1);
    assert.ok(bundle.world);
    assert.equal(bundle.players.length, 2);
    // Luis (delta 6000) sorts before Bob (delta 1000).
    assert.equal(bundle.players[0]!.mcUsername, "Luis");
    assert.equal(bundle.players[1]!.mcUsername, "Bob");
  });
});

test("getDailySummariesForDate returns empty bundle when nothing is written", async () => {
  const { getDailySummariesForDate } = await import("@beacon/shared/summary-service");
  await withTempDb(async (db) => {
    const bundle = getDailySummariesForDate(db, "2026-05-01");
    assert.equal(bundle.world, null);
    assert.equal(bundle.players.length, 0);
  });
});

test("empty day still writes a world row (so the scheduler always reports a status)", async () => {
  await withTempDb(async (db) => {
    const date = "2026-05-12";
    const result = generateDailySummariesForDate(db, date);
    assert.equal(result.playerSummariesWritten, 0);
    assert.equal(result.worldSummaryWritten, true);

    const rows = db.select().from(dailySummaries).where(eq(dailySummaries.date, date)).all();
    assert.equal(rows.length, 1);
    const world = JSON.parse(rows[0]!.payloadJson) as WorldSummary;
    assert.equal(world.activePlayerCount, 0);
    assert.equal(world.totalSessions, 0);
  });
});

test("generator only counts events inside the requested UTC day window", async () => {
  await withTempDb(async (db) => {
    const date = "2026-05-12";
    // Just before midnight UTC the day before: must NOT count.
    seedActivity(db, { mcUsername: "Edge", kind: "join", at: "2026-05-11T23:59:59.999Z", dedupeKey: "edge-prev" });
    // Inside the window.
    seedActivity(db, { mcUsername: "Edge", kind: "join", at: `${date}T00:00:00.000Z`, dedupeKey: "edge-start" });
    // Just after midnight UTC the next day: must NOT count.
    seedActivity(db, { mcUsername: "Edge", kind: "join", at: "2026-05-13T00:00:00.000Z", dedupeKey: "edge-next" });

    generateDailySummariesForDate(db, date);
    const summary = getDailySummary(db, { date, scope: "player:edge" }) as PlayerSummary | null;
    assert.equal(summary?.events.sessionsCount, 1);
  });
});

test("listDailySummaryDates returns distinct dates newest-first", async () => {
  await withTempDb(async (db) => {
    for (const date of ["2026-05-10", "2026-05-12", "2026-05-11"]) {
      generateDailySummariesForDate(db, date);
    }
    assert.deepEqual(listDailySummaryDates(db), ["2026-05-12", "2026-05-11", "2026-05-10"]);
  });
});

test("computeStreakFromDailySummaries counts consecutive days ending today/yesterday", async () => {
  await withTempDb(async (db) => {
    const days = ["2026-05-08", "2026-05-09", "2026-05-10", "2026-05-12"]; // Note: 05-11 is missing
    for (const day of days) {
      seedActivity(db, { mcUsername: "Luis", kind: "join", at: `${day}T10:00:00.000Z`, dedupeKey: `j-${day}` });
      generateDailySummariesForDate(db, day);
    }

    // Today is 05-12 → most recent is 05-12, then 05-11 missing → streak = 1
    assert.equal(
      computeStreakFromDailySummaries(db, { mcUsernameLower: "luis", today: "2026-05-12" }),
      1,
    );

    // Today is 05-13 (no row yet) → most recent is 05-12 = yesterday, then 05-11 missing → streak = 1
    assert.equal(
      computeStreakFromDailySummaries(db, { mcUsernameLower: "luis", today: "2026-05-13" }),
      1,
    );

    // If we now also write 05-11, the chain 05-08..05-12 is unbroken from today=05-12 backwards.
    seedActivity(db, { mcUsername: "Luis", kind: "join", at: `2026-05-11T10:00:00.000Z`, dedupeKey: "j-fill" });
    generateDailySummariesForDate(db, "2026-05-11");
    assert.equal(
      computeStreakFromDailySummaries(db, { mcUsernameLower: "luis", today: "2026-05-12" }),
      5,
    );

    // Unknown player: 0.
    assert.equal(
      computeStreakFromDailySummaries(db, { mcUsernameLower: "ghost", today: "2026-05-12" }),
      0,
    );
  });
});

test("addDays / formatUtcDate / utcDayStart roundtrip cleanly across month boundaries", () => {
  assert.equal(addDays("2026-05-31", 1), "2026-06-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(formatUtcDate(new Date("2026-05-12T23:59:59.999Z")), "2026-05-12");
  assert.equal(formatUtcDate(new Date("2026-05-13T00:00:00.000Z")), "2026-05-13");
});

test("scheduler msUntilNextRun lands on the next 00:05 UTC", () => {
  // Just before the run: a few seconds.
  const justBefore = new Date(Date.UTC(2026, 4, 12, 0, 4, 30, 0));
  assert.equal(msUntilNextRun(justBefore), 30 * 1000);

  // Just after the run: ~24h until tomorrow's run.
  const justAfter = new Date(Date.UTC(2026, 4, 12, 0, 5, 1, 0));
  const delta = msUntilNextRun(justAfter);
  assert.ok(delta > 23 * 3600 * 1000 && delta <= 24 * 3600 * 1000, `expected ~24h, got ${delta}ms`);

  // Mid-day: less than a day until midnight + 5min UTC.
  const midday = new Date(Date.UTC(2026, 4, 12, 14, 0, 0, 0));
  const midDelta = msUntilNextRun(midday);
  assert.ok(midDelta > 9 * 3600 * 1000 && midDelta < 11 * 3600 * 1000, `expected ~10h, got ${midDelta}ms`);
});

async function withTempDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-summary-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  try {
    await fn(db);
  } finally {
    // Close the SQLite handle before removing the dir: on Windows an open
    // file can't be unlinked, so a lingering connection makes rmSync throw
    // EPERM. retryDelay/maxRetries ride out any residual transient lock.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function seedActivity(
  db: DB,
  args: {
    mcUsername?: string;
    kind: "join" | "leave" | "death" | "advancement" | "broadcast";
    at: string;
    dedupeKey: string;
    payload?: unknown;
  },
): void {
  insertActivityEvent(db, {
    kind: args.kind,
    ts: new Date(args.at),
    dedupeKey: args.dedupeKey,
    mcUsername: args.mcUsername ?? null,
    payload: args.payload,
  });
}

let uuidCounter = 0;
function nextUuid(): string {
  uuidCounter += 1;
  const hex = uuidCounter.toString(16).padStart(8, "0");
  return `${hex}-0000-0000-0000-000000000000`;
}

function seedStats(
  db: DB,
  args: {
    mcUsername: string;
    playTimeTicks?: number;
    deaths?: number;
    mobKills?: number;
    distanceCm?: number;
    blocksMined?: number;
  },
): void {
  const lower = args.mcUsername.toLowerCase();
  db.insert(mcPlayerStats)
    .values({
      mcUuid: nextUuid(),
      mcUsernameLower: lower,
      playTimeTicks: args.playTimeTicks ?? 0,
      deaths: args.deaths ?? 0,
      mobKills: args.mobKills ?? 0,
      distanceCm: args.distanceCm ?? 0,
      blocksMined: args.blocksMined ?? 0,
      updatedAt: new Date(),
    })
    .run();
}

function updateStats(
  db: DB,
  mcUsername: string,
  args: {
    playTimeTicks?: number;
    deaths?: number;
    mobKills?: number;
    distanceCm?: number;
    blocksMined?: number;
  },
): void {
  const lower = mcUsername.toLowerCase();
  const existing = db
    .select()
    .from(mcPlayerStats)
    .where(eq(mcPlayerStats.mcUsernameLower, lower))
    .get();
  if (!existing) {
    seedStats(db, { mcUsername, ...args });
    return;
  }
  db.update(mcPlayerStats)
    .set({
      playTimeTicks: args.playTimeTicks ?? existing.playTimeTicks,
      deaths: args.deaths ?? existing.deaths,
      mobKills: args.mobKills ?? existing.mobKills,
      distanceCm: args.distanceCm ?? existing.distanceCm,
      blocksMined: args.blocksMined ?? existing.blocksMined,
      updatedAt: new Date(),
    })
    .where(eq(mcPlayerStats.mcUsernameLower, lower))
    .run();
}

function seedDailySummary(
  db: DB,
  date: string,
  scope: string,
  payload: PlayerSummary,
): void {
  db.insert(dailySummaries)
    .values({
      date,
      scope,
      payloadJson: JSON.stringify(payload),
      generatedAt: new Date(),
    })
    .run();
}
