import assert from "node:assert/strict";
import { test } from "node:test";
import { getLoaderById } from "@beacon/shared/server-loader";
import {
  gameTimeTicksToDays,
  getWorldPulse,
  parseTimeQuery,
  parseTps,
} from "./world-pulse.js";

test("parseTps parses the 3-value Paper reply", () => {
  assert.deepEqual(parseTps("TPS from last 1m, 5m, 15m: 20.0, 19.9, 19.8"), {
    m1: 20,
    m5: 19.9,
    m15: 19.8,
  });
});

test("parseTps parses the 4-value Paper 1.21 reply, dropping the 5s sample", () => {
  assert.deepEqual(
    parseTps("TPS from last 5s, 1m, 5m, 15m: 20.0, 19.5, 19.0, 18.5"),
    { m1: 19.5, m5: 19.0, m15: 18.5 },
  );
});

test("parseTps strips §-color codes", () => {
  assert.deepEqual(
    parseTps("§6TPS from last 1m, 5m, 15m: §a20.0, §a20.0, §a20.0"),
    { m1: 20, m5: 20, m15: 20 },
  );
});

test("parseTps ignores the * capped-value marker", () => {
  assert.deepEqual(parseTps("TPS from last 1m, 5m, 15m: *15.2, *14.8, 19.0"), {
    m1: 15.2,
    m5: 14.8,
    m15: 19.0,
  });
});

test("parseTps returns null for an unrecognised reply", () => {
  assert.equal(parseTps("Unknown or incomplete command"), null);
});

test("parseTimeQuery extracts the tick count", () => {
  assert.equal(parseTimeQuery("The time is 13027"), 13027);
});

test("parseTimeQuery handles day zero", () => {
  assert.equal(parseTimeQuery("The time is 0"), 0);
});

test("parseTimeQuery returns null when no number is present", () => {
  assert.equal(parseTimeQuery("Unknown command"), null);
});

test("gameTimeTicksToDays converts total world ticks to elapsed days", () => {
  assert.equal(gameTimeTicksToDays(0), 0);
  assert.equal(gameTimeTicksToDays(23_999), 0);
  assert.equal(gameTimeTicksToDays(24_000), 1);
  assert.equal(gameTimeTicksToDays(20_208_000), 842);
});

test("getWorldPulse samples tps + clock when RCON answers", async () => {
  const replies: Record<string, string> = {
    tps: "TPS from last 1m, 5m, 15m: 20.0, 20.0, 19.9",
    "time query daytime": "The time is 6000",
    "time query gametime": "The time is 20208000",
  };
  const pulse = await getWorldPulse((cmd) =>
    Promise.resolve(replies[cmd] ?? ""),
  );
  assert.equal(pulse.available, true);
  assert.deepEqual(pulse.tps, { m1: 20, m5: 20, m15: 19.9 });
  assert.equal(pulse.dayTime, 6000);
  assert.equal(pulse.dayNumber, 842);
  assert.equal(pulse.error, null);
});

test("getWorldPulse reports unavailable when RCON throws", async () => {
  const pulse = await getWorldPulse(() => {
    throw new Error("Minecraft server unreachable: ECONNREFUSED");
  });
  assert.equal(pulse.available, false);
  assert.equal(pulse.tps, null);
  assert.equal(pulse.dayTime, null);
  assert.equal(pulse.dayNumber, null);
  assert.ok(pulse.error?.includes("unreachable"));
});

test("getWorldPulse queries tps on a plugin loader", async () => {
  const replies: Record<string, string> = {
    tps: "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0",
    "time query daytime": "The time is 6000",
    "time query gametime": "The time is 20208000",
  };
  const pulse = await getWorldPulse(
    (cmd) => Promise.resolve(replies[cmd] ?? ""),
    getLoaderById("paper"),
  );
  assert.equal(pulse.tpsSupported, true);
  assert.deepEqual(pulse.tps, { m1: 20, m5: 20, m15: 20 });
  assert.equal(pulse.loaderLabel, "Paper");
});

test("getWorldPulse skips tps on a non-plugin loader but keeps the clock", async () => {
  const issued: string[] = [];
  const replies: Record<string, string> = {
    "time query daytime": "The time is 6000",
    "time query gametime": "The time is 20208000",
  };
  const pulse = await getWorldPulse((cmd) => {
    issued.push(cmd);
    return Promise.resolve(replies[cmd] ?? "");
  }, getLoaderById("fabric"));
  assert.equal(issued.includes("tps"), false, "no tps command issued");
  assert.equal(pulse.tpsSupported, false);
  assert.equal(pulse.tps, null);
  assert.equal(pulse.available, true);
  assert.equal(pulse.dayTime, 6000);
  assert.equal(pulse.dayNumber, 842);
  assert.equal(pulse.loaderLabel, "Fabric");
});
