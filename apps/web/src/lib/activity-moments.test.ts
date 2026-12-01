import assert from "node:assert/strict";
import { test } from "node:test";

import type { ActivityEvent } from "@beacon/shared/activity-service";
import { buildMoments } from "./activity-moments";

let seq = 0;
function ev(partial: Partial<ActivityEvent> & { kind: ActivityEvent["kind"] }): ActivityEvent {
  seq += 1;
  return {
    id: partial.id ?? `e${seq}`,
    ts: partial.ts ?? new Date(Date.now() - seq * 1000).toISOString(),
    kind: partial.kind,
    mcUsername: partial.mcUsername ?? null,
    mcUuid: partial.mcUuid ?? null,
    position: partial.position ?? null,
    payload: partial.payload ?? null,
    actorLink: partial.actorLink ?? null,
  };
}

test("a milestone advancement becomes a milestone moment", () => {
  const moments = buildMoments([
    ev({ kind: "advancement", mcUsername: "Alex", payload: { key: "minecraft:end/kill_dragon" } }),
  ]);
  assert.equal(moments.length, 1);
  assert.equal(moments[0]!.kind, "milestone");
  if (moments[0]!.kind === "milestone") {
    assert.equal(moments[0]!.headline.label, "Free the End");
  }
});

test("consecutive routine advancements by one player collapse into one burst", () => {
  const moments = buildMoments([
    ev({ kind: "advancement", mcUsername: "Alex", payload: { key: "minecraft:husbandry/breed_an_animal" } }),
    ev({ kind: "advancement", mcUsername: "Alex", payload: { key: "minecraft:husbandry/tactical_fishing" } }),
    ev({ kind: "advancement", mcUsername: "Alex", payload: { key: "minecraft:adventure/kill_a_mob" } }),
  ]);
  assert.equal(moments.length, 1);
  assert.equal(moments[0]!.kind, "advancements");
  if (moments[0]!.kind === "advancements") assert.equal(moments[0]!.items.length, 3);
});

test("an unattributed advancement still produces a moment (not dropped)", () => {
  const moments = buildMoments([
    ev({ kind: "advancement", mcUsername: null, mcUuid: "uuid-1", payload: { key: "minecraft:story/mine_diamond" } }),
  ]);
  assert.equal(moments.length, 1, "the achievement is still surfaced");
  assert.equal(moments[0]!.kind, "milestone");
  if (moments[0]!.kind === "milestone") {
    assert.equal(moments[0]!.actor.mcUsername, "A player");
    assert.equal(moments[0]!.actor.mcUsernameLower, "", "no profile link for unattributed actors");
  }
});

test("distinct unattributed advancements do not merge into one burst", () => {
  const moments = buildMoments([
    ev({ kind: "advancement", mcUsername: null, mcUuid: "uuid-a", payload: { key: "minecraft:husbandry/tame_an_animal" } }),
    ev({ kind: "advancement", mcUsername: null, mcUuid: "uuid-b", payload: { key: "minecraft:husbandry/tame_an_animal" } }),
  ]);
  assert.equal(moments.length, 2, "different UUIDs stay separate");
});

test("a run of joins past the cap flushes the full group instead of dropping it", () => {
  const events = Array.from({ length: 9 }, (_, i) =>
    ev({ kind: "join", mcUsername: `Player${i}` }),
  );
  const moments = buildMoments(events);
  const arrivals = moments.filter((m) => m.kind === "arrival");
  // 8 merge into the first arrival; the 9th opens a fresh one — none are lost.
  assert.equal(arrivals.length, 2);
  const total = arrivals.reduce(
    (n, m) => n + (m.kind === "arrival" ? m.actors.length : 0),
    0,
  );
  assert.equal(total, 9, "every join is represented");
});

test("deaths and broadcasts are their own moments and break runs", () => {
  const moments = buildMoments([
    ev({ kind: "join", mcUsername: "Alex" }),
    ev({ kind: "death", mcUsername: "Alex", payload: { text: "Alex was slain by a Warden" } }),
    ev({ kind: "broadcast", payload: { text: "Server restarting" } }),
  ]);
  assert.deepEqual(
    moments.map((m) => m.kind),
    ["arrival", "death", "broadcast"],
  );
});
