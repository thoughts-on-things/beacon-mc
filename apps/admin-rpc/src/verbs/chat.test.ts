import assert from "node:assert/strict";
import { test } from "node:test";
import { RconUnavailableError } from "../lib/rcon.js";
import {
  _resetRconExecForTests,
  _setRconExecForTests,
  bridgeSay,
  buildTellrawJson,
} from "./chat.js";

test("buildTellrawJson labels web origin and uses a distinct color per claim", () => {
  const claimed = JSON.parse(
    buildTellrawJson({
      body: "hello world",
      authorDisplayName: "Luis",
      authorMcUsername: "Luis",
    }),
  ) as Array<{ text: string; color: string }>;
  assert.equal(claimed[0]!.text, "[Web] ");
  assert.equal(claimed[1]!.text, "Luis");
  assert.equal(claimed[1]!.color, "green");
  assert.equal(claimed[3]!.text, "hello world");

  const unclaimed = JSON.parse(
    buildTellrawJson({
      body: "hello",
      authorDisplayName: "anon",
      authorMcUsername: null,
    }),
  ) as Array<{ color: string }>;
  // Unclaimed authors get a distinct color so in-game viewers can tell at a
  // glance whether the speaker has a verified MC identity.
  assert.equal(unclaimed[1]!.color, "aqua");
});

test("bridgeSay returns { bridged: true } and issues a tellraw on success", async () => {
  const calls: string[] = [];
  _setRconExecForTests(async (cmd) => {
    calls.push(cmd);
    return "delivered";
  });
  try {
    const result = await bridgeSay.handler(
      { body: "hi", authorDisplayName: "Luis", authorMcUsername: "Luis" },
      // ctx isn't read by the handler; cast through unknown keeps the test
      // contract honest about what we're exercising.
      {} as never,
    );
    assert.equal(result.bridged, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.startsWith("tellraw @a "));
  } finally {
    _resetRconExecForTests();
  }
});

test("bridgeSay reports unavailable when RCON is down instead of throwing", async () => {
  _setRconExecForTests(async () => {
    throw new RconUnavailableError("test: rcon down");
  });
  try {
    const result = await bridgeSay.handler(
      { body: "hi", authorDisplayName: "Luis", authorMcUsername: null },
      {} as never,
    );
    assert.equal(result.bridged, false);
    assert.equal(result.reason, "unavailable");
  } finally {
    _resetRconExecForTests();
  }
});

test("buildTellrawJson neutralises quotes and backslashes in user input", () => {
  // The real injection risk: a body containing `"` would otherwise close the
  // `tellraw` JSON early. JSON.stringify must escape it so RCON sees a valid
  // payload with the literal characters intact.
  const payload = buildTellrawJson({
    body: 'hey "broken" \\ slash',
    authorDisplayName: "Lui\"s",
    authorMcUsername: "Luis",
  });
  // The serialised payload itself is valid JSON…
  const parsed = JSON.parse(payload) as Array<{ text: string }>;
  // …and the round-tripped text equals what we passed in.
  assert.equal(parsed[3]!.text, 'hey "broken" \\ slash');
  assert.equal(parsed[1]!.text, 'Lui"s');
});
