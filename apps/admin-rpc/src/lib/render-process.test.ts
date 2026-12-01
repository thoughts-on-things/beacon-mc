import test from "node:test";
import assert from "node:assert/strict";

import { resolveRenderSpawn } from "./render-process.js";

test("resolveRenderSpawn wraps the renderer in nice and ionice", () => {
  const result = resolveRenderSpawn(["render", "world"], {
    command: "/usr/local/bin/vantage",
    nice: "19",
    ioniceClass: "3",
    has: () => true,
  });
  assert.equal(result.command, "nice");
  assert.deepEqual(result.args, [
    "-n", "19", "ionice", "-c", "3", "/usr/local/bin/vantage", "render", "world",
  ]);
});

test("resolveRenderSpawn falls back to the renderer binary", () => {
  const result = resolveRenderSpawn(["render", "world"], {
    command: "/usr/local/bin/vantage",
    has: () => false,
  });
  assert.deepEqual(result, {
    command: "/usr/local/bin/vantage",
    args: ["render", "world"],
  });
});
