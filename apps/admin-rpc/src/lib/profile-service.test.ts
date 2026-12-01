import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { insertActivityEvent } from "@beacon/shared/activity-service";
import { getPlayerProfile } from "@beacon/shared/profile-service";
import {
  mcPlayerPresence,
  mcPlayerStats,
  user,
  userProfile,
} from "@beacon/shared/db";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";

test("getPlayerProfile returns null for a username with no presence, link, or activity", async () => {
  await withTempDb(async (db) => {
    const profile = getPlayerProfile(db, { mcUsernameLower: "ghost" });
    assert.equal(profile, null);
  });
});

test("getPlayerProfile populates presence + counts + recent activity for a known player", async () => {
  await withTempDb(async (db) => {
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
    seedPresence(db, { mcUsername: "Luis", mcUuid: uuid, online: true });
    seedActivity(db, {
      mcUsername: "Luis",
      mcUuid: uuid,
      kind: "advancement",
      dedupeKey: "adv:1",
    });
    seedActivity(db, {
      mcUsername: "Luis",
      mcUuid: uuid,
      kind: "advancement",
      dedupeKey: "adv:2",
    });
    seedActivity(db, {
      mcUsername: "Luis",
      mcUuid: uuid,
      kind: "death",
      dedupeKey: "death:1",
    });
    seedActivity(db, {
      mcUsername: "Luis",
      mcUuid: uuid,
      kind: "join",
      dedupeKey: "join:1",
    });

    const profile = getPlayerProfile(db, { mcUsernameLower: "luis" });
    assert.ok(profile, "expected a populated profile");
    assert.equal(profile.mcUsername, "Luis");
    assert.equal(profile.mcUsernameLower, "luis");
    assert.equal(profile.mcUuid, uuid);
    assert.equal(profile.presence?.online, true);
    assert.equal(profile.linkedUser, null);
    assert.deepEqual(profile.counts, {
      advancements: 2,
      deaths: 1,
      joins: 1,
    });
    assert.equal(profile.recentActivity.events.length, 4);
    // No stats row seeded: the totals card renders its empty state.
    assert.equal(profile.stats, null);
  });
});

test("getPlayerProfile attaches lifetime stats matched by uuid", async () => {
  await withTempDb(async (db) => {
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
    seedPresence(db, { mcUsername: "Luis", mcUuid: uuid });
    seedStats(db, {
      mcUuid: uuid,
      mcUsernameLower: "luis",
      playTimeTicks: 10_245_600,
      deaths: 27,
      mobKills: 1_247,
      distanceCm: 31_200_000,
      blocksMined: 84_120,
    });

    const profile = getPlayerProfile(db, { mcUsernameLower: "luis" });
    assert.ok(profile);
    assert.equal(profile.stats?.playTimeTicks, 10_245_600);
    assert.equal(profile.stats?.deaths, 27);
    assert.equal(profile.stats?.mobKills, 1_247);
    assert.equal(profile.stats?.distanceCm, 31_200_000);
    assert.equal(profile.stats?.blocksMined, 84_120);
  });
});

test("getPlayerProfile falls back to the username-lower index when uuid is unknown", async () => {
  await withTempDb(async (db) => {
    // Presence carries no uuid; the stats row was ingested with one.
    seedPresence(db, { mcUsername: "Sophia", mcUuid: null });
    seedStats(db, {
      mcUuid: "11111111-1111-1111-1111-111111111111",
      mcUsernameLower: "sophia",
      playTimeTicks: 7_106_400,
      deaths: 41,
      mobKills: 634,
      distanceCm: 12_450_000,
      blocksMined: 29_870,
    });

    const profile = getPlayerProfile(db, { mcUsernameLower: "sophia" });
    assert.ok(profile);
    assert.equal(profile.stats?.mobKills, 634);
  });
});

