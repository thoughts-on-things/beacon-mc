import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildRoster,
  collectRoster,
  createRosterPublisher,
  parseBatchedEntityData,
  parseNbtNumberList,
  parseNbtQuotedString,
  rosterDocument,
  rosterPayload,
} from "./map-players.js";
import { parsePlayerList } from "./server/vanilla-control.js";
import { fakeServer } from "../test-support/fake-server.js";

const LIST =
  "There are 2 of a max of 20 players online: Steve (91c71e4a-146c-4788-bbb9-39002556a24e), Alex (2f1b1d84-3a1a-4b2a-9a2c-2b0a1c6d5e4f)";

test("parseBatchedEntityData attributes each line to the player that answered", () => {
  const parsed = parseBatchedEntityData(
    [
      "Steve has the following entity data: [383.22d, 70.0d, -206.15d]",
      "Alex has the following entity data: [1.0d, 64.0d, 2.0d]",
    ].join("\n"),
  );
  assert.equal(parsed.get("steve"), "[383.22d, 70.0d, -206.15d]");
  assert.equal(parsed.get("alex"), "[1.0d, 64.0d, 2.0d]");
});

test("parseBatchedEntityData skips lines that are not entity data", () => {
  // A server with nobody online, and a fork that chats into the same reply:
  // neither may become a phantom player.
  const parsed = parseBatchedEntityData(
    ["No entity was found", "", "[Rcon] something else entirely"].join("\n"),
  );
  assert.equal(parsed.size, 0);
});

test("parseNbtNumberList ignores type suffixes and rejects partial reads", () => {
  assert.deepEqual(parseNbtNumberList("[383.22d, 70.0d, -206.15d]", 3), [
    383.22, 70, -206.15,
  ]);
  assert.deepEqual(parseNbtNumberList("[8.8f, 13.9f]", 2), [8.8, 13.9]);
  // Two of three coordinates is a miss, not a plausible-looking position.
  assert.equal(parseNbtNumberList("[1.0d, 2.0d]", 3), null);
  assert.equal(parseNbtNumberList('"minecraft:overworld"', 3), null);
  assert.equal(parseNbtNumberList("", 3), null);
});

test("parseNbtQuotedString unwraps a resource id", () => {
  assert.equal(
    parseNbtQuotedString('"minecraft:the_nether"'),
    "minecraft:the_nether",
  );
  assert.equal(parseNbtQuotedString("minecraft:overworld"), null);
  assert.equal(parseNbtQuotedString('""'), null);
});

test("buildRoster stitches the five replies into one roster", () => {
  const roster = buildRoster({
    online: parsePlayerList(LIST).players,
    pos: [
      "Steve has the following entity data: [383.22d, 70.0d, -206.15d]",
      "Alex has the following entity data: [-12.5d, 31.0d, 640.75d]",
    ].join("\n"),
    rotation: [
      "Steve has the following entity data: [8.8f, 13.9f]",
      "Alex has the following entity data: [-170.25f, -3.5f]",
    ].join("\n"),
    dimension: [
      'Steve has the following entity data: "minecraft:overworld"',
      'Alex has the following entity data: "minecraft:the_nether"',
    ].join("\n"),
    health: [
      "Steve has the following entity data: 20.0f",
      "Alex has the following entity data: 13.5f",
    ].join("\n"),
  });

  assert.deepEqual(roster, [
    {
      uuid: "91c71e4a-146c-4788-bbb9-39002556a24e",
      name: "Steve",
      x: 383.22,
      y: 70,
      z: -206.15,
      yaw: 8.8,
      pitch: 13.9,
      dimension: "minecraft:overworld",
      health: 20,
    },
    {
      uuid: "2f1b1d84-3a1a-4b2a-9a2c-2b0a1c6d5e4f",
      name: "Alex",
      x: -12.5,
      y: 31,
      z: 640.75,
      yaw: -170.25,
      pitch: -3.5,
      dimension: "minecraft:the_nether",
      health: 13.5,
    },
  ]);
});

