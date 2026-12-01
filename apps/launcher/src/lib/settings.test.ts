import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clampMemory,
  DEFAULT_SETTINGS,
  MEMORY_MAX_GB,
  MEMORY_MIN_GB,
  normalizeSettings,
  normalizeWindowSize,
  parseJvmArgs,
  shortPath,
  WINDOW_MAX_PX,
  WINDOW_MIN_PX,
} from "./settings";

test("clampMemory keeps in-range values, clamps out-of-range, rounds floats", () => {
  assert.equal(clampMemory(8), 8);
  assert.equal(clampMemory(100), MEMORY_MAX_GB);
  assert.equal(clampMemory(1), MEMORY_MIN_GB);
  assert.equal(clampMemory(6.4), 6);
  assert.equal(clampMemory(6.6), 7);
});

test("clampMemory falls back to the default for non-finite input", () => {
  assert.equal(clampMemory(NaN), DEFAULT_SETTINGS.memoryGb);
  assert.equal(clampMemory(Infinity), DEFAULT_SETTINGS.memoryGb);
});

test("normalizeSettings returns defaults for null / undefined / empty", () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
});

test("normalizeSettings coerces an invalid java runtime to bundled", () => {
  assert.equal(
    normalizeSettings({ javaRuntime: "garbage" as never }).javaRuntime,
    "bundled",
  );
  assert.equal(normalizeSettings({ javaRuntime: "system" }).javaRuntime, "system");
  assert.equal(normalizeSettings({ javaRuntime: "bundled" }).javaRuntime, "bundled");
});

test("normalizeSettings clamps memory into the supported range", () => {
  assert.equal(normalizeSettings({ memoryGb: 999 }).memoryGb, MEMORY_MAX_GB);
  assert.equal(normalizeSettings({ memoryGb: 0 }).memoryGb, MEMORY_MIN_GB);
  assert.equal(normalizeSettings({ memoryGb: 8 }).memoryGb, 8);
});

test("shortPath abbreviates deep paths Finder-style, passes short ones through", () => {
  assert.equal(
    shortPath("~/Library/Application Support/Beacon"),
    "~/Library/…/Beacon",
  );
  assert.equal(shortPath("C:/Users/avenelle/AppData/Beacon"), "C:/Users/…/Beacon");
  assert.equal(shortPath("~/Beacon"), "~/Beacon");
  assert.equal(shortPath("a/b/c"), "a/b/c");
});

test("parseJvmArgs splits on whitespace and honors quotes, dropping empties", () => {
  assert.deepEqual(parseJvmArgs(""), []);
  assert.deepEqual(parseJvmArgs("   "), []);
  assert.deepEqual(parseJvmArgs("-XX:+UseG1GC  -Dfoo=bar"), ["-XX:+UseG1GC", "-Dfoo=bar"]);
  assert.deepEqual(parseJvmArgs("-Dx=1\n-Dy=2"), ["-Dx=1", "-Dy=2"]);
  // A quoted value with spaces stays one token.
  assert.deepEqual(parseJvmArgs('-Dpath="/a b/c" -Dz=9'), ["-Dpath=/a b/c", "-Dz=9"]);
  assert.deepEqual(parseJvmArgs("-Dq='one two'"), ["-Dq=one two"]);
});

test("normalizeWindowSize clamps a valid size and rejects malformed input", () => {
  assert.deepEqual(normalizeWindowSize({ width: 1280, height: 720 }), {
    width: 1280,
    height: 720,
  });
  assert.deepEqual(normalizeWindowSize({ width: 10, height: 999999 }), {
    width: WINDOW_MIN_PX,
    height: WINDOW_MAX_PX,
  });
  assert.equal(normalizeWindowSize(null), null);
  assert.equal(normalizeWindowSize({ width: 1280 }), null);
  assert.equal(normalizeWindowSize({ width: "wide", height: 720 }), null);
});

test("normalizeSettings fills the advanced defaults and round-trips them", () => {
  assert.equal(normalizeSettings(null).jvmArgs, "");
  assert.equal(normalizeSettings(null).windowSize, null);
  assert.equal(normalizeSettings({ jvmArgs: 5 as never }).jvmArgs, "");
  const set = normalizeSettings({ jvmArgs: "-Xss2m", windowSize: { width: 800, height: 600 } });
  assert.equal(set.jvmArgs, "-Xss2m");
  assert.deepEqual(set.windowSize, { width: 800, height: 600 });
});

test("normalizeSettings defaults game-options sharing ON, honoring only an explicit opt-out", () => {
  assert.equal(normalizeSettings(null).syncGameOptions, true);
  assert.equal(normalizeSettings({}).syncGameOptions, true);
  assert.equal(
    normalizeSettings({ syncGameOptions: "no" as never }).syncGameOptions,
    true,
  );
  assert.equal(normalizeSettings({ syncGameOptions: false }).syncGameOptions, false);
  assert.equal(normalizeSettings({ syncGameOptions: true }).syncGameOptions, true);
});

test("normalizeSettings defaults mod updates to compatibility and accepts explicit policies", () => {
  assert.equal(normalizeSettings(null).modUpdatePolicy, "compatible");
  assert.equal(normalizeSettings({ modUpdatePolicy: "latest" }).modUpdatePolicy, "latest");
  assert.equal(normalizeSettings({ modUpdatePolicy: "loadout" }).modUpdatePolicy, "loadout");
  assert.equal(
    normalizeSettings({ modUpdatePolicy: "anything" as never }).modUpdatePolicy,
    "compatible",
  );
});
