import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateWeeklyChronicle,
  startOfUtcWeek,
  type DailySummaryBundle,
  type PlayerSummary,
} from "./summary-service.js";

function player(
  date: string,
  username: string,
  args: {
    playtime?: number;
    distance?: number;
    blocks?: number;
    deaths?: number;
    sessions?: number;
    advancements?: string[];
  } = {},
): PlayerSummary {
  const lower = username.toLowerCase();
  return {
    date,
    scope: `player:${lower}`,
    mcUsername: username,
    mcUsernameLower: lower,
    mcUuid: `${lower}-uuid`,
    totals: {
      playTimeTicks: 0,
      deaths: 0,
      mobKills: 0,
      distanceCm: 0,
      blocksMined: 0,
    },
    deltas: {
      playTimeTicks: args.playtime ?? 0,
      deaths: args.deaths ?? 0,
      mobKills: 0,
      distanceCm: args.distance ?? 0,
      blocksMined: args.blocks ?? 0,
    },
    events: {
      sessionsCount: args.sessions ?? 1,
      deathsCount: args.deaths ?? 0,
      advancementsEarned: (args.advancements ?? []).map((key, index) => ({
        key,
        ts: `${date}T1${index}:00:00.000Z`,
      })),
      notableEvents: [],
    },
  };
}

function day(date: string, players: PlayerSummary[]): DailySummaryBundle {
  const totalDeaths = players.reduce((sum, p) => sum + p.events.deathsCount, 0);
  const totalAdvancements = players.reduce(
    (sum, p) => sum + p.events.advancementsEarned.length,
    0,
  );
  return {
    date,
    players,
    world: {
      date,
      scope: "world",
      activePlayerCount: players.length,
      totalSessions: players.reduce((sum, p) => sum + p.events.sessionsCount, 0),
      totalDeaths,
      totalAdvancements,
      totalBroadcasts: 0,
      topPlaytime: [],
      topAdvancements: [],
      notableEvents: [],
    },
  };
}

test("weekly Chronicle combines daily activity and ranks players by playtime", () => {
  const chronicle = aggregateWeeklyChronicle(
    [
      day("2026-07-06", [
        player("2026-07-06", "Alex", { playtime: 72_000, sessions: 2 }),
        player("2026-07-06", "Steve", { playtime: 36_000 }),
      ]),
      day("2026-07-07", [
        player("2026-07-07", "Steve", {
          playtime: 108_000,
          deaths: 2,
          blocks: 500,
          advancements: ["minecraft:story/mine_diamond"],
        }),
      ]),
    ],
    "2026-07-06",
  );

  assert.equal(chronicle.daysRecorded, 2);
  assert.equal(chronicle.activePlayerCount, 2);
  assert.equal(chronicle.totalSessions, 4);
  assert.equal(chronicle.totalDeaths, 2);
  assert.equal(chronicle.players[0]?.mcUsername, "Steve");
  assert.equal(chronicle.players[0]?.activeDays, 2);
  assert.equal(chronicle.players[0]?.deltas.playTimeTicks, 144_000);
  assert.equal(chronicle.players[0]?.deltas.blocksMined, 500);
});

test("weekly Chronicle excludes dates outside the requested week and recipe noise", () => {
  const chronicle = aggregateWeeklyChronicle(
    [
      day("2026-07-05", [player("2026-07-05", "Alex", { playtime: 99 })]),
      day("2026-07-06", [
        player("2026-07-06", "Alex", {
          advancements: [
            "minecraft:recipes/tools/diamond_pickaxe",
            "minecraft:adventure/adventuring_time",
          ],
        }),
      ]),
      day("2026-07-13", [player("2026-07-13", "Alex", { playtime: 99 })]),
    ],
    "2026-07-06",
  );

  assert.equal(chronicle.daysRecorded, 1);
  assert.equal(chronicle.players[0]?.advancements.length, 1);
  assert.equal(
    chronicle.players[0]?.advancements[0]?.key,
    "minecraft:adventure/adventuring_time",
  );
});

test("startOfUtcWeek returns the Monday key across week boundaries", () => {
  assert.equal(startOfUtcWeek("2026-07-06"), "2026-07-06");
  assert.equal(startOfUtcWeek("2026-07-12"), "2026-07-06");
  assert.equal(startOfUtcWeek("2026-07-13"), "2026-07-13");
});
