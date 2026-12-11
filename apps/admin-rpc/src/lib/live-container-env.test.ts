import { test } from "node:test";
import assert from "node:assert/strict";

import {
  getLiveContainerEnv,
  getLiveLoader,
  invalidateLiveContainerEnvCache,
} from "./live-container-env.js";

test("getLiveContainerEnv caches within the TTL and re-inspects after invalidation", async () => {
  // The cache is module-global; start clean so prior tests can't bleed in.
  invalidateLiveContainerEnvCache();

  let calls = 0;
  const inspect = async (): Promise<Record<string, string>> => {
    calls += 1;
    return { TYPE: calls === 1 ? "PAPER" : "FABRIC" };
  };

  // First read populates the cache; the second within the TTL is served from
  // it (no second inspect).
  assert.deepEqual(await getLiveContainerEnv(inspect), { TYPE: "PAPER" });
  assert.deepEqual(await getLiveContainerEnv(inspect), { TYPE: "PAPER" });
  assert.equal(calls, 1);

  // After a recreate invalidates the cache, the next read re-inspects and
  // reflects the new container env — the fix for post-apply phantom drift.
  invalidateLiveContainerEnvCache();
  assert.deepEqual(await getLiveContainerEnv(inspect), { TYPE: "FABRIC" });
  assert.equal(calls, 2);
});

test("getLiveContainerEnv never caches a failed inspect", async () => {
  invalidateLiveContainerEnvCache();
  let calls = 0;
  const failing = async (): Promise<Record<string, string>> => {
    calls += 1;
    throw new Error("docker socket unavailable");
  };

  // A failed inspect yields {} and is NOT cached, so the next call retries
  // (otherwise a transient socket blip would mask the container for the TTL).
  assert.deepEqual(await getLiveContainerEnv(failing), {});
  assert.deepEqual(await getLiveContainerEnv(failing), {});
  assert.equal(calls, 2);
});

test("getLiveLoader keeps the last known loader when an inspect fails", async () => {
  invalidateLiveContainerEnvCache();
  assert.equal((await getLiveLoader(async () => ({ TYPE: "PUMPKIN" }))).id, "pumpkin");
  invalidateLiveContainerEnvCache();
  const failing = async (): Promise<Record<string, string>> => {
    throw new Error("docker socket unavailable");
  };
  // Not the default loader: a blip must not route a Pumpkin server to RCON.
  assert.equal((await getLiveLoader(failing)).id, "pumpkin");
});
