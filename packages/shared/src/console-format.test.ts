import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hasFormatting,
  parseMinecraftFormatting,
  stripMinecraftFormatting,
} from "./console-format.js";

test("plain text is a single inherit segment", () => {
  const segs = parseMinecraftFormatting("Done (5.1s)!");
  assert.equal(segs.length, 1);
  assert.equal(segs[0]!.text, "Done (5.1s)!");
  assert.equal(segs[0]!.color, null);
});

test("hasFormatting only trips on the section sign", () => {
  assert.equal(hasFormatting("hello"), false);
  assert.equal(hasFormatting("§ahello"), true);
});

test("applies a colour code to the following text", () => {
  const segs = parseMinecraftFormatting("§aSteve joined");
  assert.equal(segs.length, 1);
  assert.equal(segs[0]!.color, "green");
  assert.equal(segs[0]!.text, "Steve joined");
});

test("splits on a colour change", () => {
  const segs = parseMinecraftFormatting("§cred§rplain");
  assert.deepEqual(
    segs.map((s) => [s.text, s.color]),
    [
      ["red", "red"],
      ["plain", null],
    ],
  );
});

test("a colour code resets prior formatting", () => {
  const segs = parseMinecraftFormatting("§l§abold-green");
  // bold then green: green code clears bold per vanilla semantics.
  assert.equal(segs.at(-1)!.bold, false);
  assert.equal(segs.at(-1)!.color, "green");
});

test("formatting codes stack until reset", () => {
  const segs = parseMinecraftFormatting("§l§nBoth");
  assert.equal(segs[0]!.bold, true);
  assert.equal(segs[0]!.underline, true);
});

test("parses the modern §x hex colour form", () => {
  const segs = parseMinecraftFormatting("§x§f§f§0§0§0§0Red");
  assert.equal(segs[0]!.color, "#ff0000");
  assert.equal(segs[0]!.text, "Red");
});

test("drops unknown codes like the vanilla client", () => {
  const segs = parseMinecraftFormatting("a§zb");
  assert.equal(segs.map((s) => s.text).join(""), "ab");
});

test("strips formatting back to plain text", () => {
  assert.equal(stripMinecraftFormatting("§aSteve §rleft"), "Steve left");
  assert.equal(stripMinecraftFormatting("no codes"), "no codes");
});
