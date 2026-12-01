import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import {
  insertActivityEvent,
  listActivityEvents,
} from "@beacon/shared/activity-service";
import { mcPlayerPresence, user, userProfile } from "@beacon/shared/db";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import {
  normalizeUuid,
  parseAdvancementJson,
  scanAdvancements,
} from "./advancement-ingest.js";

test("normalizeUuid produces the canonical hyphenated form from either shape", () => {
  assert.equal(
    normalizeUuid("abcdef0123456789abcdef0123456789"),
    "abcdef01-2345-6789-abcd-ef0123456789",
  );
  assert.equal(
    normalizeUuid("ABCDEF01-2345-6789-abcd-ef0123456789"),
    "abcdef01-2345-6789-abcd-ef0123456789",
  );
});

test("parseAdvancementJson picks only `done: true` advancements with namespaced keys", () => {
  const raw = {
    "minecraft:story/mine_stone": {
      done: true,
      criteria: { get_stone: "2026-05-10 09:00:00 +0000" },
    },
    "minecraft:husbandry/breed_an_animal": {
      done: false,
      criteria: {},
    },
    "minecraft:story/mine_diamond": {
      done: true,
      criteria: {
        get_diamond: "2026-05-11 10:00:00 +0000",
        // Multi-criterion advancement: take the latest timestamp.
        another: "2026-05-11 12:30:00 +0000",
      },
    },
    DataVersion: 3955,
  };
  const parsed = parseAdvancementJson("uuid-1", raw);
  assert.equal(parsed.completed.length, 2);
  const keys = parsed.completed.map((c) => c.key).sort();
  assert.deepEqual(keys, [
    "minecraft:story/mine_diamond",
    "minecraft:story/mine_stone",
  ]);
  const diamond = parsed.completed.find(
    (c) => c.key === "minecraft:story/mine_diamond",
  );
  assert.equal(
    diamond?.completedAt?.toISOString(),
    "2026-05-11T12:30:00.000Z",
  );
});