test("buildRoster keeps a player whose optional fields didn't answer", () => {
  // Position is the only field a player cannot appear without; a dropped
  // rotation or health must not cost them their place on the map.
  const roster = buildRoster({
    online: parsePlayerList("There are 1 of a max of 20 players online: Steve").players,
    pos: "Steve has the following entity data: [0.0d, 64.0d, 0.0d]",
    rotation: "No entity was found",
    dimension: "",
    health: "",
  });
  assert.equal(roster.length, 1);
  assert.deepEqual(roster[0], {
    uuid: null,
    name: "Steve",
    x: 0,
    y: 64,
    z: 0,
    yaw: 0,
    pitch: 0,
    dimension: null,
    health: null,
  });
});

test("buildRoster drops anyone the position reply didn't cover", () => {
  // The selector excludes spectators, so they appear in `list` but never in
  // the fanned-out queries — and must not be drawn from a stale guess.
  const roster = buildRoster({
    online: parsePlayerList(LIST).players,
    pos: "Steve has the following entity data: [0.0d, 64.0d, 0.0d]",
    rotation: "",
    dimension: "",
    health: "",
  });
  assert.deepEqual(
    roster.map((player) => player.name),
    ["Steve"],
  );
});

test("rosterDocument writes the live-feed shape Vantage parses", () => {
  const document = JSON.parse(
    rosterDocument(
      rosterPayload([
        {
          uuid: "91c71e4a-146c-4788-bbb9-39002556a24e",
          name: "Steve",
          x: 383.2249,
          y: 70,
          z: -206.15,
          yaw: 8.84,
          pitch: 13.91,
          dimension: "minecraft:overworld",
          health: 19.96,
        },
      ]),
      1785976798928,
    ),
  );
  assert.deepEqual(document, {
    format: 1,
    // "host" is what marks these as live reports rather than last-known
    // positions off disk, which is what keeps them drawn solid.
    source: "host",
    updated: 1785976798928,
    players: [
      {
        uuid: "91c71e4a-146c-4788-bbb9-39002556a24e",
        name: "Steve",
        position: { x: 383.22, y: 70, z: -206.15 },
        rotation: { yaw: 8.8, pitch: 13.9 },
        dimension: "minecraft:overworld",
        health: 20,
      },
    ],
  });
});

test("rosterPayload leaves out fields it has no value for", () => {
  const players = JSON.parse(
    rosterPayload([
      {
        uuid: null,
        name: "Steve",
        x: 0,
        y: 64,
        z: 0,
        yaw: 0,
        pitch: 0,
        dimension: null,
        health: null,
      },
    ]),
  ) as Record<string, unknown>[];
  assert.deepEqual(Object.keys(players[0]!), ["name", "position", "rotation"]);
});

test("rosterPayload is byte-identical while nobody moves", () => {
  // This is what lets the publisher skip the write, Vantage's ETag hold, and
  // every open map answer its next poll with a 304 instead of the roster.
  const standing = (x: number) => [
    {
      uuid: "91c71e4a-146c-4788-bbb9-39002556a24e",
      name: "Steve",
      x,
      y: 64,
      z: 0,
      yaw: 0,
      pitch: 0,
      dimension: "minecraft:overworld",
      health: 20,
    },
  ];
  // Sub-centimetre jitter from the server's own physics is not movement.
  assert.equal(rosterPayload(standing(10.0001)), rosterPayload(standing(10)));
  assert.notEqual(rosterPayload(standing(11)), rosterPayload(standing(10)));
});

test("collectRoster costs a fixed five commands whatever the player count", async () => {
  const asked: string[] = [];
  const roster = await collectRoster(
    fakeServer(async (command) => {
      asked.push(command);
      if (command === "list uuids") return LIST;
      if (command.endsWith("Pos")) {
        return [
          "Steve has the following entity data: [1.0d, 64.0d, 2.0d]",
          "Alex has the following entity data: [3.0d, 65.0d, 4.0d]",
        ].join("\n");
      }
      return "No entity was found";
    }),
  );

  assert.equal(roster.length, 2);
  assert.equal(asked.length, 5);
  // Spectators are excluded at the source: deciding who appears on a live
  // player map is the host's job, not the renderer's.
  for (const command of asked.slice(1)) {
    assert.match(command, /^execute as @a\[gamemode=!spectator\] run data get/);
  }
});

