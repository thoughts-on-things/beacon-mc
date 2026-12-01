import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commandUsage,
  customCommandSchema,
  extractPlaceholders,
  gameCommandConfigSchema,
} from "./game-command-service.js";

test("config: prefix must be punctuation", () => {
  assert.equal(gameCommandConfigSchema.safeParse({ enabled: true, prefix: "!" }).success, true);
  assert.equal(gameCommandConfigSchema.safeParse({ enabled: true, prefix: "?" }).success, true);
  assert.equal(gameCommandConfigSchema.safeParse({ enabled: true, prefix: "wp" }).success, false);
  assert.equal(gameCommandConfigSchema.safeParse({ enabled: true, prefix: "" }).success, false);
  assert.equal(gameCommandConfigSchema.safeParse({ enabled: true, prefix: "!!!!" }).success, false);
});

function base(overrides: Record<string, unknown> = {}) {
  return {
    name: "spawn",
    summary: "Teleport home",
    minRole: "player",
    template: "tp {player} 0 100 0",
    ...overrides,
  };
}

test("custom command: minimal definition parses with defaults", () => {
  const parsed = customCommandSchema.safeParse(base());
  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.deepEqual(parsed.data.aliases, []);
    assert.deepEqual(parsed.data.params, []);
    assert.equal(parsed.data.response, null);
    assert.equal(parsed.data.enabled, true);
  }
});

test("custom command: {player} is allowed without being declared", () => {
  assert.equal(customCommandSchema.safeParse(base({ template: "kill {player}" })).success, true);
});

test("custom command: an undeclared placeholder is rejected", () => {
  assert.equal(
    customCommandSchema.safeParse(base({ template: "tp {player} {dest}" })).success,
    false,
  );
});

test("custom command: a declared placeholder resolves", () => {
  const parsed = customCommandSchema.safeParse(
    base({
      params: [{ name: "dest", type: "enum", options: ["hub", "market"] }],
      template: "tp {player} {dest}",
    }),
  );
  assert.equal(parsed.success, true);
});

test("custom command: cannot shadow a built-in name or alias", () => {
  assert.equal(customCommandSchema.safeParse(base({ name: "help" })).success, false);
  assert.equal(customCommandSchema.safeParse(base({ aliases: ["wp"] })).success, false);
});

test("custom command: duplicate param names rejected", () => {
  assert.equal(
    customCommandSchema.safeParse(
      base({
        params: [
          { name: "x", type: "word" },
          { name: "x", type: "word" },
        ],
        template: "say {x}",
      }),
    ).success,
    false,
  );
});

test("custom command: a param may not be named the reserved 'player'", () => {
  assert.equal(
    customCommandSchema.safeParse(base({ params: [{ name: "player", type: "word" }] })).success,
    false,
  );
});

test("custom command: int bounds must be ordered", () => {
  assert.equal(
    customCommandSchema.safeParse(
      base({ params: [{ name: "n", type: "int", min: 10, max: 1 }], template: "say {n}" }),
    ).success,
    false,
  );
});

test("custom command: enum options must be safe words", () => {
  assert.equal(
    customCommandSchema.safeParse(
      base({ params: [{ name: "d", type: "enum", options: ["a b"] }], template: "say {d}" }),
    ).success,
    false,
  );
});

test("extractPlaceholders pulls every hole", () => {
  assert.deepEqual(extractPlaceholders("tp {player} {dest}"), ["player", "dest"]);
  assert.deepEqual(extractPlaceholders("no holes"), []);
});

test("commandUsage renders required and optional params", () => {
  assert.equal(
    commandUsage("!", "give", [
      { name: "item", type: "word", required: true },
      { name: "count", type: "int", required: false },
    ]),
    "!give <item> [count]",
  );
});