test("scanAdvancements ingests completed advancements and is idempotent on re-run", async () => {
  await withTempDb(async (db) => {
    const dir = mkdtempSync(join(tmpdir(), "mc-adv-test-"));
    seedPresence(db, {
      mcUuid: "abcdef01-2345-6789-abcd-ef0123456789",
      mcUsername: "Luis",
    });
    writeFileSync(
      join(dir, "abcdef01-2345-6789-abcd-ef0123456789.json"),
      JSON.stringify({
        "minecraft:story/mine_stone": {
          done: true,
          criteria: { get_stone: "2026-05-10 09:00:00 +0000" },
        },
        "minecraft:adventure/sleep_in_bed": {
          done: true,
          criteria: { slept_in_bed: "2026-05-10 22:15:00 +0000" },
        },
      }),
    );

    const first = await scanAdvancements({ db, advancementsDir: dir });
    assert.equal(first.filesScanned, 1);
    assert.equal(first.eventsInserted, 2);

    const page = listActivityEvents(db, { kinds: ["advancement"] });
    assert.equal(page.events.length, 2);
    const stone = page.events.find(
      (e) =>
        typeof e.payload === "object" &&
        e.payload !== null &&
        (e.payload as { key?: string }).key === "minecraft:story/mine_stone",
    );
    assert.equal(stone?.mcUsername, "Luis");
    assert.equal(
      stone?.mcUuid,
      "abcdef01-2345-6789-abcd-ef0123456789",
    );

    // Re-running the same scan must produce zero new rows even though the
    // ts/payload would otherwise change: that's the backfill-safe contract.
    const second = await scanAdvancements({ db, advancementsDir: dir });
    assert.equal(second.eventsInserted, 0);
    const after = listActivityEvents(db, { kinds: ["advancement"] });
    assert.equal(after.events.length, 2);

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});

test("scanAdvancements records mcUuid even when presence has no name (unknown player)", async () => {
  await withTempDb(async (db) => {
    const dir = mkdtempSync(join(tmpdir(), "mc-adv-test-"));
    writeFileSync(
      join(dir, "11111111-1111-1111-1111-111111111111.json"),
      JSON.stringify({
        "minecraft:adventure/kill_a_mob": {
          done: true,
          criteria: { killed: "2026-05-09 14:00:00 +0000" },
        },
      }),
    );

    const stats = await scanAdvancements({ db, advancementsDir: dir });
    assert.equal(stats.eventsInserted, 1);

    const page = listActivityEvents(db, { kinds: ["advancement"] });
    const event = page.events[0]!;
    assert.equal(event.mcUsername, null);
    assert.equal(event.mcUuid, "11111111-1111-1111-1111-111111111111");
    assert.equal(event.actorLink, null);

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});

test("scanAdvancements skips a missing directory without crashing", async () => {
  await withTempDb(async (db) => {
    const stats = await scanAdvancements({
      db,
      advancementsDir: "/nonexistent/path/never",
    });
    assert.deepEqual(stats, {
      filesScanned: 0,
      filesSkipped: 0,
      eventsInserted: 0,
    });
  });
});

test("read-time resolution excludes pending/revoked users so they aren't surfaced as the named actor", async () => {
  await withTempDb(async (db) => {
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
    seedPresence(db, { mcUuid: uuid, mcUsername: "Luis" });
    const dir = mkdtempSync(join(tmpdir(), "mc-adv-test-"));
    writeFileSync(
      join(dir, `${uuid}.json`),
      JSON.stringify({
        "minecraft:story/mine_stone": {
          done: true,
          criteria: { get_stone: "2026-05-10 09:00:00 +0000" },
        },
      }),
    );
    await scanAdvancements({ db, advancementsDir: dir });

    // Pending user with the matching Minecraft login must NOT surface as the
    // actor: approval gates public attribution.
    seedUserProfile(db, {
      userId: "u-pending",
      email: "pending@example.com",
      mcUsername: "Luis",
      status: "pending",
    });
    const stillNull = listActivityEvents(db, { kinds: ["advancement"] });
    assert.equal(stillNull.events[0]?.actorLink, null);

    // Revoke them: still no link.
    setUserStatus(db, { userId: "u-pending", status: "revoked" });
    const revokedRead = listActivityEvents(db, { kinds: ["advancement"] });
    assert.equal(revokedRead.events[0]?.actorLink, null);

    // Approve them: same row now resolves without any backfill.
    setUserStatus(db, { userId: "u-pending", status: "approved" });
    const resolved = listActivityEvents(db, { kinds: ["advancement"] });
    assert.equal(resolved.events[0]?.actorLink?.userId, "u-pending");
    assert.equal(resolved.events[0]?.actorLink?.status, "approved");

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});

test("listActivityEvents resolves actorLink for approved users at read time", async () => {
  await withTempDb(async (db) => {
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
    seedPresence(db, { mcUuid: uuid, mcUsername: "Luis" });
    // No userProfile yet: first scan should produce events without a link.
    const dir = mkdtempSync(join(tmpdir(), "mc-adv-test-"));
    writeFileSync(
      join(dir, `${uuid}.json`),
      JSON.stringify({
        "minecraft:story/mine_stone": {
          done: true,
          criteria: { get_stone: "2026-05-10 09:00:00 +0000" },
        },
      }),
    );
    await scanAdvancements({ db, advancementsDir: dir });

    const before = listActivityEvents(db, { kinds: ["advancement"] });
    assert.equal(before.events[0]?.actorLink, null);

    // User links Minecraft login *after* the event was recorded: read-time
    // resolution should now surface the link without any backfill.
    seedApprovedUser(db, {
      userId: "u-luis",
      email: "luis@example.com",
      mcUsername: "Luis",
    });
    const after = listActivityEvents(db, { kinds: ["advancement"] });
    assert.equal(after.events[0]?.actorLink?.userId, "u-luis");

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});

async function withTempDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-activity-test-"));
  const dbPath = join(dir, "db.sqlite");
  mkdirSync(dir, { recursive: true });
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
  args: { mcUsername: string; mcUuid: string },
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

function seedApprovedUser(
  db: DB,
  args: { userId: string; email: string; mcUsername: string },
): void {
  seedUserProfile(db, { ...args, status: "approved" });
}

function seedUserProfile(
  db: DB,
  args: {
    userId: string;
    email: string;
    mcUsername: string;
    status: "pending" | "approved" | "revoked";
  },
): void {
  const now = new Date();
  db.insert(user)
    .values({
      id: args.userId,
      name: args.mcUsername,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(userProfile)
    .values({
      userId: args.userId,
      role: "player",
      status: args.status,
      mcUsername: args.mcUsername,
      mcSyncStatus: args.status === "approved" ? "synced" : "pending",
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

function setUserStatus(
  db: DB,
  args: { userId: string; status: "pending" | "approved" | "revoked" },
): void {
  db.update(userProfile)
    .set({ status: args.status, updatedAt: new Date() })
    .where(eq(userProfile.userId, args.userId))
    .run();
}

test("activity inserts inside a db.transaction roll back together with their batch", async () => {
  await withTempDb(async (db) => {
    // Two inserts share a transaction; the second throws. Neither should
    // persist: this locks in that `insertActivityEvent` operates on the
    // transaction handle passed in, not a module-level db.
    assert.throws(() => {
      db.transaction((tx) => {
        const txDb = tx as unknown as DB;
        insertActivityEvent(txDb, {
          kind: "join",
          ts: new Date(),
          dedupeKey: "tx:test:a",
          mcUsername: "Steve",
        });
        insertActivityEvent(txDb, {
          kind: "join",
          ts: new Date(),
          dedupeKey: "tx:test:b",
          mcUsername: "Alex",
        });
        throw new Error("boom");
      });
    });

    const page = listActivityEvents(db, { limit: 50 });
    assert.equal(page.events.length, 0);
  });
});