test("getPlayerProfile resolves a linked user even when Minecraft login stored different casing", async () => {
  await withTempDb(async (db) => {
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
    seedPresence(db, { mcUsername: "Luis", mcUuid: uuid });
    // Stored with all-caps casing but URL/lookup is lowercase.
    seedApprovedUser(db, {
      userId: "u-luis",
      mcUsername: "LUIS",
      username: "luis",
    });

    const profile = getPlayerProfile(db, { mcUsernameLower: "luis" });
    assert.ok(profile);
    assert.equal(profile.linkedUser?.userId, "u-luis");
    assert.equal(profile.linkedUser?.status, "approved");
  });
});

test("getPlayerProfile surfaces a presence row even with zero activity (just-seen player)", async () => {
  await withTempDb(async (db) => {
    seedPresence(db, { mcUsername: "Newcomer", mcUuid: null });

    const profile = getPlayerProfile(db, { mcUsernameLower: "newcomer" });
    assert.ok(profile);
    assert.equal(profile.mcUsername, "Newcomer");
    assert.deepEqual(profile.counts, { advancements: 0, deaths: 0, joins: 0 });
    assert.equal(profile.recentActivity.events.length, 0);
    assert.equal(profile.linkedUser, null);
  });
});

test("getPlayerProfile clamps activityLimit to a sensible range", async () => {
  await withTempDb(async (db) => {
    const uuid = "11111111-1111-1111-1111-111111111111";
    seedPresence(db, { mcUsername: "Spammer", mcUuid: uuid });
    for (let i = 0; i < 5; i += 1) {
      seedActivity(db, {
        mcUsername: "Spammer",
        mcUuid: uuid,
        kind: "join",
        dedupeKey: `join:${i}`,
      });
    }

    const tiny = getPlayerProfile(db, {
      mcUsernameLower: "spammer",
      activityLimit: 2,
    });
    assert.equal(tiny?.recentActivity.events.length, 2);

    // 0 is treated as "use default", not "show nothing": guards against
    // accidentally hiding the activity feed via a bad query string.
    const fallback = getPlayerProfile(db, {
      mcUsernameLower: "spammer",
      activityLimit: 0,
    });
    assert.equal(fallback?.recentActivity.events.length, 5);
  });
});

async function withTempDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-profile-test-"));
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

function seedPresence(
  db: DB,
  args: {
    mcUsername: string;
    mcUuid: string | null;
    online?: boolean;
  },
): void {
  const now = new Date();
  db.insert(mcPlayerPresence)
    .values({
      mcUsernameLower: args.mcUsername.toLowerCase(),
      mcUsername: args.mcUsername,
      mcUuid: args.mcUuid,
      firstSeenAt: now,
      lastSeenAt: now,
      online: args.online ?? false,
    })
    .run();
}

function seedStats(
  db: DB,
  args: {
    mcUuid: string;
    mcUsernameLower: string | null;
    playTimeTicks: number;
    deaths: number;
    mobKills: number;
    distanceCm: number;
    blocksMined: number;
  },
): void {
  db.insert(mcPlayerStats)
    .values({
      mcUuid: args.mcUuid,
      mcUsernameLower: args.mcUsernameLower,
      playTimeTicks: args.playTimeTicks,
      deaths: args.deaths,
      mobKills: args.mobKills,
      distanceCm: args.distanceCm,
      blocksMined: args.blocksMined,
      updatedAt: new Date(),
    })
    .run();
}

function seedActivity(
  db: DB,
  args: {
    mcUsername: string;
    mcUuid: string | null;
    kind: "join" | "leave" | "death" | "advancement" | "broadcast";
    dedupeKey: string;
  },
): void {
  insertActivityEvent(db, {
    kind: args.kind,
    ts: new Date(),
    dedupeKey: args.dedupeKey,
    mcUsername: args.mcUsername,
    mcUuid: args.mcUuid,
  });
}

function seedApprovedUser(
  db: DB,
  args: {
    userId: string;
    mcUsername: string;
    username: string;
  },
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
