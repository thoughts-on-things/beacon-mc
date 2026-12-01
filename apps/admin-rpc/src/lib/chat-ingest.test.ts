import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdtempSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import {
  countChatRowsForTests,
  readCursorForTests,
  runTick,
} from "./chat-ingest.js";
import { listChatMessages } from "./chat.js";
import { listActivityEvents } from "@beacon/shared/activity-service";

function line(text: string): string {
  return `${text}\n`;
}

test("ingests on growth and refuses to double-ingest on the next tick", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    writeFileSync(
      logPath,
      [
        line("[10:00:00] [Server thread/INFO]: <Steve> hello"),
        line("[10:00:01] [Server thread/INFO]: Alex joined the game"),
      ].join(""),
    );

    const first = await runTick(db, logPath);
    assert.equal(first.messagesInserted, 2);
    assert.equal(countChatRowsForTests(db), 2);

    // No growth between ticks: second tick must be a no-op.
    const second = await runTick(db, logPath);
    assert.equal(second.messagesInserted, 0);
    assert.equal(countChatRowsForTests(db), 2);

    appendFileSync(logPath, line("[10:00:02] [Server thread/INFO]: Steve left the game"));
    const third = await runTick(db, logPath);
    assert.equal(third.messagesInserted, 1);
    assert.equal(countChatRowsForTests(db), 3);
  });
});

test("partial trailing line waits for the next tick", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    // Note: no trailing newline.
    writeFileSync(logPath, "[10:00:00] [Server thread/INFO]: <Steve> half a line");
    const first = await runTick(db, logPath);
    assert.equal(first.messagesInserted, 0);
    const cursor = readCursorForTests(db);
    assert.ok(cursor);
    assert.equal(cursor?.byteOffset, 0);

    appendFileSync(logPath, "\n");
    const second = await runTick(db, logPath);
    assert.equal(second.messagesInserted, 1);
    const page = listChatMessages(db, { viewerRole: "player" });
    assert.equal(page.messages[0]?.body, "half a line");
  });
});

test("truncation triggers rotation and re-reads from byte 0", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    writeFileSync(logPath, line("[10:00:00] [Server thread/INFO]: <Steve> first session"));
    await runTick(db, logPath);
    assert.equal(countChatRowsForTests(db), 1);

    truncateSync(logPath, 0);
    appendFileSync(logPath, line("[10:00:00] [Server thread/INFO]: <Steve> server restarted"));

    const tick = await runTick(db, logPath);
    assert.equal(tick.rotated, true);
    assert.equal(tick.messagesInserted, 1);
    assert.equal(countChatRowsForTests(db), 2);

    const page = listChatMessages(db, { viewerRole: "player" });
    // Newest first: second insert is from the restarted session.
    assert.equal(page.messages[0]?.body, "server restarted");
  });
});

test("inode change (file replaced) triggers rotation", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    writeFileSync(logPath, line("[10:00:00] [Server thread/INFO]: <Steve> before"));
    await runTick(db, logPath);
    const before = readCursorForTests(db);
    assert.ok(before?.inode);

    // Replace via rename so the new file gets a fresh inode —
    // unlink+recreate can reuse the freed inode on some filesystems.
    const replacement = `${logPath}.replacement`;
    writeFileSync(
      replacement,
      line("[10:00:00] [Server thread/INFO]: <Alex> after"),
    );
    renameSync(replacement, logPath);

    const tick = await runTick(db, logPath);
    assert.equal(tick.rotated, true);
    assert.equal(tick.messagesInserted, 1);

    const after = readCursorForTests(db);
    assert.notEqual(after?.inode, before?.inode);
  });
});

test("missing log file is a no-op (admin-rpc booted before MC wrote the log)", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    const result = await runTick(db, logPath);
    assert.equal(result.messagesInserted, 0);
    assert.equal(result.bytesRead, 0);
  });
});

test("ingests system events with structured meta", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    writeFileSync(
      logPath,
      [
        line("[10:00:00] [Server thread/INFO]: Steve joined the game"),
        line("[10:00:01] [Server thread/INFO]: Steve has made the advancement [Stone Age]"),
        line("[10:00:02] [Server thread/INFO]: Steve was slain by Zombie"),
        line("[10:00:03] [Server thread/INFO]: [Server] welcome everyone"),
        line("[10:00:04] [Server thread/INFO]: <Steve> hi"),
      ].join(""),
    );
    const tick = await runTick(db, logPath);
    assert.equal(tick.messagesInserted, 5);

    const page = listChatMessages(db, { viewerRole: "player", limit: 100 });
    const byBody = (substr: string) =>
      page.messages.find((m) => m.body?.includes(substr));

    const chat = page.messages.find((m) => m.source === "mc");
    assert.equal(chat?.body, "hi");
    assert.equal(chat?.authorMcUsername, "Steve");

    const broadcast = byBody("welcome everyone");
    assert.equal(broadcast?.source, "system");
    assert.deepEqual(broadcast?.meta, { kind: "broadcast" });

    const join = byBody("joined the game");
    assert.equal(join?.source, "system");
    assert.deepEqual(join?.meta, { kind: "join", mcUsername: "Steve" });

    const adv = byBody("Stone Age");
    assert.deepEqual(adv?.meta, {
      kind: "advancement",
      mcUsername: "Steve",
      verb: "advancement",
      title: "Stone Age",
    });

    const death = byBody("slain by Zombie");
    assert.equal(death?.source, "system");
    assert.equal((death?.meta as { kind: string }).kind, "death");
  });
});

test("emits activity_events for join/leave/death/broadcast and not for chat or advancement", async () => {
  await withTempEnv(async ({ db, logPath }) => {
    writeFileSync(
      logPath,
      [
        line("[10:00:00] [Server thread/INFO]: Steve joined the game"),
        line("[10:00:01] [Server thread/INFO]: <Steve> hello"),
        line("[10:00:02] [Server thread/INFO]: [Server] welcome everyone"),
        line(
          "[10:00:03] [Server thread/INFO]: Steve has made the advancement [Stone Age]",
        ),
        line("[10:00:04] [Server thread/INFO]: Steve was slain by Zombie"),
        line("[10:00:05] [Server thread/INFO]: Steve left the game"),
      ].join(""),
    );

    const first = await runTick(db, logPath);
    assert.equal(first.messagesInserted, 6);

    // Chat lines and advancement lines are intentionally NOT in
    // activity_events: chat is conversation, advancements come from the
    // file scanner. Expect join, broadcast, death, leave.
    const page = listActivityEvents(db, { limit: 100 });
    const kinds = page.events.map((e) => e.kind).sort();
    assert.deepEqual(kinds, ["broadcast", "death", "join", "leave"]);

    const join = page.events.find((e) => e.kind === "join");
    assert.equal(join?.mcUsername, "Steve");

    // Re-running the same log without new bytes must produce zero new rows
    // in activity_events too: that's the backfill-safe contract.
    const second = await runTick(db, logPath);
    assert.equal(second.messagesInserted, 0);
    const after = listActivityEvents(db, { limit: 100 });
    assert.equal(after.events.length, 4);
  });
});

async function withTempEnv(
  fn: (env: { db: DB; logPath: string }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-chat-ingest-test-"));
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
