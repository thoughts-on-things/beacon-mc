import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyReply,
  createVanillaControl,
  isUnknownCommandReply,
  parseAllowlist,
  parsePlayerList,
} from "./vanilla-control.js";

function recording(reply: string | ((command: string) => string)) {
  const sent: string[] = [];
  const control = createVanillaControl({
    run: async (command) => {
      sent.push(command);
      return typeof reply === "string" ? reply : reply(command);
    },
  });
  return { control, sent };
}

// ---- replies ---------------------------------------------------------------

test("parsePlayerList reads counts, names and UUIDs", () => {
  assert.deepEqual(
    parsePlayerList(
      "There are 2 of a max of 20 players online: Steve (8667ba71-b85a-4004-af54-457a9734eed7), Alex (069a79f444e94726a5befca90e38aaf5)",
    ),
    {
      online: 2,
      max: 20,
      players: [
        { name: "Steve", uuid: "8667ba71-b85a-4004-af54-457a9734eed7" },
        { name: "Alex", uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5" },
      ],
    },
  );
});

test("parsePlayerList handles plain `list`, empty rosters and odd suffixes", () => {
  assert.deepEqual(parsePlayerList("There are 1 of a max of 20 players online: Steve"), {
    online: 1,
    max: 20,
    players: [{ name: "Steve", uuid: null }],
  });
  assert.deepEqual(parsePlayerList("There are 0 of a max of 20 players online:"), {
    online: 0,
    max: 20,
    players: [],
  });
  // A suffix that isn't a UUID keeps the name and drops the suffix.
  assert.deepEqual(
    parsePlayerList("There are 1 of a max of 20 players online: Steve (uuid-1234)").players,
    [{ name: "Steve", uuid: null }],
  );
});

test("parsePlayerList keeps Floodgate players and drops unsafe names", () => {
  assert.deepEqual(
    parsePlayerList(
      "There are 3 of a max of 20 players online: .BedrockAlex (00000000-0000-0000-0009-01f64f65c7c3), bad;name, Steve",
    ).players,
    [
      { name: ".BedrockAlex", uuid: "00000000-0000-0000-0009-01f64f65c7c3" },
      { name: "Steve", uuid: null },
    ],
  );
});

test("parsePlayerList degrades to nulls on a reply it can't read", () => {
  assert.deepEqual(parsePlayerList("Unexpected reply"), { online: null, max: null, players: [] });
});

test("parseAllowlist handles both reply shapes", () => {
  assert.deepEqual(parseAllowlist("There are 2 whitelisted player(s): a, b"), ["a", "b"]);
  assert.deepEqual(parseAllowlist("There are no whitelisted players"), []);
});

test("classifyReply reads a no-op before a change", () => {
  const ban = { unchanged: /nothing changed|already banned/i, changed: /banned/i };
  assert.equal(classifyReply("Banned Griefer: spam", ban).status, "changed");
  assert.equal(
    classifyReply("Nothing changed. The player is already banned", ban).status,
    "unchanged",
  );
  assert.deepEqual(classifyReply(" That player does not exist \n", ban), {
    status: "rejected",
    message: "That player does not exist",
  });
});

test("isUnknownCommandReply spots a missing command", () => {
  assert.equal(isUnknownCommandReply("Unknown or incomplete command, see below for error"), true);
  assert.equal(isUnknownCommandReply("Added Steve to the whitelist"), false);
});

// ---- control ---------------------------------------------------------------

test("allowlist and operator mutations classify the server's replies", async () => {
  const replies: Record<string, string> = {
    "whitelist add alice": "Added alice to the whitelist",
    "whitelist add bob": "Player is already whitelisted",
    "whitelist add nope": "That player does not exist",
    "whitelist add AlreadySteve": "Added AlreadySteve to the whitelist",
    "whitelist remove alice": "Removed alice from the whitelist",
    "whitelist remove carol": "Player is not whitelisted",
    "op alice": "Made alice a server operator",
    "op bob": "Nothing changed. The player already is an operator",
    "deop alice": "Made alice no longer a server operator",
    "deop carol": "Nothing changed. The player is not an operator",
  };
  const { control } = recording((command) => replies[command] ?? "?");
  assert.equal((await control.allowlist.add("alice")).status, "changed");
  assert.equal((await control.allowlist.add("bob")).status, "unchanged");
  assert.equal((await control.allowlist.add("nope")).status, "rejected");
  // A name containing a reply keyword must not read as that reply.
  assert.equal((await control.allowlist.add("AlreadySteve")).status, "changed");
  assert.equal((await control.allowlist.remove("alice")).status, "changed");
  assert.equal((await control.allowlist.remove("carol")).status, "unchanged");
  assert.equal((await control.operators.add("alice")).status, "changed");
  assert.equal((await control.operators.add("bob")).status, "unchanged");
  assert.equal((await control.operators.remove("alice")).status, "changed");
  assert.equal((await control.operators.remove("carol")).status, "unchanged");
});

test("bans carry a one-line reason and pardons read the no-op", async () => {
  const { control, sent } = recording((command) =>
    command.startsWith("pardon") ? "Nothing changed. The player isn't banned" : "Banned",
  );
  await control.bans.ban("Griefer", "spam\n\tstop");
  await control.bans.banIp("203.0.113.5");
  assert.equal((await control.bans.pardon("Griefer")).status, "unchanged");
  await control.bans.pardonIp("2001:db8::1");
  assert.deepEqual(sent, [
    "ban Griefer spam stop",
    "ban-ip 203.0.113.5",
    "pardon Griefer",
    "pardon-ip 2001:db8::1",
  ]);
});

test("nothing unsafe reaches the console", async () => {
  const { control, sent } = recording("ok");
  await assert.rejects(control.allowlist.add("alice; stop"), /invalid minecraft username/);
  await assert.rejects(control.operators.remove("a b"), /invalid minecraft username/);
  await assert.rejects(control.tell("@a", "hi"), /invalid minecraft username/);
  await assert.rejects(control.bans.banIp("1.2.3.4; stop"), /invalid IP address/);
  await assert.rejects(control.bans.banIp("999.999.0.1"), /invalid IP address/);
  assert.deepEqual(sent, []);
});

test("messages go out as tellraw JSON, saves and autosave as vanilla commands", async () => {
  const { control, sent } = recording("");
  await control.broadcast({ text: 'say "hi"', color: "aqua" });
  await control.tell("Steve", ["a", { text: "b" }]);
  await control.save();
  await control.save({ flush: true });
  await control.setAutosave(false);
  await control.setAutosave(true);
  assert.deepEqual(sent, [
    'tellraw @a {"text":"say \\"hi\\"","color":"aqua"}',
    'tellraw Steve ["a",{"text":"b"}]',
    "save-all",
    "save-all flush",
    "save-off",
    "save-on",
  ]);
});

test("players asks for UUIDs only when the caller does", async () => {
  const { control, sent } = recording("There are 0 of a max of 20 players online:");
  await control.players();
  await control.players({ uuids: true });
  await control.ping();
  assert.deepEqual(sent, ["list", "list uuids", "list"]);
});
