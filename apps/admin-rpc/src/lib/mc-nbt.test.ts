import { test } from "node:test";
import assert from "node:assert/strict";

import { readNbt, writeNbt, type NbtCompound } from "./mc-nbt.js";

test("decodes a hand-crafted compound across scalar tag ids", () => {
  // Byte/Short/Float are never emitted by the writer, so this fixed buffer
  // pins the reader against the real on-disk tag layout.
  const buf = Buffer.from([
    0x0a, 0x00, 0x00, // compound, name ""
    0x01, 0x00, 0x01, 0x62, 0x07, // byte "b" = 7
    0x02, 0x00, 0x01, 0x73, 0x01, 0x2c, // short "s" = 300
    0x05, 0x00, 0x01, 0x66, 0x3f, 0xc0, 0x00, 0x00, // float "f" = 1.5
    0x08, 0x00, 0x04, 0x6e, 0x61, 0x6d, 0x65, 0x00, 0x02, 0x68, 0x69, // string "name" = "hi"
    0x00, // end
  ]);
  assert.deepEqual(readNbt(buf), { b: 7, s: 300, f: 1.5, name: "hi" });
});

test("round-trips compounds, lists, longs and long-arrays", () => {
  const root: NbtCompound = {
    Y: 0,
    ratio: 0.25,
    big: 123456789012345n,
    palette: ["minecraft:ocean", "minecraft:plains"],
    data: [5n, -1n],
    nested: { a: 1, list: [{ x: 1 }, { x: 2 }] },
  };
  assert.deepStrictEqual(readNbt(writeNbt(root)), root);
});

test("reads an empty-named root and ignores the root name", () => {
  assert.deepStrictEqual(readNbt(writeNbt({ a: 1 }, "Level")), { a: 1 });
});

test("throws on a non-compound root", () => {
  assert.throws(() => readNbt(Buffer.from([0x03, 0x00, 0x00])));
});
