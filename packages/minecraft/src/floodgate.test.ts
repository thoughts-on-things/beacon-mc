import assert from "node:assert/strict";
import { test } from "node:test";

import {
  floodgatePlayerName,
  floodgateUuidFromXuid,
  isFloodgateUuid,
  isValidXuid,
} from "./floodgate.js";
import { MC_PLAYER_NAME_RE, COMMAND_SAFE_PLAYER_NAME_RE } from "./mc-identity.js";

test("floodgateUuidFromXuid matches Floodgate's new UUID(0, xuid)", () => {
  assert.equal(
    floodgateUuidFromXuid("2535405290989773"),
    "00000000-0000-0000-0009-01f00bbb28cd",
  );
  assert.equal(
    floodgateUuidFromXuid("18446744073709551615"),
    "00000000-0000-0000-ffff-ffffffffffff",
  );
});

test("malformed XUIDs are rejected", () => {
  for (const bad of ["", "0", "-1", "12a", "18446744073709551616", " 1"]) {
    assert.equal(isValidXuid(bad), false, bad);
    assert.throws(() => floodgateUuidFromXuid(bad));
  }
});

test("isFloodgateUuid tells Bedrock UUIDs from Java ones", () => {
  assert.equal(isFloodgateUuid("00000000-0000-0000-0009-01f00bbb28cd"), true);
  assert.equal(isFloodgateUuid("00000000-0000-0000-0009-01F00BBB28CD"), true);
  assert.equal(isFloodgateUuid("069a79f4-44e9-4726-a5be-fca90e38aaf5"), false);
  assert.equal(isFloodgateUuid("00000000-0000-0000-0000-000000000000"), false);
});

test("floodgatePlayerName prefixes, truncates to 16 and replaces spaces", () => {
  assert.equal(floodgatePlayerName("Steve"), ".Steve");
  assert.equal(floodgatePlayerName("Cool Gamer 42"), ".Cool_Gamer_42");
  // 15 characters of room after the prefix.
  assert.equal(floodgatePlayerName("ABCDEFGHIJKLMNOPQR"), ".ABCDEFGHIJKLMNO");
  for (const tag of ["Steve", "Cool Gamer 42", "ABCDEFGHIJKLMNOPQR", "Ünïcode Tag"]) {
    const name = floodgatePlayerName(tag);
    assert.ok(name.length <= 16, name);
    assert.match(name, COMMAND_SAFE_PLAYER_NAME_RE);
  }
  assert.match(floodgatePlayerName("Steve"), MC_PLAYER_NAME_RE);
});
