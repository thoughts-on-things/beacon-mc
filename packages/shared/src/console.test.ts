import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyConsoleCommand, consoleCommandVerb } from "./console.js";

test("consoleCommandVerb strips a leading slash and the arguments", () => {
  assert.equal(consoleCommandVerb("/say hi there"), "say");
  assert.equal(consoleCommandVerb("LIST"), "list");
});

test("consoleCommandVerb strips a namespace prefix", () => {
  assert.equal(consoleCommandVerb("minecraft:stop"), "stop");
  assert.equal(consoleCommandVerb("/bukkit:op Steve"), "op");
});

test("namespaced dangerous/managed commands still classify by their bare verb", () => {
  assert.equal(classifyConsoleCommand("minecraft:stop").dangerous, true);
  const op = classifyConsoleCommand("bukkit:op Alice");
  assert.equal(op.dangerous, true);
  assert.notEqual(op.managedNote, null);
});

test("a plain command is unaffected by namespace stripping", () => {
  assert.equal(classifyConsoleCommand("say hello").dangerous, false);
  assert.equal(consoleCommandVerb("time set day"), "time");
});
