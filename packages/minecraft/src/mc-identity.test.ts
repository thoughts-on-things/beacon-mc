import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MC_PLAYER_NAME_RE,
  MC_USERNAME_RE,
  COMMAND_SAFE_PLAYER_NAME_RE,
} from "./mc-identity.js";

test("MC_USERNAME_RE stays Java-only", () => {
  assert.equal(MC_USERNAME_RE.test("Steve"), true);
  assert.equal(MC_USERNAME_RE.test(".Steve"), false);
});

test("MC_PLAYER_NAME_RE accepts Java names and Floodgate Bedrock names", () => {
  for (const ok of ["Steve", "a_b", "Sixteen_Chars_16", ".S", ".Pocket_Steve", ".Fifteen_Chars15"]) {
    assert.equal(MC_PLAYER_NAME_RE.test(ok), true, ok);
  }
  for (const bad of [
    "ab", // Java names are 3+
    "Seventeen_Chars17", // 17 > 16
    ".Sixteen_Chars_16", // prefix counts toward 16
    ".",
    "..Steve",
    "St.eve",
    "Steve Alex",
    ".Steve;stop",
  ]) {
    assert.equal(MC_PLAYER_NAME_RE.test(bad), false, bad);
  }
});

test("COMMAND_SAFE_PLAYER_NAME_RE admits only one safe token", () => {
  assert.equal(COMMAND_SAFE_PLAYER_NAME_RE.test("ab"), true);
  assert.equal(COMMAND_SAFE_PLAYER_NAME_RE.test(".Steve"), true);
  for (const bad of ["", "Steve stop", "a;stop", "a\nstop", "..a", "a."]) {
    assert.equal(COMMAND_SAFE_PLAYER_NAME_RE.test(bad), false, JSON.stringify(bad));
  }
});
