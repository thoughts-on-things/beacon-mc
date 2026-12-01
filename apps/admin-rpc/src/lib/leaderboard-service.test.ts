import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { insertActivityEvent } from "@beacon/shared/activity-service";
import {
  formatDistance,
  formatPlaytime,
  getLeaderboards,
} from "@beacon/shared/leaderboard-service";
import {
  mcPlayerPresence,
  mcPlayerStats,
  user,
  userProfile,
} from "@beacon/shared/db";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";

test("formatPlaytime renders ticks as h/m", () => {
  assert.equal(formatPlaytime(0), "0m");
  assert.equal(formatPlaytime(20 * 60), "1m");
  assert.equal(formatPlaytime(20 * 60 * 65), "1h 5m");
  assert.equal(formatPlaytime(20 * 60 * 60), "1h");
});

test("formatDistance scales cm → m → km", () => {
  assert.equal(formatDistance(0), "0 m");
  assert.equal(formatDistance(450), "450 cm");
  assert.equal(formatDistance(12_345), "123 m");
  assert.equal(formatDistance(150_000), "1.5 km");
});

test("getLeaderboards ranks players, ties share a rank, zero values omitted", async () => {
  await withTempDb(async (db) => {
    seedStats(db, { mcUsername: "Alpha", playTimeTicks: 3_000, deaths: 5 });
    seedStats(db, { mcUsername: "Bravo", playTimeTicks: 3_000, deaths: 2 }); // tie on playtime
    seedStats(db, { mcUsername: "Charlie", playTimeTicks: 1_000, deaths: 5 }); // tie on deaths
    seedStats(db, { mcUsername: "Quiet", playTimeTicks: 0, deaths: 0 }); // omitted

    const boards = getLeaderboards(db);

    // Playtime: Alpha and Bravo tie at rank 1, Charlie at rank 2.
    assert.deepEqual(
      boards.playtime.entries.map((e) => ({
        rank: e.rank,
        name: e.mcUsername,
      })),
      [
        { rank: 1, name: "Alpha" },
        { rank: 1, name: "Bravo" },
        { rank: 2, name: "Charlie" },
      ],
    );

    // Deaths: Alpha and Charlie tie at rank 1, Bravo at rank 2.
    assert.deepEqual(
      boards.deaths.entries.map((e) => ({ rank: e.rank, name: e.mcUsername })),
      [
        { rank: 1, name: "Alpha" },
        { rank: 1, name: "Charlie" },
        { rank: 2, name: "Bravo" },
      ],
    );

    // Quiet (all zeros) never appears.
    for (const board of Object.values(boards)) {
      assert.equal(
        board.entries.find((e) => e.mcUsername === "Quiet"),
        undefined,
      );
    }
  });
});

test("getLeaderboards surfaces linked-account info when an approved user has Minecraft login", async () => {
  await withTempDb(async (db) => {
    seedStats(db, { mcUsername: "Luis", playTimeTicks: 5_000 });
    seedApprovedUser(db, {
      userId: "u-luis",
      username: "luis",
      mcUsername: "Luis",
    });

    const boards = getLeaderboards(db);
    const luis = boards.playtime.entries[0]!;
    assert.equal(luis.linked?.userId, "u-luis");
    assert.equal(luis.linked?.role, "player");
    assert.equal(luis.linked?.status, "approved");
  });
});

test("getLeaderboards.advancements counts activity events and ranks ties", async () => {
  await withTempDb(async (db) => {
    seedActivity(db, { mcUsername: "Alpha", dedupeKey: "a:1" });
    seedActivity(db, { mcUsername: "Alpha", dedupeKey: "a:2" });
    seedActivity(db, { mcUsername: "Bravo", dedupeKey: "b:1" });
    seedActivity(db, { mcUsername: "Bravo", dedupeKey: "b:2" });
    seedActivity(db, { mcUsername: "Charlie", dedupeKey: "c:1" });

    const boards = getLeaderboards(db);
    assert.deepEqual(
      boards.advancements.entries.map((e) => ({
        rank: e.rank,
        name: e.mcUsername,
        value: e.value,
      })),
      [
        { rank: 1, name: "Alpha", value: 2 },
        { rank: 1, name: "Bravo", value: 2 },
        { rank: 2, name: "Charlie", value: 1 },
      ],
    );
  });
});

test("getLeaderboards.distance formats the display string in km/m", async () => {
  await withTempDb(async (db) => {
    seedStats(db, { mcUsername: "Walker", distanceCm: 250_000 });
    seedStats(db, { mcUsername: "Strider", distanceCm: 4_500 });

    const boards = getLeaderboards(db);
    assert.equal(boards.distance.entries[0]!.display, "2.5 km");
    assert.equal(boards.distance.entries[1]!.display, "45 m");
  });
});

test("getLeaderboards returns empty boards on a fresh DB", async () => {
  await withTempDb(async (db) => {
    const boards = getLeaderboards(db);
    for (const board of Object.values(boards)) {
      assert.equal(board.entries.length, 0);
    }
  });
});

async function withTempDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-leaderboard-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  try {
    await fn(db);
  } finally {
    // Close the SQLite handle before removing the dir: on Windows an open
    // file can't be unlinked, so a lingering connection makes rmSync throw EPERM.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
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
  const uuid = nextUuid();
  const lower = args.mcUsername.toLowerCase();
  const now = new Date();
  db.insert(mcPlayerPresence)
    .values({
      mcUsernameLower: lower,
      mcUsername: args.mcUsername,
      mcUuid: uuid,
      firstSeenAt: now,
      lastSeenAt: now,
      online: false,
    })
    .run();
  db.insert(mcPlayerStats)
    .values({
      mcUuid: uuid,
      mcUsernameLower: lower,
      playTimeTicks: args.playTimeTicks ?? 0,
      deaths: args.deaths ?? 0,
      mobKills: args.mobKills ?? 0,
      distanceCm: args.distanceCm ?? 0,
      blocksMined: args.blocksMined ?? 0,
      updatedAt: now,
    })
    .run();
}

function seedActivity(
  db: DB,
  args: { mcUsername: string; dedupeKey: string },
): void {
  insertActivityEvent(db, {
    kind: "advancement",
    ts: new Date(),
    dedupeKey: args.dedupeKey,
    mcUsername: args.mcUsername,
  });
}

function seedApprovedUser(
  db: DB,
  args: { userId: string; username: string; mcUsername: string },
): void {
  const now = new Date();
  db.insert(user)
    .values({
      id: args.userId,
      name: args.username,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(userProfile)
    .values({
      userId: args.userId,
      role: "player",
      status: "approved",
      mcUsername: args.mcUsername,
      mcSyncStatus: "synced",
      createdAt: now,
      updatedAt: now,
    })
    .run();
}
