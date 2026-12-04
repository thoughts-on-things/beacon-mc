import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { user, userProfile } from "@beacon/shared/db";
import type { McIdentityResult } from "@thoughts-on-things/beacon-minecraft/mc-identity";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import { RconUnavailableError } from "./rcon.js";
import {
  parseWhitelistList,
  reconcileAllowlistOnce,
  startAllowlistReconciler,
} from "./allowlist-reconciler.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-reconciler-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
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

let seq = 0;
function seedUser(
  db: DB,
  args: {
    mcUsername: string | null;
    mcUuid?: string | null;
    status?: "pending" | "approved" | "revoked";
    syncStatus?: "pending" | "synced" | "invalid";
    checkedAt?: Date | null;
    mcEdition?: "java" | "bedrock";
  },
): string {
  const id = `u${seq++}`;
  const mcUuid =
    args.mcUuid === undefined
      ? `00000000-0000-0000-0000-${seq.toString().padStart(12, "0")}`
      : args.mcUuid;
  db.insert(user).values({ id, name: id }).run();
  db.insert(userProfile)
    .values({
      userId: id,
      role: "player",
      status: args.status ?? "approved",
      mcUsername: args.mcUsername,
      mcUuid,
      mcEdition: args.mcEdition ?? "java",
      mcSyncStatus: args.syncStatus ?? "pending",
      mcSyncCheckedAt: args.checkedAt ?? null,
    })
    .run();
  return id;
}

function syncStatusOf(db: DB, userId: string): string {
  return db
    .select({ s: userProfile.mcSyncStatus })
    .from(userProfile)
    .where(eq(userProfile.userId, userId))
    .all()[0]!.s;
}

const found = (name: string): McIdentityResult => ({
  status: "found",
  username: name,
  uuid: "00000000-0000-0000-0000-000000000000",
});

const NOW = new Date("2026-05-30T12:00:00Z");

test("adds approved names missing from the server and marks them synced", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, { mcUsername: "alice" });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list") return "There are no whitelisted players";
        return "Added alice to the whitelist";
      },
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.added, 1);
    assert.equal(summary.synced, 1);
    assert.equal(syncStatusOf(db, id), "synced");
    assert.ok(calls.includes("whitelist add alice"));
  } finally {
    cleanup();
  }
});

test("ignores legacy approved profiles without a verified Minecraft UUID", async () => {
  const { db, cleanup } = withDb();
  try {
    const legacyId = seedUser(db, { mcUsername: "legacy", mcUuid: null });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list")
          return "There is 1 whitelisted player(s): legacy";
        return /remove/.test(cmd) ? "Removed legacy" : "Added";
      },
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.approved, 0);
    assert.equal(summary.removed, 1);
    assert.equal(syncStatusOf(db, legacyId), "invalid");
    assert.ok(calls.includes("whitelist remove legacy"));
  } finally {
    cleanup();
  }
});

test("removes server entries with no matching approved profile", async () => {
  const { db, cleanup } = withDb();
  try {
    seedUser(db, { mcUsername: "alice" });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list")
          return "There are 2 whitelisted player(s): alice, ghost";
        return /remove/.test(cmd) ? "Removed ghost" : "Added";
      },
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.removed, 1);
    assert.ok(calls.includes("whitelist remove ghost"));
    // alice already on server → no add issued.
    assert.ok(!calls.some((c) => c.startsWith("whitelist add")));
  } finally {
    cleanup();
  }
});

test("flags a name with no Minecraft account as invalid and does not add it", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, { mcUsername: "nope123" });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        return "There are no whitelisted players";
      },
      resolveIdentity: async () => ({ status: "unknown", username: "nope123" }),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.invalid, 1);
    assert.equal(summary.added, 0);
    assert.equal(syncStatusOf(db, id), "invalid");
    assert.ok(!calls.some((c) => c.startsWith("whitelist add")));
  } finally {
    cleanup();
  }
});

test("leaves a name pending (retryable) when Mojang can't be reached", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, { mcUsername: "alice" });
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async () => "There are no whitelisted players",
      resolveIdentity: async () => ({ status: "unverified", username: "alice" }),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.pending, 1);
    assert.equal(summary.added, 0);
    assert.equal(syncStatusOf(db, id), "pending");
  } finally {
    cleanup();
  }
});

test("changes nothing when the server is unreachable", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, { mcUsername: "alice" });
    let resolveCalled = false;
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async () => {
        throw new RconUnavailableError("Minecraft server unreachable");
      },
      resolveIdentity: async (n) => {
        resolveCalled = true;
        return found(n);
      },
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.serverReachable, false);
    assert.equal(resolveCalled, false);
    // State untouched: still the seeded default.
    assert.equal(syncStatusOf(db, id), "pending");
  } finally {
    cleanup();
  }
});

