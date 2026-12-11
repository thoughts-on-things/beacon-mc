import assert from "node:assert/strict";
import { test } from "node:test";
import { createStdinConsole } from "./stdin-console.js";

test("each command is written as one line, and the reply is empty", async () => {
  const lines: string[] = [];
  const console = createStdinConsole(async (line) => {
    lines.push(line);
  });
  assert.equal(await console.run("say hi"), "");
  assert.equal(await console.run("say one\nop Mallory\r\n"), "");
  assert.equal(await console.run("say\x03bye\x04\x1b[2J\x7f"), "");
  assert.equal(await console.run("   "), "");
  assert.deepEqual(lines, ["say hi", "say one op Mallory", "say bye [2J"]);
});

test("exclusive holds the console until its work settles", async () => {
  const order: string[] = [];
  const console = createStdinConsole(async (line) => {
    order.push(line);
  });
  let release!: () => void;
  const held = console.exclusive(async (run) => {
    await run("first");
    await new Promise<void>((resolve) => (release = resolve));
    await run("second");
  });
  const other = console.run("third");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["first"]);
  release();
  await Promise.all([held, other]);
  assert.deepEqual(order, ["first", "second", "third"]);
});
