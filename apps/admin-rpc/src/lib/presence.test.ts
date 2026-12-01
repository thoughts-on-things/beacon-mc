import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import { user, userProfile } from "@beacon/shared/db";
import type { MinecraftServerStatus } from "@beacon/shared/server-status";
import {
  __resetPresenceCacheForTests,
  defaultFetchOnline,
  getServerPresence,
  parseListUuids,
} from "./presence.js";

function onlineStatus(
  names: string[],
): MinecraftServerStatus {
  return {
    status: "online",
    source: "ping",
    sleeping: false,
    stealth: false,
    checkedAt: new Date().toISOString(),
    latencyMs: 5,
    version: { name: "1.21.4", protocol: 765 },
    motd: null,
    players: {
      online: names.length,
      max: 20,
      sample: names.map((name) => ({ name })),
    },
    error: null,
    diagnostics: { host: "mc", port: 25565, timeoutMs: 2500 },
  };
}

test("parseListUuids extracts names and uuids from Paper output", () => {
  const reply =
    "There are 2 of a max of 20 players online: Steve (8667ba71-b85a-4004-af54-457a9734eed7), Alex (069a79f4-44e9-4726-a5be-fca90e38aaf5)";
  const players = parseListUuids(reply);
  assert.equal(players.length, 2);
  assert.equal(players[0]?.mcUsername, "Steve");
  assert.equal(players[0]?.mcUuid, "8667ba71-b85a-4004-af54-457a9734eed7");
  assert.equal(players[1]?.mcUsername, "Alex");
});

test("parseListUuids handles vanilla output without uuids", () => {
  const reply = "There are 1 of a max of 20 players online: Steve";
  const players = parseListUuids(reply);
  assert.deepEqual(players, [{ mcUsername: "Steve", mcUuid: null }]);
});

test("parseListUuids keeps Floodgate-prefixed Bedrock players", () => {
  const reply =
    "There are 2 of a max of 20 players online: Steve (8667ba71-b85a-4004-af54-457a9734eed7), .BedrockAlex (00000000-0000-0000-0009-01f64f65c7c3)";
  assert.deepEqual(parseListUuids(reply), [
    { mcUsername: "Steve", mcUuid: "8667ba71-b85a-4004-af54-457a9734eed7" },
    { mcUsername: ".BedrockAlex", mcUuid: "00000000-0000-0000-0009-01f64f65c7c3" },
  ]);
});

test("parseListUuids returns empty when nobody online", () => {
  assert.deepEqual(
    parseListUuids("There are 0 of a max of 20 players online:"),
    [],
  );
});

test("defaultFetchOnline uses `list uuids` on a plugin loader", async () => {
  let rconCalls = 0;
  const sample = await defaultFetchOnline("plugin", {
    rconList: async () => {
      rconCalls += 1;
      return "There are 1 of a max of 20 players online: Steve (8667ba71-b85a-4004-af54-457a9734eed7)";
    },
    queryStatus: async () => {
      throw new Error("status ping should not run when RCON answers");
    },
  });
  assert.equal(rconCalls, 1);
  assert.equal(sample?.source, "rcon");
  assert.equal(sample?.players[0]?.mcUsername, "Steve");
});

test("defaultFetchOnline skips `list uuids` on a non-plugin loader", async () => {
  for (const kind of ["mod", "vanilla"] as const) {
    let rconCalls = 0;
    const sample = await defaultFetchOnline(kind, {
      rconList: async () => {
        rconCalls += 1;
        return "";
      },
      queryStatus: async () => onlineStatus(["Steve", "Alex"]),
    });
    assert.equal(rconCalls, 0, `${kind}: no list uuids issued`);
    assert.equal(sample?.source, "status", `${kind}: degrades to status`);
    assert.equal(sample?.players.length, 2, `${kind}: roster still resolves`);
  }
});

test("defaultFetchOnline skips RCON while smart sleep is active", async () => {
  let rconCalls = 0;
  const sample = await defaultFetchOnline("plugin", {
    isPaused: () => true,
    rconList: async () => {
      rconCalls += 1;
      return "";
    },
    queryStatus: async () => ({
      ...onlineStatus([]),
      source: "sleep",
      sleeping: true,
    }),
  });
  assert.equal(rconCalls, 0);
  assert.equal(sample?.source, "status");
  assert.deepEqual(sample?.players, []);
});

