import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { user, userProfile } from "@beacon/shared/db";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import { ServerUnavailableError } from "./server/index.js";
import { fakeServer } from "../test-support/fake-server.js";
import type { ServerOp } from "./ops-file.js";
import { reconcileOpsOnce, startOpReconciler } from "./op-reconciler.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-op-reconciler-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw EPERM.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

let seq = 0;
function seedAdmin(
  db: DB,
  args: {
    mcUsername: string | null;
    mcUuid?: string | null;
    role?: "admin" | "player";
    status?: "pending" | "approved" | "revoked";
    optOut?: boolean;
    opSyncStatus?: "pending" | "synced";
  },
): { id: string; uuid: string } {
  const id = `u${seq++}`;
  const uuid =
    args.mcUuid === undefined
      ? `00000000-0000-0000-0000-${seq.toString().padStart(12, "0")}`
      : (args.mcUuid as string);
  db.insert(user).values({ id, name: id }).run();
  db.insert(userProfile)
    .values({
      userId: id,
      role: args.role ?? "admin",
      status: args.status ?? "approved",
      mcUsername: args.mcUsername,
      mcUuid: uuid,
      mcOpOptOut: args.optOut ?? false,
      mcOpSyncStatus: args.opSyncStatus ?? "pending",
    })
    .run();
  return { id, uuid };
}

function opStatusOf(db: DB, userId: string): string {
  return db
    .select({ s: userProfile.mcOpSyncStatus })
    .from(userProfile)
    .where(eq(userProfile.userId, userId))
    .all()[0]!.s;
}

const NOW = new Date("2026-06-15T12:00:00Z");

test("ops an intended admin missing from the server and marks them synced", async () => {
  const { db, cleanup } = withDb();
  try {
    const { id } = seedAdmin(db, { mcUsername: "alice" });
    const calls: string[] = [];
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => [],
      server: fakeServer(async (cmd) => {
        calls.push(cmd);
        return "Made alice a server operator";
      }),
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.intended, 1);
    assert.equal(summary.added, 1);
    assert.equal(summary.opped, 1);
    assert.equal(opStatusOf(db, id), "synced");
    assert.ok(calls.includes("op alice"));
  } finally {
    cleanup();
  }
});

test("does not re-op an admin already present in ops.json (matched by uuid)", async () => {
  const { db, cleanup } = withDb();
  try {
    const { id, uuid } = seedAdmin(db, { mcUsername: "alice" });
    const calls: string[] = [];
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => [{ uuid, name: "alice", level: 4 }],
      server: fakeServer(async (cmd) => {
        calls.push(cmd);
        return "ok";
      }),
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.opped, 1);
    assert.equal(summary.added, 0);
    assert.equal(opStatusOf(db, id), "synced");
    assert.ok(!calls.some((c) => c.startsWith("op ")));
    assert.ok(!calls.some((c) => c.startsWith("deop ")));
  } finally {
    cleanup();
  }
});

test("deops a server operator who isn't an intended operator", async () => {
  const { db, cleanup } = withDb();
  try {
    seedAdmin(db, { mcUsername: "alice" });
    const ghost: ServerOp = {
      uuid: "ffffffff-0000-0000-0000-000000000000",
      name: "ghost",
      level: 4,
    };
    const calls: string[] = [];
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => [ghost],
      server: fakeServer(async (cmd) => {
        calls.push(cmd);
        if (cmd.startsWith("op ")) return "Made alice a server operator";
        return "Made ghost no longer a server operator";
      }),
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.added, 1);
    assert.equal(summary.removed, 1);
    assert.ok(calls.includes("op alice"));
    assert.ok(calls.includes("deop ghost"));
  } finally {
    cleanup();
  }
});

