import assert from "node:assert/strict";
import { test } from "node:test";

import type { ActivePlayTarget } from "@thoughts-on-things/beacon-protocol/play";

import { classifyActivePlayTarget, playTargetUrl } from "./play-target";

const BASE_TARGET: ActivePlayTarget = {
  loadoutId: "lo_fabric",
  name: "Fabric pack",
  summary: null,
  loader: "fabric",
  mcVersion: "1.21.1",
  launchable: true,
  shared: true,
};

test("playTargetUrl builds the beacon /api/play route", () => {
  assert.equal(
    playTargetUrl("https://friends.beacon-mc.io/b/friends"),
    "https://friends.beacon-mc.io/api/play",
  );
  assert.equal(playTargetUrl("not a url"), null);
});

test("classifyActivePlayTarget allows shared launchable loadouts", () => {
  assert.deepEqual(classifyActivePlayTarget(BASE_TARGET), {
    status: "play",
    target: BASE_TARGET,
  });
});

test("classifyActivePlayTarget allows launchable member-only loadouts", () => {
  assert.deepEqual(
    classifyActivePlayTarget({ ...BASE_TARGET, shared: false }),
    {
      status: "play",
      target: { ...BASE_TARGET, shared: false },
    },
  );
});

test("classifyActivePlayTarget marks unsupported or missing targets as web-only", () => {
  assert.deepEqual(
    classifyActivePlayTarget({ ...BASE_TARGET, launchable: false }),
    { status: "web", reason: "unsupported" },
  );
  assert.deepEqual(classifyActivePlayTarget(null), {
    status: "web",
    reason: "unavailable",
  });
});
