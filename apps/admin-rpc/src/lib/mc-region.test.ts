import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";

import { readRegion } from "./mc-region.js";
import { writeNbt, type NbtCompound } from "./mc-nbt.js";

const SECTOR = 4096;

// Lays out a one-region buffer with chunks at given slot indices, each as a
// single zlib-compressed (type 2) sector. Mirrors the Anvil header format.
function buildRegion(chunks: Array<{ slot: number; root: NbtCompound }>): Buffer {
  const buf = Buffer.alloc(SECTOR * (2 + chunks.length));
  chunks.forEach(({ slot, root }, i) => {
    const sectorOffset = 2 + i;
    buf.writeUInt32BE((sectorOffset << 8) | 1, slot * 4); // location entry
    const payload = deflateSync(writeNbt(root));
    const start = sectorOffset * SECTOR;
    buf.writeUInt32BE(payload.length + 1, start); // length includes comp byte
    buf.writeUInt8(2, start + 4); // compression: zlib
    payload.copy(buf, start + 5);
  });
  return buf;
}

test("reads chunks and maps slot index to local x/z", () => {
  const buf = buildRegion([
    { slot: 0, root: { hello: "world", n: 42 } }, // (0,0)
    { slot: 32, root: { hello: "south" } }, // (0,1): z advances every 32 slots
    { slot: 1, root: { hello: "east" } }, // (1,0)
  ]);

  const chunks = readRegion(buf);
  assert.equal(chunks.length, 3);

  const at = (x: number, z: number) =>
    chunks.find((c) => c.localX === x && c.localZ === z)?.root;
  assert.deepStrictEqual(at(0, 0), { hello: "world", n: 42 });
  assert.deepStrictEqual(at(0, 1), { hello: "south" });
  assert.deepStrictEqual(at(1, 0), { hello: "east" });
});

test("skips empty location entries and a too-short buffer", () => {
  assert.deepEqual(readRegion(Buffer.alloc(10)), []);
  assert.deepEqual(readRegion(Buffer.alloc(SECTOR * 2)), []); // header only
});

test("skips a chunk whose payload is corrupt rather than throwing", () => {
  const buf = Buffer.alloc(SECTOR * 3);
  buf.writeUInt32BE((2 << 8) | 1, 0);
  buf.writeUInt32BE(20, 2 * SECTOR); // claims 19 bytes of payload
  buf.writeUInt8(2, 2 * SECTOR + 4); // zlib, but the bytes are zeroes
  assert.deepEqual(readRegion(buf), []);
});