test("deops an admin who opted out, even when they are the only admin", async () => {
  const { db, cleanup } = withDb();
  try {
    const { uuid } = seedAdmin(db, { mcUsername: "bob", optOut: true });
    const calls: string[] = [];
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => [{ uuid, name: "bob", level: 4 }],
      server: fakeServer(async (cmd) => {
        calls.push(cmd);
        return "Made bob no longer a server operator";
      }),
      now: () => NOW,
      log: () => {},
    });
    // Opted out → not intended, but eligible admins exist, so the safety valve
    // does NOT block: bob gets deopped and never opped.
    assert.equal(summary.intended, 0);
    assert.equal(summary.removed, 1);
    assert.equal(summary.added, 0);
    assert.ok(calls.includes("deop bob"));
    assert.ok(!calls.some((c) => c.startsWith("op ")));
  } finally {
    cleanup();
  }
});

test("ignores non-admins entirely (only admins are eligible operators)", async () => {
  const { db, cleanup } = withDb();
  try {
    const { id } = seedAdmin(db, { mcUsername: "carol", role: "player" });
    const calls: string[] = [];
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => [],
      server: fakeServer(async (cmd) => {
        calls.push(cmd);
        return "ok";
      }),
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.intended, 0);
    assert.equal(calls.length, 0);
    // A non-admin's op-sync column is left untouched at its default.
    assert.equal(opStatusOf(db, id), "pending");
  } finally {
    cleanup();
  }
});

test("changes nothing when the server is unreachable", async () => {
  const { db, cleanup } = withDb();
  try {
    const { id } = seedAdmin(db, { mcUsername: "alice" });
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => [],
      server: fakeServer(async () => {
        throw new ServerUnavailableError("Minecraft server unreachable");
      }),
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.serverReachable, false);
    assert.equal(opStatusOf(db, id), "pending");
  } finally {
    cleanup();
  }
});

test("refuses to deop everyone when there are no approved admins (restoring state)", async () => {
  const { db, cleanup } = withDb();
  try {
    // Only a revoked admin in the DB; the server still has ops. Converging to
    // zero here would strip a healthy server's ops on bad state.
    seedAdmin(db, { mcUsername: "old-admin", status: "revoked" });
    const calls: string[] = [];
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => [
        { uuid: "11111111-0000-0000-0000-000000000000", name: "alice", level: 4 },
        { uuid: "22222222-0000-0000-0000-000000000000", name: "bob", level: 4 },
      ],
      server: fakeServer(async (cmd) => {
        calls.push(cmd);
        return "ok";
      }),
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.intended, 0);
    assert.equal(summary.removed, 0);
    assert.ok(!calls.some((c) => c.startsWith("deop ")));
  } finally {
    cleanup();
  }
});

test("ops the intended set but skips removals when ops.json can't be read", async () => {
  const { db, cleanup } = withDb();
  try {
    const { id } = seedAdmin(db, { mcUsername: "alice" });
    const calls: string[] = [];
    const summary = await reconcileOpsOnce({
      db,
      readOps: () => null, // unreadable
      server: fakeServer(async (cmd) => {
        calls.push(cmd);
        return "Made alice a server operator";
      }),
      now: () => NOW,
      log: () => {},
    });
    assert.equal(summary.added, 1);
    assert.equal(summary.removed, 0);
    assert.equal(opStatusOf(db, id), "synced");
    assert.ok(calls.includes("op alice"));
    assert.ok(!calls.some((c) => c.startsWith("deop ")));
  } finally {
    cleanup();
  }
});

test("trigger coalesces concurrent runs into one in-flight plus one trailing", async () => {
  const { db, cleanup } = withDb();
  seedAdmin(db, { mcUsername: "alice" });
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let opCalls = 0;
  let firstCall = true;
  const reconciler = startOpReconciler({
    db,
    readOps: () => [],
    server: fakeServer(async (cmd) => {
      if (cmd.startsWith("op ")) {
        opCalls++;
        if (firstCall) {
          firstCall = false;
          await gate;
        }
        return "Made alice a server operator";
      }
      return "ok";
    }),
    now: () => NOW,
    log: () => {},
  });
  try {
    const p1 = reconciler.trigger();
    const p2 = reconciler.trigger();
    const p3 = reconciler.trigger();
    assert.equal(p1, p2);
    assert.equal(p2, p3);
    release();
    await p1;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(opCalls, 2);
  } finally {
    reconciler.stop();
    cleanup();
  }
});
