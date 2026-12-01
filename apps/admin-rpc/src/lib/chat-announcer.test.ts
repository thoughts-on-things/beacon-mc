import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { settings } from "@beacon/shared/db";
import {
  DEFAULT_CHAT_ANNOUNCER_CONFIG,
  getChatAnnouncerConfig,
  setChatAnnouncerConfig,
} from "@beacon/shared/chat-announcer-service";
import { createDb } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import {
  buildAnnouncementTellraw,
  parsePlayerCounts,
  renderAnnouncementMessage,
  runChatAnnouncementTick,
} from "./chat-announcer.js";

function testDb() {
  const dir = mkdtempSync(join(tmpdir(), "mc-chat-announcer-test-"));
  const path = join(dir, "db.sqlite");
  runMigrations(path);
  return createDb(path);
}

test("parsePlayerCounts reads vanilla list output", () => {
  assert.deepEqual(
    parsePlayerCounts(
      "There are 2 of a max of 20 players online: Steve, Alex",
    ),
    { online: 2, max: 20 },
  );
});

test("runChatAnnouncementTick skips when no public URL is configured", async () => {
  const calls: string[] = [];
  const result = await runChatAnnouncementTick({
    publicUrl: "",
    exec: async (cmd) => {
      calls.push(cmd);
      return "";
    },
  });

  assert.deepEqual(result, { sent: false, reason: "missing-url" });
  assert.deepEqual(calls, []);
});

test("runChatAnnouncementTick skips when nobody is online", async () => {
  const calls: string[] = [];
  const result = await runChatAnnouncementTick({
    publicUrl: "https://friends.example.com/",
    exec: async (cmd) => {
      calls.push(cmd);
      return "There are 0 of a max of 20 players online:";
    },
  });

  assert.deepEqual(result, { sent: false, reason: "offline" });
  assert.deepEqual(calls, ["list"]);
});

test("runChatAnnouncementTick sends a clickable tellraw announcement", async () => {
  const calls: string[] = [];
  const result = await runChatAnnouncementTick({
    publicUrl: "https://friends.example.com/",
    fetchVersion: async () => "26.1.2",
    exec: async (cmd) => {
      calls.push(cmd);
      if (cmd === "list") {
        return "There are 3 of a max of 20 players online: Steve, Alex, Kai";
      }
      if (cmd === "tps") {
        return "TPS from last 1m, 5m, 15m: 20.0, 19.9, 19.8";
      }
      return "";
    },
  });

  assert.deepEqual(result, { sent: true, online: 3, max: 20 });
  assert.equal(calls.length, 3);
  assert.equal(calls[0], "list");
  assert.equal(calls[1], "tps");
  assert.ok(calls[2]?.startsWith("tellraw @a "));
  const payload = calls[2]!.slice("tellraw @a ".length);
  assert.deepEqual(JSON.parse(payload), [
    { text: "[Beacon] ", color: "green", bold: true },
    {
      text: "3/20 online · MC 26.1.2 · TPS 20.0 · Dashboard: ",
      color: "white",
    },
    {
      text: "https://friends.example.com",
      color: "aqua",
      underlined: true,
      clickEvent: {
        action: "open_url",
        value: "https://friends.example.com",
      },
      hoverEvent: { action: "show_text", contents: "Open this Beacon" },
    },
  ]);
});

test("buildAnnouncementTellraw appends a command hint when given one", () => {
  const parts = JSON.parse(
    buildAnnouncementTellraw({
      publicUrl: "http://localhost:3000",
      counts: { online: 1, max: 20 },
      version: "26.1.2",
      tps1m: 20,
      commandHint: "!help",
    }),
  );
  const tail = parts.slice(-3);
  assert.deepEqual(tail, [
    { text: "  •  Type ", color: "gray" },
    { text: "!help", color: "aqua" },
    { text: " for commands", color: "gray" },
  ]);
});

test("buildAnnouncementTellraw omits the hint when none is given", () => {
  const parts = JSON.parse(
    buildAnnouncementTellraw({
      publicUrl: "http://localhost:3000",
      counts: { online: 1, max: 20 },
      version: "26.1.2",
      tps1m: 20,
    }),
  ) as Array<{ text: string }>;
  // No command-hint segments — just the label + linkified message.
  assert.ok(!parts.some((p) => p.text === " for commands"));
});

test("buildAnnouncementTellraw omits unavailable optional stats", () => {
  const payload = buildAnnouncementTellraw({
    publicUrl: "http://localhost:3000",
    counts: { online: 1, max: null },
    version: null,
    tps1m: null,
  });

  assert.equal(
    JSON.parse(payload)[1].text,
    "1/? online · MC unknown · TPS unknown · Dashboard: ",
  );
});

test("runChatAnnouncementTick skips when disabled or not due", async () => {
  const exec = async () => {
    throw new Error("should not reach RCON");
  };

  assert.deepEqual(
    await runChatAnnouncementTick({
      publicUrl: "https://friends.example.com",
      exec,
      config: {
        enabled: false,
        intervalMinutes: 30,
        message: "{online}/{max} {url}",
        announceCommands: true,
      },
    }),
    { sent: false, reason: "disabled" },
  );

  assert.deepEqual(
    await runChatAnnouncementTick({
      publicUrl: "https://friends.example.com",
      exec,
      lastSentAt: 60_000,
      nowMs: 120_000,
      config: {
        enabled: true,
        intervalMinutes: 30,
        message: "{online}/{max} {url}",
        announceCommands: true,
      },
    }),
    { sent: false, reason: "not-due" },
  );
});

test("renderAnnouncementMessage applies operator template tokens", () => {
  assert.equal(
    renderAnnouncementMessage({
      template: "{online}/{max} playing on {version}; TPS {tps}; join {url}",
      publicUrl: "https://friends.example.com",
      counts: { online: 4, max: 12 },
      version: "26.1.2",
      tps1m: 19.875,
    }),
    "4/12 playing on 26.1.2; TPS 19.9; join https://friends.example.com",
  );
});

test("chat announcer config persists in settings and falls back on invalid JSON", () => {
  const db = testDb();
  assert.deepEqual(getChatAnnouncerConfig(db), DEFAULT_CHAT_ANNOUNCER_CONFIG);

  const saved = setChatAnnouncerConfig(db, {
    enabled: false,
    intervalMinutes: 45,
    message: "Players: {online}/{max}; {url}",
    announceCommands: false,
  });
  assert.deepEqual(saved, {
    enabled: false,
    intervalMinutes: 45,
    message: "Players: {online}/{max}; {url}",
    announceCommands: false,
  });
  assert.deepEqual(getChatAnnouncerConfig(db), saved);

  db.update(settings)
    .set({ valueJson: JSON.stringify({ enabled: true, intervalMinutes: 1 }) })
    .run();
  assert.deepEqual(getChatAnnouncerConfig(db), DEFAULT_CHAT_ANNOUNCER_CONFIG);
});
