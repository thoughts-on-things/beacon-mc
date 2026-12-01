import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenizeCommand, completionTarget } from "./console-tokens.js";

test("tokenizes a simple command and tags the verb", () => {
  const toks = tokenizeCommand("gamemode creative Steve");
  assert.deepEqual(
    toks.map((t) => [t.text, t.kind]),
    [
      ["gamemode", "command"],
      ["creative", "word"],
      ["Steve", "word"],
    ],
  );
});

test("classifies selectors, coords, numbers, ids, and json", () => {
  const toks = tokenizeCommand("tp @a ~ ~10 -5 minecraft:stone 3");
  assert.deepEqual(
    toks.map((t) => t.kind),
    ["command", "selector", "coord", "coord", "number", "id", "number"],
  );
});

test("keeps a bracketed selector predicate as one token", () => {
  const toks = tokenizeCommand("kill @e[type=zombie,distance=..10]");
  assert.equal(toks.length, 2);
  assert.equal(toks[1]!.text, "@e[type=zombie,distance=..10]");
  assert.equal(toks[1]!.kind, "selector");
});

test("keeps NBT and quoted strings with spaces intact", () => {
  const toks = tokenizeCommand('give @p stick{display:{Name:"a b c"}}');
  assert.equal(toks.length, 3);
  assert.equal(toks[2]!.text, 'stick{display:{Name:"a b c"}}');
});

test("a quoted span with spaces is a single string token", () => {
  const toks = tokenizeCommand('say "hello there world"');
  assert.equal(toks.length, 2);
  assert.equal(toks[1]!.kind, "string");
  assert.equal(toks[1]!.text, '"hello there world"');
});

test("folds a leading slash into the command token", () => {
  const toks = tokenizeCommand("/list");
  assert.equal(toks.length, 1);
  assert.equal(toks[0]!.text, "/list");
  assert.equal(toks[0]!.kind, "command");
});

test("completionTarget reports the verb slot at index 0", () => {
  const t = completionTarget("game", 4);
  assert.equal(t.activeIndex, 0);
  assert.equal(t.partial, "game");
  assert.equal(t.replaceStart, 0);
  assert.equal(t.replaceEnd, 4);
});

test("completionTarget reports a fresh trailing token", () => {
  const t = completionTarget("gamemode ", 9);
  assert.equal(t.activeIndex, 1);
  assert.equal(t.partial, "");
  assert.equal(t.replaceStart, 9);
  assert.equal(t.replaceEnd, 9);
});

test("completionTarget gives the partial left of the caret mid-token", () => {
  const t = completionTarget("gamemode cre", 12);
  assert.equal(t.activeIndex, 1);
  assert.equal(t.partial, "cre");
  assert.equal(t.replaceStart, 9);
  assert.equal(t.replaceEnd, 12);
});

test("completionTarget handles a caret in the middle of a token", () => {
  // caret after "creat" in "creative"
  const t = completionTarget("gamemode creative", 14);
  assert.equal(t.activeIndex, 1);
  assert.equal(t.partial, "creat");
  assert.equal(t.replaceEnd, 17);
});
