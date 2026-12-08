import assert from "node:assert/strict";
import { test } from "node:test";
import { createSerialLock } from "./serial-lock.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("serializes critical sections in call order", async () => {
  const withLock = createSerialLock();
  const events: string[] = [];

  const a = withLock(async () => {
    events.push("a:start");
    await tick();
    await tick();
    events.push("a:end");
  });
  const b = withLock(async () => {
    events.push("b:start");
    await tick();
    events.push("b:end");
  });

  await Promise.all([a, b]);
  // b must not start until a has fully finished — no interleaving.
  assert.deepEqual(events, ["a:start", "a:end", "b:start", "b:end"]);
});

test("a rejection does not wedge the next waiter", async () => {
  const withLock = createSerialLock();
  const order: string[] = [];

  const failing = withLock(async () => {
    order.push("first");
    throw new Error("boom");
  });
  await assert.rejects(failing, /boom/);

  await withLock(async () => {
    order.push("second");
  });
  assert.deepEqual(order, ["first", "second"]);
});

test("returns the wrapped function's value", async () => {
  const withLock = createSerialLock();
  const value = await withLock(async () => 42);
  assert.equal(value, 42);
});
