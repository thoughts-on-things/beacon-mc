import assert from "node:assert/strict";
import test from "node:test";
import { parseHelperInspect, runningUpgradeHelperHold } from "./upgrade-lock.js";
import type { CommandResult } from "./exec.js";

test("parseHelperInspect reads a running helper's hold", () => {
  const labels = JSON.stringify({
    "sh.beacon.upgrade-helper": "true",
    "sh.beacon.upgrade-project": "beacon-smp",
    "sh.beacon.upgrade-target": "0.43.0",
  });
  assert.deepEqual(parseHelperInspect(`true ${labels}\n`), {
    project: "beacon-smp",
    target: "0.43.0",
  });
});

test("parseHelperInspect treats a stopped helper as no hold", () => {
  assert.equal(parseHelperInspect('false {"sh.beacon.upgrade-helper":"true"}'), null);
});

test("parseHelperInspect tolerates unreadable labels on a running helper", () => {
  assert.deepEqual(parseHelperInspect("true not-json"), {
    project: null,
    target: null,
  });
});

test("runningUpgradeHelperHold reads docker-inspect failure as not held", async () => {
  const runner = async (): Promise<CommandResult> => ({
    code: 1,
    stdout: "",
    stderr: "Error: No such object: beacon-upgrade-helper",
  });
  assert.equal(await runningUpgradeHelperHold(runner), null);
});
