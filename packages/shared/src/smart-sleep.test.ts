import assert from "node:assert/strict";
import test from "node:test";
import {
  applySmartSleepRuntimeEnv,
  smartSleepMode,
  smartSleepSeconds,
} from "./smart-sleep.js";

test("smart sleep selects native pause from 1.21.2 onward", () => {
  assert.equal(smartSleepMode("1.21.1", 60), "legacy");
  assert.equal(smartSleepMode("1.21.2", 60), "native");
  assert.equal(smartSleepMode("26.1.2", 60), "native");
  assert.equal(smartSleepMode("SNAPSHOT", 60), "legacy");
  assert.equal(smartSleepMode("1.21.1", 0), "disabled");
});

test("smart sleep normalizes missing and invalid timeouts", () => {
  assert.equal(smartSleepSeconds({}), 60);
  assert.equal(smartSleepSeconds({ PAUSE_WHEN_EMPTY_SECONDS: "120" }), 120);
  assert.equal(smartSleepSeconds({ PAUSE_WHEN_EMPTY_SECONDS: "nope" }), 60);
  assert.equal(smartSleepSeconds({ PAUSE_WHEN_EMPTY_SECONDS: "999999" }), 86_400);
});

test("runtime env keeps native and legacy implementations on one timeout", () => {
  const legacy = Object.fromEntries(
    applySmartSleepRuntimeEnv([
      "VERSION=1.21.1",
      "PAUSE_WHEN_EMPTY_SECONDS=90",
      "MAX_TICK_TIME=60000",
    ]).map((entry) => entry.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
  assert.equal(legacy.ENABLE_AUTOPAUSE, "TRUE");
  assert.equal(legacy.AUTOPAUSE_TIMEOUT_EST, "90");
  assert.equal(legacy.MAX_TICK_TIME, "-1");

  const modern = Object.fromEntries(
    applySmartSleepRuntimeEnv([
      "VERSION=26.1.2",
      "PAUSE_WHEN_EMPTY_SECONDS=90",
      "MAX_TICK_TIME=60000",
    ]).map((entry) => entry.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
  assert.equal(modern.ENABLE_AUTOPAUSE, "FALSE");
  assert.equal(modern.AUTOPAUSE_TIMEOUT_EST, "90");
  assert.equal(modern.MAX_TICK_TIME, "60000");
});

test("runtime env truly disables fallback and preserves a knock interface override", () => {
  const disabled = Object.fromEntries(
    applySmartSleepRuntimeEnv([
      "VERSION=1.21.1",
      "PAUSE_WHEN_EMPTY_SECONDS=0",
      "ENABLE_AUTOPAUSE=TRUE",
      "AUTOPAUSE_KNOCK_INTERFACE=ens18",
    ]).map((entry) => entry.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
  assert.equal(disabled.ENABLE_AUTOPAUSE, "FALSE");
  assert.equal(disabled.AUTOPAUSE_KNOCK_INTERFACE, "ens18");
});

test("runtime env restores the watchdog after leaving legacy mode", () => {
  const legacy = applySmartSleepRuntimeEnv(
    ["VERSION=1.21.1", "MAX_TICK_TIME=120000"],
    { MAX_TICK_TIME: "120000" },
  );
  const modern = Object.fromEntries(
    applySmartSleepRuntimeEnv(
      legacy.map((entry) =>
        entry.startsWith("VERSION=") ? "VERSION=26.1.2" : entry,
      ),
      { MAX_TICK_TIME: "120000" },
    ).map((entry) => entry.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
  assert.equal(modern.MAX_TICK_TIME, "120000");
  assert.equal("AUTOPAUSE_BEACON_MAX_TICK_TIME_ORIGINAL" in modern, false);
});

test("runtime env removes a watchdog that was originally absent", () => {
  const legacy = applySmartSleepRuntimeEnv(["VERSION=1.21.1"]);
  const modern = Object.fromEntries(
    applySmartSleepRuntimeEnv(
      legacy.map((entry) =>
        entry.startsWith("VERSION=") ? "VERSION=26.1.2" : entry,
      ),
      {},
    ).map((entry) => entry.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
  assert.equal("MAX_TICK_TIME" in modern, false);
  assert.equal("AUTOPAUSE_BEACON_MAX_TICK_TIME_ORIGINAL" in modern, false);
});
