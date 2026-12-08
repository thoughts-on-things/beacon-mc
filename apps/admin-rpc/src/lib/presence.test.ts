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
} from "./presence.js";
import { getLoaderById, type ServerLoader } from "@beacon/shared/server-loader";
import { parsePlayerList } from "./server/vanilla-control.js";

const loader = (id: string): ServerLoader => getLoaderById(id)!;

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

test("defaultFetchOnline asks the server for its UUID roster where the loader has one", async () => {
  let rosterCalls = 0;
  const sample = await defaultFetchOnline(loader("paper"), {
    listPlayers: async () => {
      rosterCalls += 1;
      return parsePlayerList(
        "There are 1 of a max of 20 players online: Steve (8667ba71-b85a-4004-af54-457a9734eed7)",
      );
    },
    queryStatus: async () => {
      throw new Error("status ping should not run when the server answers");
    },
  });
  assert.equal(rosterCalls, 1);
  assert.equal(sample?.source, "control");
  assert.equal(sample?.players[0]?.mcUsername, "Steve");
});

test("defaultFetchOnline skips the UUID roster on loaders without one", async () => {
  for (const kind of ["fabric", "vanilla"] as const) {
    let rosterCalls = 0;
    const sample = await defaultFetchOnline(loader(kind), {
      listPlayers: async () => {
        rosterCalls += 1;
        return parsePlayerList("");
      },
      queryStatus: async () => onlineStatus(["Steve", "Alex"]),
    });
    assert.equal(rosterCalls, 0, `${kind}: no roster asked for`);
    assert.equal(sample?.source, "status", `${kind}: degrades to status`);
    assert.equal(sample?.players.length, 2, `${kind}: roster still resolves`);
  }
});

test("defaultFetchOnline leaves the server alone while smart sleep is active", async () => {
  let rosterCalls = 0;
  const sample = await defaultFetchOnline(loader("paper"), {
    isPaused: () => true,
    listPlayers: async () => {
      rosterCalls += 1;
      return parsePlayerList("");
    },
    queryStatus: async () => ({
      ...onlineStatus([]),
      source: "sleep",
      sleeping: true,
    }),
  });
  assert.equal(rosterCalls, 0);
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
        source: "control",
        players: [
          {
            mcUsername: "LuisPlayer",
            mcUuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          },
          { mcUsername: "GuestSteve", mcUuid: null },
        ],
      }),
    });

    assert.equal(first.source, "control");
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
        source: "control",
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
        source: "control",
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
        source: "control",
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

test("getServerPresence enriches online players with live vitals", async () => {
  await withTempDb(async (db) => {
    __resetPresenceCacheForTests();
    const presence = await getServerPresence(db, {
      bypassCache: true,
      fetchOnline: async () => ({
        source: "control",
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
