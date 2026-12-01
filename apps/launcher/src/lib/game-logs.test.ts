import assert from "node:assert/strict";
import { test } from "node:test";

import { appendLogLines, describeExit, logLineLevel } from "./game-logs";

test("appendLogLines: appends and returns the same array for an empty batch", () => {
  const existing = ["a"];
  assert.equal(appendLogLines(existing, []), existing);
  assert.deepEqual(appendLogLines(["a"], ["b", "c"]), ["a", "b", "c"]);
});

test("appendLogLines: caps to the newest lines", () => {
  const out = appendLogLines(["1", "2", "3"], ["4", "5"], 3);
  assert.deepEqual(out, ["3", "4", "5"]);
});

test("logLineLevel: log4j markers map to their level", () => {
  assert.equal(logLineLevel("[12:00:00] [Render thread/INFO]: Setting user"), "info");
  assert.equal(logLineLevel("[12:00:00] [main/WARN]: Mod X is outdated"), "warn");
  assert.equal(logLineLevel("[12:00:00] [main/ERROR]: Boom"), "error");
  assert.equal(logLineLevel("[main/FATAL]: dead"), "error");
});

test("logLineLevel: bare JVM failures read as errors", () => {
  // A module conflict (the historic Forge/NeoForge boot crash) never reaches a
  // logger — it's a raw stack on stderr, and the console must flag it.
  assert.equal(
    logLineLevel("Exception in thread \"main\" java.lang.module.ResolutionException"),
    "error",
  );
  assert.equal(logLineLevel("\tat java.base/jdk.internal.module.Foo.bar(Foo.java:1)"), "error");
  assert.equal(logLineLevel("Caused by: java.lang.IllegalStateException"), "error");
  assert.equal(logLineLevel("Error occurred during initialization of boot layer"), "error");
});

test("describeExit: only 0 is a clean close", () => {
  assert.equal(describeExit(0).crashed, false);
  assert.equal(describeExit(1).crashed, true);
  assert.equal(describeExit(-1).crashed, true);
  assert.match(describeExit(1).message, /code 1/);
});
