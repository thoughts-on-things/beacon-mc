import assert from "node:assert/strict";
import { test } from "node:test";

import type { ContainerSummary } from "./docker.js";
import { fleetFromContainers } from "./fleet.js";

function container(overrides: Partial<ContainerSummary>): ContainerSummary {
  return {
    id: "x",
    name: "c",
    image: "ghcr.io/thoughts-on-things/beacon/admin-rpc:0.41.0",
    state: "running",
    status: "Up 2 days",
    labels: {},
    ...overrides,
  };
}

test("fleetFromContainers folds admin-rpc containers into one row per beacon", () => {
  const fleet = fleetFromContainers(
    [
      container({
        labels: {
          "com.docker.compose.project": "survival",
          "com.docker.compose.service": "admin-rpc",
        },
        image: "ghcr.io/thoughts-on-things/beacon/admin-rpc:0.42.0",
      }),
      container({
        labels: {
          "com.docker.compose.project": "creative",
          "com.docker.compose.service": "admin-rpc",
        },
        image: "ghcr.io/thoughts-on-things/beacon/admin-rpc:0.40.0",
        state: "exited",
      }),
      // Same project's minecraft container must not produce a row.
      container({
        labels: {
          "com.docker.compose.project": "survival",
          "com.docker.compose.service": "minecraft",
        },
        image: "itzg/minecraft-server:java25",
      }),
      // Non-compose container: ignored.
      container({ labels: {} }),
    ],
    "survival",
  );

  assert.deepEqual(fleet, [
    { project: "creative", version: "0.40.0", running: false, self: false },
    { project: "survival", version: "0.42.0", running: true, self: true },
  ]);
});

test("fleetFromContainers prefers the running container over a stopped duplicate", () => {
  const labels = {
    "com.docker.compose.project": "survival",
    "com.docker.compose.service": "admin-rpc",
  };
  const fleet = fleetFromContainers(
    [
      container({ labels, state: "exited", image: "mc/admin-rpc:old" }),
      container({ labels, state: "running", image: "mc/admin-rpc:dev" }),
    ],
    null,
  );
  assert.deepEqual(fleet, [
    { project: "survival", version: "dev", running: true, self: false },
  ]);
});
