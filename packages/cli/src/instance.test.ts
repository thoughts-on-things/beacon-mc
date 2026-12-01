import test from "node:test";
import assert from "node:assert/strict";
import { resolveUniqueInstanceName } from "./instance.js";

test("resolveUniqueInstanceName returns the normalized name when it is free", () => {
  assert.equal(resolveUniqueInstanceName("Survival SMP!", new Set()), "survival-smp");
});

test("resolveUniqueInstanceName suffixes when the name is already taken", () => {
  assert.equal(resolveUniqueInstanceName("beacon", new Set(["beacon"])), "beacon-2");
  assert.equal(resolveUniqueInstanceName("beacon", new Set(["beacon", "beacon-2"])), "beacon-3");
});
