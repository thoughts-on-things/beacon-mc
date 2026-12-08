import assert from "node:assert/strict";
import { test } from "node:test";

import {
  collectFocusPoints,
  dedupeByTile,
  focusDocument,
  focusPointsFromRoster,
} from "./map-focus.js";
import { fakeServer } from "../test-support/fake-server.js";

const player = (
  name: string,
  x: number,
  z: number,
  dimension: string | null = "minecraft:overworld",
) => ({
  uuid: null,
  name,
  x,
  y: 64,
  z,
  yaw: 0,
  pitch: 0,
  dimension,
  health: null,
});

test("dedupeByTile collapses a party in one base and snaps to tile origins", () => {
  // 8-chunk tiles span 128 blocks.
  const points = dedupeByTile(
    [
      { x: 10, z: 20 },
      { x: 100, z: 40 }, // same tile as the first
      { x: -1, z: -1 }, // tile (-1,-1): floor, not truncate
      { x: 900, z: 0 },
    ],
    8,
  );
  assert.deepEqual(points, [
    { x: 0, z: 0 },
    { x: -128, z: -128 },
    { x: 896, z: 0 },
  ]);
});

test("dedupeByTile bounds how many areas it asks the sidecar to warm", () => {
  const crowd = Array.from({ length: 40 }, (_, i) => ({ x: i * 1000, z: 0 }));
  assert.equal(dedupeByTile(crowd, 8).length, 16);
});

test("focusPointsFromRoster warms around the overworld players only", () => {
  // Nether coordinates are 1/8 scale, so warming the overworld around them
  // would bake terrain eight times too close to spawn.
  assert.deepEqual(
    focusPointsFromRoster(
      [
        player("Steve", 500, 500),
        player("Netherling", 10, 10, "minecraft:the_nether"),
        player("Ender", 0, 0, "minecraft:the_end"),
        player("Alex", -4000, 2000),
      ],
      8,
    ),
    [
      { x: 384, z: 384 },
      { x: -4096, z: 1920 },
    ],
  );
});

test("focusPointsFromRoster keeps a player whose dimension didn't parse", () => {
  // A fork that answers `data get entity` differently would otherwise cost
  // the whole feature; the points are advisory scheduling hints.
  assert.deepEqual(
    focusPointsFromRoster([player("Nomad", 1000, 1000, null)], 8),
    [{ x: 896, z: 896 }],
  );
});

test("collectFocusPoints returns nothing when the server is empty", async () => {
  const points = await collectFocusPoints({
    tileChunks: 8,
    server: fakeServer(async (command) =>
      command === "list uuids"
        ? "There are 0 of a max of 20 players online:"
        : "No entity was found",
    ),
  });
  assert.deepEqual(points, []);
  assert.equal(focusDocument(points), '{"points":[]}\n');
});

test("focusDocument writes the shape the sidecar parses", () => {
  assert.equal(
    focusDocument([{ x: 128, z: -256 }]),
    '{"points":[{"x":128,"z":-256}]}\n',
  );
});