test("backs off re-checking a recently-invalid name against Mojang", async () => {
  const { db, cleanup } = withDb();
  try {
    seedUser(db, {
      mcUsername: "nope123",
      syncStatus: "invalid",
      checkedAt: new Date(NOW.getTime() - 60_000), // 1 min ago, within backoff
    });
    let resolveCalled = false;
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async () => "There are no whitelisted players",
      resolveIdentity: async (n) => {
        resolveCalled = true;
        return found(n);
      },
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(resolveCalled, false);
    assert.equal(summary.invalid, 1);
  } finally {
    cleanup();
  }
});

test("offline mode adds names without consulting Mojang", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, { mcUsername: "anyname" });
    let resolveCalled = false;
    const calls: string[] = [];
    await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list") return "There are no whitelisted players";
        return "Added anyname";
      },
      resolveIdentity: async (n) => {
        resolveCalled = true;
        return found(n);
      },
      isOnlineMode: () => false,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(resolveCalled, false);
    assert.equal(syncStatusOf(db, id), "synced");
    assert.ok(calls.includes("whitelist add anyname"));
  } finally {
    cleanup();
  }
});

test("removes a revoked user's name when approved users still exist", async () => {
  const { db, cleanup } = withDb();
  try {
    seedUser(db, { mcUsername: "alice", status: "approved" });
    seedUser(db, { mcUsername: "revoked-name", status: "revoked" });
    seedUser(db, { mcUsername: null, status: "approved" }); // unclaimed, ignored
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list")
          return "There are 2 whitelisted player(s): alice, revoked-name";
        return "Removed revoked-name";
      },
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.approved, 1);
    assert.equal(summary.removed, 1);
    assert.ok(calls.includes("whitelist remove revoked-name"));
  } finally {
    cleanup();
  }
});

test("refuses to clear a populated server when no profiles are approved", async () => {
  const { db, cleanup } = withDb();
  try {
    // Models a fresh/restored DB against a server that still has its whitelist:
    // converging to zero here would lock everyone out.
    seedUser(db, { mcUsername: "revoked-name", status: "revoked" });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list")
          return "There are 2 whitelisted player(s): alice, bob";
        return "Removed";
      },
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.approved, 0);
    assert.equal(summary.removed, 0);
    assert.ok(!calls.some((c) => c.startsWith("whitelist remove")));
  } finally {
    cleanup();
  }
});

test("parseWhitelistList handles both reply shapes", () => {
  assert.deepEqual(
    parseWhitelistList("There are 2 whitelisted player(s): a, b"),
    ["a", "b"],
  );
  assert.deepEqual(parseWhitelistList("There are no whitelisted players"), []);
});

test("trigger coalesces concurrent runs into one in-flight plus one trailing", async () => {
  const { db, cleanup } = withDb();
  // Gate the first run's `whitelist list` so we can pile up triggers behind it.
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let listCalls = 0;
  let firstCall = true;
  const reconciler = startAllowlistReconciler({
    db,
    rconExec: async (cmd) => {
      if (cmd === "whitelist list") {
        listCalls++;
        if (firstCall) {
          firstCall = false;
          await gate;
        }
        return "There are no whitelisted players";
      }
      return "ok";
    },
    resolveIdentity: async (n) => found(n),
    isOnlineMode: () => true,
    now: () => NOW,
    log: () => {},
  });
  try {
    const p1 = reconciler.trigger();
    const p2 = reconciler.trigger();
    const p3 = reconciler.trigger();
    // All three callers observe the same in-flight run.
    assert.equal(p1, p2);
    assert.equal(p2, p3);
    release();
    await p1;
    // Let the single trailing run finish.
    await new Promise((r) => setTimeout(r, 20));
    // Exactly two runs: the original + one coalesced trailing run (not three).
    assert.equal(listCalls, 2);
  } finally {
    reconciler.stop();
    cleanup();
  }
});

// ---- Bedrock (Floodgate) profiles ----

const BEDROCK_UUID = "00000000-0000-0000-0009-01f00bbb28cd";

test("adds a Bedrock profile by Floodgate UUID without asking Mojang", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, {
      mcUsername: ".Cool_Gamer",
      mcUuid: BEDROCK_UUID,
      mcEdition: "bedrock",
    });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list") return "There are no whitelisted players";
        return ".Cool_Gamer has been added to the whitelist";
      },
      resolveIdentity: async () => {
        throw new Error("Mojang must not be consulted for Bedrock players");
      },
      readWhitelist: () => null, // whitelist.json unreadable: name fallback
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.added, 1);
    assert.equal(syncStatusOf(db, id), "synced");
    assert.ok(calls.includes(`fwhitelist add ${BEDROCK_UUID}`));
    assert.ok(!calls.some((c) => c.startsWith("whitelist add")));
  } finally {
    cleanup();
  }
});

test("without whitelist.json, a Bedrock profile listed under its Floodgate name is synced", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, {
      mcUsername: ".Cool_Gamer",
      mcUuid: BEDROCK_UUID,
      mcEdition: "bedrock",
    });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        return "There are 1 whitelisted player(s): .Cool_Gamer";
      },
      resolveIdentity: async (n) => found(n),
      readWhitelist: () => null, // whitelist.json unreadable: name fallback
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.synced, 1);
    assert.equal(summary.removed, 0);
    assert.equal(syncStatusOf(db, id), "synced");
    assert.deepEqual(calls, ["whitelist list"]);
  } finally {
    cleanup();
  }
});

