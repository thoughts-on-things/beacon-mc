import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collectRconOutput,
  extractRconOutput,
  stripRconTag,
} from "./console-rcon-output.js";

test("stripRconTag unwraps both Paper shapes", () => {
  assert.equal(stripRconTag("[Rcon] hello"), "hello");
  assert.equal(
    stripRconTag("[Rcon: Set luckperms.* to true for beepluis]"),
    "Set luckperms.* to true for beepluis",
  );
  // The closing bracket binds to the LAST `]`, so inner brackets survive.
  assert.equal(stripRconTag("[Rcon: gave [Item] x1]"), "gave [Item] x1");
  // Not an [Rcon] line.
  assert.equal(stripRconTag("alice joined the game"), null);
});

test("extractRconOutput pulls ordered [Rcon] messages from a log slice", () => {
  const chunk = [
    "[22:20:38] [Server thread/INFO]: [Rcon: Running LuckPerms v5.5.53.]",
    "[22:20:38] [Server thread/INFO]: [Rcon: > /lp user <user>]",
    "[22:20:38] [Server thread/INFO]: alice joined the game",
    "[22:20:38] [Server thread/INFO]: [Rcon: > /lp group <group>]",
    "",
  ].join("\n");
  assert.deepEqual(extractRconOutput(chunk), [
    "Running LuckPerms v5.5.53.",
    "> /lp user <user>",
    "> /lp group <group>",
  ]);
});

test("extractRconOutput ignores a half-written trailing line", () => {
  // No trailing newline: the last line may still be mid-flush, so skip it until
  // the next read sees it complete.
  const chunk =
    "[22:20:38] [Server thread/INFO]: [Rcon: first line]\n" +
    "[22:20:38] [Server thread/INFO]: [Rcon: second li";
  assert.deepEqual(extractRconOutput(chunk), ["first line"]);
});

test("extractRconOutput redacts IPs like the rest of the feed", () => {
  const chunk =
    "[22:20:38] [Server thread/INFO]: [Rcon: banned alice 203.0.113.5]\n";
  assert.deepEqual(extractRconOutput(chunk), ["banned alice [redacted]"]);
});

// A tiny manual clock so the poll loop is deterministic (no real timers).
function fakeDeps() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

const OPTS = {
  expectImmediate: false,
  graceMs: 400,
  quietMs: 150,
  maxMs: 1200,
  pollMs: 60,
};

function rconLine(msg: string): string {
  return `[22:20:38] [Server thread/INFO]: [Rcon: ${msg}]\n`;
}

test("collectRconOutput returns output once the log goes quiet", async () => {
  // Output appears on the 2nd read, then stays put. Should return it after the
  // quiet window rather than spinning to maxMs.
  const reads = ["", rconLine("Set permission")];
  const readWindow = async () => reads[Math.min(reads.length - 1, idx++)]!;
  let idx = 0;
  const out = await collectRconOutput(readWindow, OPTS, fakeDeps());
  assert.equal(out, "Set permission");
});

test("collectRconOutput waits for late async output past the grace window", async () => {
  // The LuckPerms case: empty for a while (longer than graceMs), then output.
  // expectImmediate is false (empty RCON reply), so we must NOT bail at grace.
  const frames = [
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    rconLine("Set luckperms.* to true for beepluis"),
  ];
  let idx = 0;
  const readWindow = async () => frames[Math.min(frames.length - 1, idx++)]!;
  const out = await collectRconOutput(readWindow, OPTS, fakeDeps());
  assert.equal(out, "Set luckperms.* to true for beepluis");
});

test("collectRconOutput bails fast when a sync reply but no broadcast", async () => {
  // expectImmediate (the RCON reply was non-empty) but the log never shows an
  // [Rcon] line → broadcast-rcon-to-ops is off → return null fast so the caller
  // falls back to the reply, instead of stalling to maxMs.
  const deps = fakeDeps();
  const out = await collectRconOutput(
    async () => "",
    { ...OPTS, expectImmediate: true },
    deps,
  );
  assert.equal(out, null);
  assert.ok(deps.now() <= OPTS.graceMs + OPTS.pollMs, "should bail near graceMs");
});

test("collectRconOutput returns null when nothing ever appears", async () => {
  const out = await collectRconOutput(async () => "", OPTS, fakeDeps());
  assert.equal(out, null);
});