test("the publisher writes a changed roster and skips an unchanged one", async () => {
  const wrote: string[] = [];
  const publisher = createRosterPublisher({
    now: () => 1785976798928,
    write: async (_paths: readonly string[], document: string) => {
      wrote.push(document);
    },
  });
  const paths = ["/tmp/players.json"];
  const steve = [
    {
      uuid: null,
      name: "Steve",
      x: 0,
      y: 64,
      z: 0,
      yaw: 0,
      pitch: 0,
      dimension: "minecraft:overworld",
      health: 20,
    },
  ];

  assert.equal(await publisher.publish(paths, steve), true);
  // Same roster, same bytes: the write is skipped so Vantage's ETag holds.
  assert.equal(await publisher.publish(paths, steve), false);
  assert.equal(wrote.length, 1);

  // Steve logged off (or the server stopped answering) — an emptied roster is a
  // change and must reach the file.
  assert.equal(await publisher.publish(paths, []), true);
  assert.equal(await publisher.publish(paths, []), false);
  assert.equal(wrote.length, 2);
  assert.deepEqual(JSON.parse(wrote[1]!).players, []);
});

test("an unreachable server blanks the roster instead of leaving it standing", async () => {
  // `collectRoster` rejects when the server is down. The supervisor's contract is
  // that the published document still stops naming anyone: it is marked
  // `source: "host"`, so a viewer draws whatever is in it as live positions —
  // a stopped server must not leave the map showing where people were when
  // it went down.
  await assert.rejects(
    collectRoster(
      fakeServer(async () => {
        throw new Error("Minecraft server unreachable: ECONNREFUSED");
      }),
    ),
    /unreachable/,
  );

  const wrote: string[] = [];
  const publisher = createRosterPublisher({
    now: () => 1785976798928,
    write: async (_paths: readonly string[], document: string) => {
      wrote.push(document);
    },
  });
  const paths = ["/tmp/players.json"];
  await publisher.publish(paths, [
    {
      uuid: null,
      name: "Steve",
      x: 12,
      y: 64,
      z: 34,
      yaw: 0,
      pitch: 0,
      dimension: "minecraft:overworld",
      health: 20,
    },
  ]);
  await publisher.publish(paths, []);
  assert.equal(JSON.parse(wrote.at(-1)!).players.length, 0);
});

test("a new destination is published even when the roster hasn't changed", async () => {
  // A scheduled map gains a dimension without a re-apply: the next pass
  // renders it and the viewer offers the tab. The roster has to follow, and
  // "nobody moved" must not be the reason the new file never appears — which
  // is why the dedupe is keyed on the destinations as well as the roster.
  const wrote: Array<{ paths: readonly string[]; document: string }> = [];
  const publisher = createRosterPublisher({
    now: () => 1785976798928,
    write: async (paths: readonly string[], document: string) => {
      wrote.push({ paths, document });
    },
  });
  const roster = [
    {
      uuid: null,
      name: "Steve",
      x: 0,
      y: 64,
      z: 0,
      yaw: 0,
      pitch: 0,
      dimension: "minecraft:overworld",
      health: 20,
    },
  ];
  const overworld = ["/out/players.json"];
  const withNether = ["/out/players.json", "/out/the_nether/players.json"];

  assert.equal(await publisher.publish(overworld, roster), true);
  // Same roster, same destinations: skipped, which is what keeps an idle
  // server's map on 304s.
  assert.equal(await publisher.publish(overworld, roster), false);
  assert.equal(wrote.length, 1);

  // The nether appeared. Nobody moved, and the file still has to be written.
  assert.equal(await publisher.publish(withNether, roster), true);
  assert.deepEqual(wrote.at(-1)!.paths, withNether);
  assert.equal(await publisher.publish(withNether, roster), false);
  assert.equal(wrote.length, 2);
});
