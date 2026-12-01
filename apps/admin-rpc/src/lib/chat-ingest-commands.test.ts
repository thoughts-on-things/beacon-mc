import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import { runTick } from "./chat-ingest.js";
import { listChatMessages } from "./chat.js";
import type { GameCommandDispatcher } from "./game-commands/index.js";

function line(text: string): string {
  return `[10:00:00] [Server thread/INFO]: ${text}\n`;
}

function fakeRouter(prefix: string | null) {
  const dispatched: Array<{ mcUsername: string; body: string }> = [];
  const router: GameCommandDispatcher = {
    activePrefix: () => prefix,
    dispatch: async (input) => {
      dispatched.push(input);
    },
  };
  return { router, dispatched };
}

async function withTempEnv(
  fn: (env: { db: DB; logPath: string }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-chat-cmd-test-"));
  const dbPath = join(dir, "db.sqlite");
  const logPath = join(dir, "latest.log");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  try {
    await fn({ db, logPath });
  } finally {
    // Close the SQLite handle before removing the dir: on Windows an open
    // file can't be unlinked, so a lingering connection makes rmSync throw
    // EPERM. retryDelay/maxRetries ride out any residual transient lock.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("command lines are diverted from web chat and dispatched", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    const { router, dispatched } = fakeRouter("!");
    writeFileSync(logPath, line("<Steve> !wp Home") + line("<Steve> hello world"));

    const stats = await runTick(db, logPath, router);

    // Only the normal chat line became a web-chat row.
    assert.equal(stats.messagesInserted, 1);
    assert.equal(stats.commandsDispatched, 1);
    const page = listChatMessages(db, { viewerRole: "player", limit: 50 });
    assert.equal(page.messages.length, 1);
    assert.equal(page.messages[0]?.body, "hello world");

    // The command line went to the dispatcher, intact.
    assert.deepEqual(dispatched, [{ mcUsername: "Steve", body: "!wp Home" }]);
  });
});

test("when commands are disabled, a prefixed line stays ordinary chat", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    const { router, dispatched } = fakeRouter(null); // disabled
    writeFileSync(logPath, line("<Steve> !wp Home") + line("<Steve> hello"));

    const stats = await runTick(db, logPath, router);

    assert.equal(stats.messagesInserted, 2);
    assert.equal(stats.commandsDispatched, 0);
    assert.deepEqual(dispatched, []);
  });
});
