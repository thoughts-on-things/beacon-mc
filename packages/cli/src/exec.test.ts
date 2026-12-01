import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./exec.js";

test("run enforces timeoutMs so a wedged child can't hang its caller", async () => {
  const started = Date.now();
  const result = await run("sleep", ["30"], { quiet: true, timeoutMs: 200 });
  assert.ok(Date.now() - started < 15_000, "returned well before the child would");
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /timed out/);
});

test("run without a timeout behaves as before", async () => {
  const result = await run("sh", ["-c", "echo ok"], { quiet: true });
  assert.equal(result.code, 0);
  assert.equal(result.timedOut, undefined);
  assert.equal(result.stdout.trim(), "ok");
});
