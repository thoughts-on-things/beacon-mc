import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tailConsoleLog } from "@beacon/shared/console-log-service";
import { user } from "@beacon/shared/db";
import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import { _resetRconLockForTests } from "../lib/rcon-lock.js";
import type { VerbContext } from "./registry.js";
import {
  _resetConsoleOutputCollectorForTests,
  _resetConsoleRconExecForTests,
  _setConsoleOutputCollectorForTests,
  _setConsoleRconExecForTests,
  execute,
} from "./console.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-console-verb-test-"));
  runMigrations(join(dir, "db.sqlite"));
  const db = createDb(join(dir, "db.sqlite"));
  // The command row's actorUserId references `user.id`.
  db.insert(user).values({ id: "admin", name: "beepluis" }).run();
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

function ctx(db: DB): VerbContext {
  return {
    db,
    caller: { userId: "admin", role: "admin", status: "approved" },
    requestId: "test-request",
  };
}

function reset(): void {
  _resetConsoleRconExecForTests();
  _resetConsoleOutputCollectorForTests();
  _resetRconLockForTests();
}

test("uses the log-recovered output as the reply (the async-plugin case)", async () => {
  const { db, cleanup } = withDb();
  _resetRconLockForTests();
  // LuckPerms: the RCON reply comes back empty, but the real output lands in the
  // log a beat later and the collector recovers it.
  _setConsoleRconExecForTests(async () => "");
  _setConsoleOutputCollectorForTests(
    async () => "Set luckperms.* to true for beepluis in context global.",
  );
  try {
    const res = await execute.handler(
      { command: "lp user beepluis permission set luckperms.* true" },
      ctx(db),
    );
    assert.equal(
      res.reply,
      "Set luckperms.* to true for beepluis in context global.",
    );
    assert.equal(res.unavailable, false);

    const feed = tailConsoleLog(db);
    assert.deepEqual(
      feed.map((r) => [r.source, r.message]),
      [
        ["command", "lp user beepluis permission set luckperms.* true"],
        ["reply", "Set luckperms.* to true for beepluis in context global."],
      ],
    );
  } finally {
    reset();
    cleanup();
  }
});

test("falls back to the synchronous reply when the log yields nothing", async () => {
  const { db, cleanup } = withDb();
  _resetRconLockForTests();
  // broadcast-rcon-to-ops off: collector returns null, reply carries the output.
  _setConsoleRconExecForTests(async () => "There are 1 of a max of 20 players online: beepluis");
  _setConsoleOutputCollectorForTests(async () => null);
  try {
    const res = await execute.handler({ command: "list" }, ctx(db));
    assert.equal(
      res.reply,
      "There are 1 of a max of 20 players online: beepluis",
    );
  } finally {
    reset();
    cleanup();
  }
});

test("shows (no output) when neither the log nor the reply has anything", async () => {
  const { db, cleanup } = withDb();
  _resetRconLockForTests();
  _setConsoleRconExecForTests(async () => "");
  _setConsoleOutputCollectorForTests(async () => null);
  try {
    const res = await execute.handler({ command: "gamerule keepInventory true" }, ctx(db));
    assert.equal(res.reply, "(no output)");
  } finally {
    reset();
    cleanup();
  }
});

test("prefers recovered output even when the reply is non-empty (avoids leaked replies)", async () => {
  const { db, cleanup } = withDb();
  _resetRconLockForTests();
  // The reply carries a stale/leaked line; the log is the source of truth.
  _setConsoleRconExecForTests(async () => "stale leaked output from a prior command");
  _setConsoleOutputCollectorForTests(async () => "Running LuckPerms v5.5.53.");
  try {
    const res = await execute.handler({ command: "lp version" }, ctx(db));
    assert.equal(res.reply, "Running LuckPerms v5.5.53.");
  } finally {
    reset();
    cleanup();
  }
});

test("surfaces an unavailable server cleanly without recovering output", async () => {
  const { db, cleanup } = withDb();
  _resetRconLockForTests();
  const { RconUnavailableError } = await import("../lib/rcon.js");
  _setConsoleRconExecForTests(async () => {
    throw new RconUnavailableError("Minecraft server unreachable: ECONNREFUSED");
  });
  let collectorCalled = false;
  _setConsoleOutputCollectorForTests(async () => {
    collectorCalled = true;
    return "should not be used";
  });
  try {
    const res = await execute.handler({ command: "list" }, ctx(db));
    assert.equal(res.unavailable, true);
    assert.match(res.reply, /unreachable/i);
    assert.equal(collectorCalled, false, "no log recovery when the send failed");

    const feed = tailConsoleLog(db);
    assert.equal(feed.at(-1)?.source, "system");
    assert.equal(feed.at(-1)?.level, "error");
  } finally {
    reset();
    cleanup();
  }
});
