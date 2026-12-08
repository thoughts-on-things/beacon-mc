import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { auditLog, user, userProfile, waypoints } from "@beacon/shared/db";
import {
  setGameCommandConfig,
  upsertCustomCommand,
} from "@beacon/shared/game-command-service";
import { eq } from "drizzle-orm";

import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import { GameCommandRouter } from "./game-commands/dispatcher.js";
import type { CommandRunner } from "./server/index.js";
import { fakeServer } from "../test-support/fake-server.js";

function seedUser(
  db: DB,
  args: { userId: string; mcUsername: string; role: "admin" | "player" },
): void {
  const now = new Date();
  db.insert(user).values({ id: args.userId, name: args.mcUsername, createdAt: now, updatedAt: now }).run();
  db.insert(userProfile)
    .values({
      userId: args.userId,
      role: args.role,
      status: "approved",
      mcUsername: args.mcUsername,
      mcSyncStatus: "synced",
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

// Server stub: answers the position/dimension queries the waypoint command makes
// with canned NBT, and records every other command (tellraw, custom templates).
function stubExec(): { exec: CommandRunner; calls: string[] } {
  const calls: string[] = [];
  const exec: CommandRunner = async (command) => {
    calls.push(command);
    if (command === "data get entity Steve Pos") {
      return "Steve has the following entity data: [1.5d, 64.0d, -2.5d]";
    }
    if (command === "data get entity Steve Dimension") {
      return 'Steve has the following entity data: "minecraft:overworld"';
    }
    return "";
  };
  return { exec, calls };
}

async function withRouter(
  fn: (env: { db: DB; router: GameCommandRouter; calls: string[] }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-game-cmd-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  try {
    seedUser(db, { userId: "u-steve", mcUsername: "Steve", role: "player" });
    setGameCommandConfig(db, { enabled: true, prefix: "!" });
    const { exec, calls } = stubExec();
    const router = new GameCommandRouter({ db, server: fakeServer(exec), publicUrl: null });
    await fn({ db, router, calls });
  } finally {
    // Close the SQLite handle before removing the dir: on Windows an open
    // file can't be unlinked, so a lingering connection makes rmSync throw EPERM.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("!wp inserts a public waypoint at the player's rounded position", async () => {
  await withRouter(async ({ db, router, calls }) => {
    await router.dispatch({ mcUsername: "Steve", body: "!wp Home base" });

    const rows = db.select().from(waypoints).all();
    assert.equal(rows.length, 1);
    const wp = rows[0]!;
    assert.equal(wp.name, "Home base");
    assert.equal(wp.mapId, "world");
    assert.equal(wp.x, 2); // round(1.5)
    assert.equal(wp.y, 64);
    assert.equal(wp.z, -2); // round(-2.5)
    assert.equal(wp.visibility, "public");
    assert.equal(wp.createdByUserId, "u-steve");
    assert.equal(wp.icon, "pin");

    // The player got a tellraw confirmation, and the run was audited ok.
    assert.ok(calls.some((c) => c.startsWith("tellraw Steve")));
    const audits = db.select().from(auditLog).where(eq(auditLog.verb, "game:wp")).all();
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.resultStatus, "ok");
  });
});

test("!wp with a leading icon keyword sets the icon", async () => {
  await withRouter(async ({ db, router }) => {
    await router.dispatch({ mcUsername: "Steve", body: "!wp mine Diamond vein" });
    const wp = db.select().from(waypoints).all()[0]!;
    assert.equal(wp.icon, "mine");
    assert.equal(wp.name, "Diamond vein");
  });
});

test("unknown command nudges toward help and writes nothing", async () => {
  await withRouter(async ({ db, router, calls }) => {
    await router.dispatch({ mcUsername: "Steve", body: "!nope" });
    assert.equal(db.select().from(waypoints).all().length, 0);
    assert.ok(calls.some((c) => c.includes("Unknown command")));
  });
});

test("a typo gets a 'did you mean' suggestion for a visible command", async () => {
  await withRouter(async ({ router, calls }) => {
    await router.dispatch({ mcUsername: "Steve", body: "!wpp Home" });
    assert.ok(calls.some((c) => c.includes("Did you mean") && c.includes("!wp")));
  });
});

test("!commands is an alias for !help", async () => {
  await withRouter(async ({ router, calls }) => {
    await router.dispatch({ mcUsername: "Steve", body: "!commands" });
    assert.ok(
      calls.some((c) => c.startsWith("tellraw Steve") && c.includes("Commands")),
    );
  });
});

test("an admin-only custom command is refused for a player and run for an admin", async () => {
  await withRouter(async ({ db, router, calls }) => {
    upsertCustomCommand(db, {
      name: "weather",
      summary: "Clear the weather",
      minRole: "admin",
      params: [],
      template: "weather clear",
    });

    // Player: refused — the server command never runs.
    await router.dispatch({ mcUsername: "Steve", body: "!weather" });
    assert.equal(calls.filter((c) => c === "weather clear").length, 0);
    const refused = db.select().from(auditLog).where(eq(auditLog.verb, "game:weather")).all();
    assert.equal(refused.length, 1);
    assert.equal(refused[0]!.resultStatus, "error");

    // Admin: runs.
    seedUser(db, { userId: "u-admin", mcUsername: "Admin", role: "admin" });
    await router.dispatch({ mcUsername: "Admin", body: "!weather" });
    assert.equal(calls.filter((c) => c === "weather clear").length, 1);
  });
});

test("per-command rate limit caps invocations", async () => {
  await withRouter(async ({ db, router, calls }) => {
    upsertCustomCommand(db, {
      name: "ping",
      summary: "pong",
      minRole: "player",
      params: [],
      template: "say pong",
    });
    // Custom commands default to 10/min; the 11th must be throttled.
    for (let i = 0; i < 11; i++) {
      await router.dispatch({ mcUsername: "Steve", body: "!ping" });
    }
    assert.equal(calls.filter((c) => c === "say pong").length, 10);
  });
});
