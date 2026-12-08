import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMspt, parseTps, readMspt, readTps } from "./tick-metrics.js";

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

const MSPT_REPLY =
  "§6Server tick times §7(§eavg§7/§emin§7/§emax§7)§8 from last 5s§7,§8 10s§7,§8 1m§7:\n" +
  "§7◴ §a4.32§7/§a3.10§7/§a8.40§7,§8 §a4.50§7/§a3.20§7/§a9.10§7,§8 §a4.60§7/§a3.30§7/§a12.0";

test("parseMspt takes the first avg/min/max triple, ignoring the header", () => {
  assert.deepEqual(parseMspt(MSPT_REPLY), { avg: 4.32, min: 3.1, max: 8.4 });
});

test("parseMspt parses a plain unformatted reply", () => {
  assert.deepEqual(parseMspt("avg/min/max: 51.0/12.0/180.0"), {
    avg: 51,
    min: 12,
    max: 180,
  });
});

test("parseMspt returns null for an older Paper without the command", () => {
  assert.equal(parseMspt("Unknown or incomplete command"), null);
});

test("readTps and readMspt ask Paper's tick commands", async () => {
  const issued: string[] = [];
  const run = async (command: string) => {
    issued.push(command);
    return command === "tps" ? "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0" : MSPT_REPLY;
  };
  assert.deepEqual(await readTps(run), { m1: 20, m5: 20, m15: 20 });
  assert.deepEqual(await readMspt(run), { avg: 4.32, min: 3.1, max: 8.4 });
  assert.deepEqual(issued, ["tps", "mspt"]);
});
