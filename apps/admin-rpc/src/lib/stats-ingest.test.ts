import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { mcPlayerPresence, mcPlayerStats } from "@beacon/shared/db";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import { parseStatsJson, scanStats } from "./stats-ingest.js";

test("parseStatsJson extracts headline counters from minecraft:custom + buckets", () => {
  const raw = {
    stats: {
      "minecraft:custom": {
        "minecraft:play_time": 24_000, // 20 minutes (60s * 20 ticks)
        "minecraft:deaths": 4,
        "minecraft:mob_kills": 17,
        "minecraft:walk_one_cm": 50_000,
        "minecraft:sprint_one_cm": 30_000,
        "minecraft:climb_one_cm": 1_000,
      },
      "minecraft:mined": {
        "minecraft:stone": 120,
        "minecraft:dirt": 8,
      },
      "minecraft:killed": {
        "minecraft:zombie": 11,
        "minecraft:skeleton": 6,
      },
    },
    DataVersion: 4189,
  };

  const parsed = parseStatsJson("abcdef01-2345-6789-abcd-ef0123456789", raw);
  assert.deepEqual(parsed, {
    mcUuid: "abcdef01-2345-6789-abcd-ef0123456789",
    playTimeTicks: 24_000,
    deaths: 4,
    mobKills: 17, // custom counter wins; killed bucket is the fallback
    distanceCm: 81_000,
    blocksMined: 128,
  });
});

test("parseStatsJson falls back to summed killed bucket when minecraft:mob_kills is absent", () => {
  const raw = {
    stats: {
      "minecraft:custom": { "minecraft:play_time": 1000 },
      "minecraft:killed": {
        "minecraft:cow": 3,
        "minecraft:pig": 2,
      },
    },
  };
  const parsed = parseStatsJson("uuid-1", raw);
  assert.equal(parsed.mobKills, 5);
});

test("parseStatsJson honours the legacy minecraft:play_one_minute key", () => {
  const raw = {
    stats: {
      "minecraft:custom": { "minecraft:play_one_minute": 12_000 },
    },
  };
  const parsed = parseStatsJson("uuid-1", raw);
  assert.equal(parsed.playTimeTicks, 12_000);
});

test("parseStatsJson returns zeros for malformed input without throwing", () => {
  assert.equal(parseStatsJson("u", null).playTimeTicks, 0);
  assert.equal(parseStatsJson("u", "not an object" as unknown).deaths, 0);
  assert.equal(parseStatsJson("u", { stats: 42 }).mobKills, 0);
  assert.equal(
    parseStatsJson("u", { stats: { "minecraft:custom": "not-a-bucket" } })
      .blocksMined,
    0,
  );
});

test("scanStats UPSERTs one row per player and re-scanning leaves the count unchanged", async () => {
  await withTempDb(async (db) => {
    const dir = mkdtempSync(join(tmpdir(), "mc-stats-test-"));
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
    seedPresence(db, { mcUuid: uuid, mcUsername: "Luis" });

    writeFileSync(
      join(dir, `${uuid}.json`),
      JSON.stringify({
        stats: {
          "minecraft:custom": {
            "minecraft:play_time": 1000,
            "minecraft:deaths": 2,
          },
        },
      }),
    );

    const first = await scanStats({ db, statsDir: dir });
    assert.equal(first.filesScanned, 1);
    assert.equal(first.rowsUpserted, 1);

    const rowsAfterFirst = db.select().from(mcPlayerStats).all();
    assert.equal(rowsAfterFirst.length, 1);
    assert.equal(rowsAfterFirst[0]!.deaths, 2);
    assert.equal(rowsAfterFirst[0]!.mcUsernameLower, "luis");

    // Re-scan an unchanged file: row count stays at 1, values unchanged.
    const second = await scanStats({ db, statsDir: dir });
    assert.equal(second.rowsUpserted, 1); // upsert always writes; idempotency is in row count
    const rowsAfterSecond = db.select().from(mcPlayerStats).all();
    assert.equal(rowsAfterSecond.length, 1);
    assert.equal(rowsAfterSecond[0]!.deaths, 2);

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});

test("scanStats updates the row in place when the file mutates (upsert, not stale-snapshot)", async () => {
  await withTempDb(async (db) => {
    const dir = mkdtempSync(join(tmpdir(), "mc-stats-test-"));
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";

    writeFileSync(
      join(dir, `${uuid}.json`),
      JSON.stringify({
        stats: {
          "minecraft:custom": { "minecraft:play_time": 1000 },
        },
      }),
    );
    await scanStats({ db, statsDir: dir });

    const before = db
      .select()
      .from(mcPlayerStats)
      .where(eq(mcPlayerStats.mcUuid, uuid))
      .get();
    assert.equal(before?.playTimeTicks, 1000);

    // Player gained 5 minutes of playtime; file rewritten.
    writeFileSync(
      join(dir, `${uuid}.json`),
      JSON.stringify({
        stats: {
          "minecraft:custom": { "minecraft:play_time": 7_000 },
        },
      }),
    );
    await scanStats({ db, statsDir: dir });

    const rows = db.select().from(mcPlayerStats).all();
    assert.equal(rows.length, 1, "still exactly one row per uuid");
    assert.equal(rows[0]!.playTimeTicks, 7_000, "row updated, not stale");

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});

test("scanStats records stats even when no presence row exists (unknown player)", async () => {
  await withTempDb(async (db) => {
    const dir = mkdtempSync(join(tmpdir(), "mc-stats-test-"));
    const uuid = "11111111-1111-1111-1111-111111111111";
    writeFileSync(
      join(dir, `${uuid}.json`),
      JSON.stringify({
        stats: {
          "minecraft:custom": { "minecraft:play_time": 500 },
        },
      }),
    );

    await scanStats({ db, statsDir: dir });
    const row = db
      .select()
      .from(mcPlayerStats)
      .where(eq(mcPlayerStats.mcUuid, uuid))
      .get();
    assert.equal(row?.mcUsernameLower, null);
    assert.equal(row?.playTimeTicks, 500);

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});

test("scanStats skips a missing directory without crashing", async () => {
  await withTempDb(async (db) => {
    const stats = await scanStats({ db, statsDir: "/nonexistent/path/never" });
    assert.deepEqual(stats, {
      filesScanned: 0,
      filesSkipped: 0,
      rowsUpserted: 0,
    });
  });
});

async function withTempDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-stats-db-"));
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

function seedPresence(
  db: DB,
  args: { mcUuid: string; mcUsername: string },
): void {
  const now = new Date();
  db.insert(mcPlayerPresence)
    .values({
      mcUsernameLower: args.mcUsername.toLowerCase(),
      mcUsername: args.mcUsername,
      mcUuid: args.mcUuid,
      firstSeenAt: now,
      lastSeenAt: now,
      online: false,
    })
    .run();
}
