import { test } from "node:test";
import assert from "node:assert/strict";
import { filterConsole, matchesFilter, matchesQuery } from "./console-filters.js";
import type { ConsoleLine } from "./console.js";

function line(over: Partial<ConsoleLine>): ConsoleLine {
  return {
    seq: 1,
    ts: 0,
    source: "server",
    level: "info",
    actorName: null,
    message: "",
    ...over,
  };
}

test("the commands facet keeps command + reply rows", () => {
  assert.equal(matchesFilter(line({ source: "command" }), "commands"), true);
  assert.equal(matchesFilter(line({ source: "reply" }), "commands"), true);
  assert.equal(matchesFilter(line({ source: "server" }), "commands"), false);
});

test("level facets match the row level", () => {
  assert.equal(matchesFilter(line({ level: "warn" }), "warn"), true);
  assert.equal(matchesFilter(line({ level: "error" }), "error"), true);
  assert.equal(matchesFilter(line({ level: "info" }), "error"), false);
});

test("query matches message and actor, ignoring case and § codes", () => {
  assert.equal(matchesQuery(line({ message: "§aSteve joined" }), "steve"), true);
  assert.equal(matchesQuery(line({ message: "boom", actorName: "Alice" }), "ali"), true);
  assert.equal(matchesQuery(line({ message: "nope" }), "zzz"), false);
  assert.equal(matchesQuery(line({ message: "anything" }), "   "), true);
});

test("filterConsole short-circuits the no-op filter to the same array", () => {
  const log = [line({ seq: 1 }), line({ seq: 2 })];
  assert.equal(filterConsole(log, "all", ""), log);
});

test("filterConsole combines facet and query", () => {
  const log = [
    line({ seq: 1, source: "command", message: "say hi" }),
    line({ seq: 2, source: "server", message: "say hi from plugin" }),
    line({ seq: 3, source: "command", message: "list" }),
  ];
  const out = filterConsole(log, "commands", "say");
  assert.deepEqual(
    out.map((l) => l.seq),
    [1],
  );
});
