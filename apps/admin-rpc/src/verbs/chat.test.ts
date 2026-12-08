import assert from "node:assert/strict";
import { test } from "node:test";
import { _setServerForTests, ServerUnavailableError, type CommandRunner } from "../lib/server/index.js";
import { fakeServer } from "../test-support/fake-server.js";
import { bridgeSay, webChatMessage } from "./chat.js";

const replyWith = (run: CommandRunner) => _setServerForTests(fakeServer(run));

test("webChatMessage labels web origin and uses a distinct color per claim", () => {
  const claimed = webChatMessage({
    body: "hello world",
    authorDisplayName: "Luis",
    authorMcUsername: "Luis",
  });
  assert.equal(claimed[0]!.text, "[Web] ");
  assert.equal(claimed[1]!.text, "Luis");
  assert.equal(claimed[1]!.color, "green");
  assert.equal(claimed[3]!.text, "hello world");

  const unclaimed = webChatMessage({
    body: "hello",
    authorDisplayName: "anon",
    authorMcUsername: null,
  });
  // Unclaimed authors get a distinct color so in-game viewers can tell at a
  // glance whether the speaker has a verified MC identity.
  assert.equal(unclaimed[1]!.color, "aqua");
});

test("bridgeSay returns { bridged: true } and issues a tellraw on success", async () => {
  const calls: string[] = [];
  replyWith(async (cmd) => {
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
    _setServerForTests(null);
  }
});

test("bridgeSay reports unavailable when the server is down instead of throwing", async () => {
  replyWith(async () => {
    throw new ServerUnavailableError("test: server down");
  });
  try {
    const result = await bridgeSay.handler(
      { body: "hi", authorDisplayName: "Luis", authorMcUsername: null },
      {} as never,
    );
    assert.equal(result.bridged, false);
    assert.equal(result.reason, "unavailable");
  } finally {
    _setServerForTests(null);
  }
});

test("bridgeSay keeps quotes and backslashes in user input as data", async () => {
  // The real injection risk: a body containing `"` would otherwise close the
  // `tellraw` JSON early. The command must carry a valid payload with the
  // literal characters intact.
  const calls: string[] = [];
  replyWith(async (cmd) => {
    calls.push(cmd);
    return "";
  });
  try {
    await bridgeSay.handler(
      { body: 'hey "broken" \\ slash', authorDisplayName: 'Lui"s', authorMcUsername: "Luis" },
      {} as never,
    );
    const payload = calls[0]!.slice("tellraw @a ".length);
    const parsed = JSON.parse(payload) as Array<{ text: string }>;
    assert.equal(parsed[3]!.text, 'hey "broken" \\ slash');
    assert.equal(parsed[1]!.text, 'Lui"s');
  } finally {
    _setServerForTests(null);
  }
});