test("getServerPresence joins online players with approved users", async () => {
  await withTempDb(async (db) => {
    __resetPresenceCacheForTests();
    seedApprovedUser(db, {
      userId: "u1",
      email: "luis@example.com",
      mcUsername: "LuisPlayer",
    });

    const first = await getServerPresence(db, {
      bypassCache: true,
      fetchVitals: async () => null,
      fetchOnline: async () => ({
        source: "rcon",
        players: [
          {
            mcUsername: "LuisPlayer",
            mcUuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          },
          { mcUsername: "GuestSteve", mcUuid: null },
        ],
      }),
    });

    assert.equal(first.source, "rcon");
    assert.equal(first.online.length, 2);
    const luis = first.online.find((p) => p.mcUsername === "LuisPlayer");
    assert.ok(luis);
    assert.equal(luis?.linked?.userId, "u1");
    assert.equal(luis?.linked?.role, "player");
    const guest = first.online.find((p) => p.mcUsername === "GuestSteve");
    assert.ok(guest);
    assert.equal(guest?.linked, null);
    assert.equal(first.recent.length, 0);
  });
});

test("getServerPresence flips departed players to offline and surfaces them as recent", async () => {
  await withTempDb(async (db) => {
    __resetPresenceCacheForTests();
    const t0 = new Date("2026-05-10T10:00:00.000Z");
    await getServerPresence(db, {
      bypassCache: true,
      now: () => t0,
      fetchVitals: async () => null,
      fetchOnline: async () => ({
        source: "rcon",
        players: [
          { mcUsername: "Steve", mcUuid: null },
          { mcUsername: "Alex", mcUuid: null },
        ],
      }),
    });

    const t1 = new Date("2026-05-10T11:00:00.000Z");
    const after = await getServerPresence(db, {
      bypassCache: true,
      now: () => t1,
      fetchVitals: async () => null,
      fetchOnline: async () => ({
        source: "rcon",
        players: [{ mcUsername: "Steve", mcUuid: null }],
      }),
    });

    assert.equal(after.online.length, 1);
    assert.equal(after.online[0]?.mcUsername, "Steve");
    assert.equal(after.recent.length, 1);
    assert.equal(after.recent[0]?.mcUsername, "Alex");
    assert.equal(after.recent[0]?.online, false);
  });
});

test("getServerPresence marks all offline when the source is unreachable", async () => {
  await withTempDb(async (db) => {
    __resetPresenceCacheForTests();
    await getServerPresence(db, {
      bypassCache: true,
      fetchVitals: async () => null,
      fetchOnline: async () => ({
        source: "rcon",
        players: [{ mcUsername: "Steve", mcUuid: null }],
      }),
    });

    const unreachable = await getServerPresence(db, {
      bypassCache: true,
      fetchOnline: async () => {
        throw new Error("ECONNREFUSED");
      },
    });

    assert.equal(unreachable.source, "unavailable");
    assert.equal(unreachable.error, "ECONNREFUSED");
    assert.equal(unreachable.online.length, 0);
    assert.equal(unreachable.recent.length, 1);
  });
});

test("getServerPresence enriches online RCON players with live vitals", async () => {
  await withTempDb(async (db) => {
    __resetPresenceCacheForTests();
    const presence = await getServerPresence(db, {
      bypassCache: true,
      fetchOnline: async () => ({
        source: "rcon",
        players: [{ mcUsername: "Steve", mcUuid: null }],
      }),
      fetchVitals: async (name) =>
        name === "Steve"
          ? {
              health: 14,
              food: 20,
              xpLevel: 7,
              xpProgress: 0.6,
              dimension: "overworld",
            }
          : null,
    });

    assert.equal(presence.online.length, 1);
    assert.equal(presence.online[0]?.vitals?.health, 14);
    assert.equal(presence.online[0]?.vitals?.xpLevel, 7);
    assert.equal(presence.online[0]?.vitals?.xpProgress, 0.6);
  });
});

test("getServerPresence skips vitals when the roster came from the status fallback", async () => {
  await withTempDb(async (db) => {
    __resetPresenceCacheForTests();
    let vitalsCalls = 0;
    const presence = await getServerPresence(db, {
      bypassCache: true,
      fetchOnline: async () => ({
        source: "status",
        players: [{ mcUsername: "Steve", mcUuid: null }],
      }),
      fetchVitals: async () => {
        vitalsCalls += 1;
        return null;
      },
    });

    assert.equal(vitalsCalls, 0);
    assert.equal(presence.online[0]?.vitals, null);
  });
});

async function withTempDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-presence-test-"));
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

function seedApprovedUser(
  db: DB,
  args: { userId: string; email: string; mcUsername: string },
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
      status: "approved",
      mcUsername: args.mcUsername,
      mcSyncStatus: "synced",
      createdAt: now,
      updatedAt: now,
    })
    .run();
}