test("an unconfirmed Bedrock add stays pending and explains a missing Floodgate", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, {
      mcUsername: ".Cool_Gamer",
      mcUuid: BEDROCK_UUID,
      mcEdition: "bedrock",
    });
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) =>
        cmd === "whitelist list"
          ? "There are no whitelisted players"
          : "Unknown or incomplete command, see below for error",
      resolveIdentity: async (n) => found(n),
      readWhitelist: () => null, // whitelist.json unreadable: name fallback
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.pending, 1);
    assert.equal(syncStatusOf(db, id), "pending");
    const detail = db
      .select({ d: userProfile.mcSyncDetail })
      .from(userProfile)
      .where(eq(userProfile.userId, id))
      .all()[0]!.d;
    assert.equal(detail, "Bedrock crossplay is off on the server");
  } finally {
    cleanup();
  }
});

test("a revoked Bedrock player is removed through Floodgate by UUID", async () => {
  const { db, cleanup } = withDb();
  try {
    seedUser(db, { mcUsername: "alice", status: "approved" });
    seedUser(db, {
      mcUsername: ".Cool_Gamer",
      mcUuid: BEDROCK_UUID,
      mcEdition: "bedrock",
      status: "revoked",
    });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list")
          return "There are 3 whitelisted player(s): alice, .Cool_Gamer, .Stranger";
        return "Player removed from the whitelist";
      },
      resolveIdentity: async (n) => found(n),
      readWhitelist: () => null, // whitelist.json unreadable: name fallback
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.removed, 2);
    assert.ok(calls.includes(`fwhitelist remove ${BEDROCK_UUID}`));
    // An unknown Floodgate entry falls back to removal by gamertag.
    assert.ok(calls.includes("fwhitelist remove Stranger"));
  } finally {
    cleanup();
  }
});

test("a Bedrock row with a non-Floodgate UUID is flagged invalid, never sent", async () => {
  const { db, cleanup } = withDb();
  try {
    const id = seedUser(db, {
      mcUsername: ".Cool_Gamer",
      mcUuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5",
      mcEdition: "bedrock",
    });
    const calls: string[] = [];
    await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        return "There are no whitelisted players";
      },
      resolveIdentity: async (n) => found(n),
      readWhitelist: () => null, // whitelist.json unreadable: name fallback
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(syncStatusOf(db, id), "invalid");
    assert.deepEqual(calls, ["whitelist list"]);
  } finally {
    cleanup();
  }
});

test("a UUID-added Floodgate entry stored as \"unknown\" counts as synced", async () => {
  const { db, cleanup } = withDb();
  try {
    seedUser(db, { mcUsername: "alice", status: "approved" });
    const id = seedUser(db, {
      mcUsername: ".Cool_Gamer",
      mcUuid: BEDROCK_UUID,
      mcEdition: "bedrock",
    });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        return "There are 2 whitelisted player(s): alice, unknown";
      },
      readWhitelist: () => [
        { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "alice" },
        { uuid: BEDROCK_UUID, name: "unknown" },
      ],
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(syncStatusOf(db, id), "synced");
    assert.equal(summary.removed, 0);
    // No re-add, and the placeholder name is never treated as a Java player.
    assert.deepEqual(calls, ["whitelist list"]);
  } finally {
    cleanup();
  }
});

test("a revoked Bedrock player's UUID entry is removed by UUID", async () => {
  const { db, cleanup } = withDb();
  try {
    seedUser(db, { mcUsername: "alice", status: "approved" });
    seedUser(db, {
      mcUsername: ".Cool_Gamer",
      mcUuid: BEDROCK_UUID,
      mcEdition: "bedrock",
      status: "revoked",
    });
    const calls: string[] = [];
    const summary = await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        if (cmd === "whitelist list")
          return "There are 2 whitelisted player(s): alice, unknown";
        return `${BEDROCK_UUID} has been removed from the whitelist`;
      },
      readWhitelist: () => [
        { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "alice" },
        { uuid: BEDROCK_UUID, name: "unknown" },
      ],
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.removed, 1);
    assert.deepEqual(calls, ["whitelist list", `fwhitelist remove ${BEDROCK_UUID}`]);
  } finally {
    cleanup();
  }
});

test("Floodgate entries are kept when no profile is approved (safety valve)", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: string[] = [];
    await reconcileAllowlistOnce({
      db,
      rconExec: async (cmd) => {
        calls.push(cmd);
        return "There are 1 whitelisted player(s): unknown";
      },
      readWhitelist: () => [{ uuid: BEDROCK_UUID, name: "unknown" }],
      resolveIdentity: async (n) => found(n),
      isOnlineMode: () => true,
      now: () => NOW,
      log: () => {},
    });
    assert.deepEqual(calls, ["whitelist list"]);
  } finally {
    cleanup();
  }
});
