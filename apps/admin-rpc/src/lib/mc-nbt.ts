// Minimal binary NBT (Named Binary Tag) reader + writer.
//
// Why hand-rolled: admin-rpc deliberately keeps a tight dependency surface
// (it owns the Docker socket and RCON write), and the biome overlay only
// needs to *read* a few tags out of Minecraft's region files. NBT is a small
// big-endian format, so a focused reader beats pulling a parser into the
// privileged service. The repo's existing "NBT" code (player-vitals.ts) only
// parses SNBT *text* from RCON replies — there is no binary reader to reuse.
//
// Scope: every standard tag id (1..12). Strings decode as UTF-8 — Minecraft
// technically uses Modified UTF-8, but the only strings we read are resource
// ids ("minecraft:plains"), which are ASCII, so the distinction never bites.
// Longs surface as `bigint`: the paletted-storage and heightmap arrays are
// unpacked with 64-bit math.
//
// The writer is the reader's inverse, used by tests to synthesise chunk
// fixtures (see mc-nbt.test.ts). It maps JS types to tags by convention
// (number→Int/Double, bigint→Long, bigint[]→LongArray, string[]→List<String>,
// object[]→List<Compound>), which round-trips losslessly even though it can't
// reproduce every tag id a real file might carry. Reading is the load-bearing
// half and handles all tag ids regardless of how they were written.

export type NbtValue =
  | number
  | bigint
  | string
  | number[]
  | bigint[]
  | NbtValue[]
  | NbtCompound;

export interface NbtCompound {
  [key: string]: NbtValue;
}

const TAG_END = 0;
const TAG_BYTE = 1;
const TAG_SHORT = 2;
const TAG_INT = 3;
const TAG_LONG = 4;
const TAG_FLOAT = 5;
const TAG_DOUBLE = 6;
const TAG_BYTE_ARRAY = 7;
const TAG_STRING = 8;
const TAG_LIST = 9;
const TAG_COMPOUND = 10;
const TAG_INT_ARRAY = 11;
const TAG_LONG_ARRAY = 12;

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

class Cursor {
  offset = 0;
  constructor(readonly buf: Buffer) {}

  u8(): number {
    const v = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }
  i8(): number {
    const v = this.buf.readInt8(this.offset);
    this.offset += 1;
    return v;
  }
  i16(): number {
    const v = this.buf.readInt16BE(this.offset);
    this.offset += 2;
    return v;
  }
  u16(): number {
    const v = this.buf.readUInt16BE(this.offset);
    this.offset += 2;
    return v;
  }
  i32(): number {
    const v = this.buf.readInt32BE(this.offset);
    this.offset += 4;
    return v;
  }
  i64(): bigint {
    const v = this.buf.readBigInt64BE(this.offset);
    this.offset += 8;
    return v;
  }
  f32(): number {
    const v = this.buf.readFloatBE(this.offset);
    this.offset += 4;
    return v;
  }
  f64(): number {
    const v = this.buf.readDoubleBE(this.offset);
    this.offset += 8;
    return v;
  }
  str(): string {
    const len = this.u16();
    const s = this.buf.toString("utf8", this.offset, this.offset + len);
    this.offset += len;
    return s;
  }
}

function readPayload(c: Cursor, tag: number): NbtValue {
  switch (tag) {
    case TAG_BYTE:
      return c.i8();
    case TAG_SHORT:
      return c.i16();
    case TAG_INT:
      return c.i32();
    case TAG_LONG:
      return c.i64();
    case TAG_FLOAT:
      return c.f32();
    case TAG_DOUBLE:
      return c.f64();
    case TAG_BYTE_ARRAY: {
      const len = c.i32();
      const out = new Array<number>(Math.max(0, len));
      for (let i = 0; i < len; i++) out[i] = c.i8();
      return out;
    }
    case TAG_STRING:
      return c.str();
    case TAG_LIST: {
      const elemType = c.u8();
      const len = c.i32();
      const out: NbtValue[] = [];
      for (let i = 0; i < len; i++) out.push(readPayload(c, elemType));
      return out;
    }
    case TAG_COMPOUND:
      return readCompound(c);
    case TAG_INT_ARRAY: {
      const len = c.i32();
      const out = new Array<number>(Math.max(0, len));
      for (let i = 0; i < len; i++) out[i] = c.i32();
      return out;
    }
    case TAG_LONG_ARRAY: {
      const len = c.i32();
      const out = new Array<bigint>(Math.max(0, len));
      for (let i = 0; i < len; i++) out[i] = c.i64();
      return out;
    }
    default:
      throw new Error(`nbt: unknown tag id ${tag} at offset ${c.offset}`);
  }
}

function readCompound(c: Cursor): NbtCompound {
  const obj: NbtCompound = {};
  for (;;) {
    const tag = c.u8();
    if (tag === TAG_END) break;
    const name = c.str();
    obj[name] = readPayload(c, tag);
  }
  return obj;
}

// Reads a single root NBT compound, returning its body (the root tag's name
// — empty for chunk/region payloads — is discarded). Throws on a non-compound
// root or a truncated/garbled buffer; callers parsing untrusted region files
// should wrap this in try/catch so one bad chunk never fails a whole pass.
export function readNbt(buf: Buffer): NbtCompound {
  const c = new Cursor(buf);
  const tag = c.u8();
  if (tag !== TAG_COMPOUND) {
    throw new Error(`nbt: expected root compound, got tag id ${tag}`);
  }
  c.str(); // root name (unused)
  return readCompound(c);
}

// ---------------------------------------------------------------------------
// Writer (test fixtures + symmetry; reading is the production path)
// ---------------------------------------------------------------------------

function u16(n: number): Buffer {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16BE(n & 0xffff, 0);
  return b;
}
function i32(n: number): Buffer {
  const b = Buffer.allocUnsafe(4);
  b.writeInt32BE(n | 0, 0);
  return b;
}
function i64(v: bigint): Buffer {
  const b = Buffer.allocUnsafe(8);
  b.writeBigInt64BE(BigInt.asIntN(64, v), 0);
  return b;
}
function f64(n: number): Buffer {
  const b = Buffer.allocUnsafe(8);
  b.writeDoubleBE(n, 0);
  return b;
}
function nbtString(s: string): Buffer {
  const body = Buffer.from(s, "utf8");
  return Buffer.concat([u16(body.length), body]);
}

// Determines the tag id a JS value serialises to under the writer's
// conventions, recursing into arrays/compounds.
function inferTag(value: NbtValue): number {
  if (typeof value === "bigint") return TAG_LONG;
  if (typeof value === "number") {
    return Number.isInteger(value) ? TAG_INT : TAG_DOUBLE;
  }
  if (typeof value === "string") return TAG_STRING;
  if (Array.isArray(value)) {
    if (value.length === 0) return TAG_LIST;
    if (value.every((v) => typeof v === "bigint")) return TAG_LONG_ARRAY;
    if (value.every((v) => typeof v === "number" && Number.isInteger(v))) {
      return TAG_INT_ARRAY;
    }
    return TAG_LIST;
  }
  return TAG_COMPOUND;
}

function writePayload(value: NbtValue): Buffer {
  const tag = inferTag(value);
  switch (tag) {
    case TAG_LONG:
      return i64(value as bigint);
    case TAG_INT:
      return i32(value as number);
    case TAG_DOUBLE:
      return f64(value as number);
    case TAG_STRING:
      return nbtString(value as string);
    case TAG_LONG_ARRAY: {
      const arr = value as bigint[];
      return Buffer.concat([i32(arr.length), ...arr.map(i64)]);
    }
    case TAG_INT_ARRAY: {
      const arr = value as number[];
      return Buffer.concat([i32(arr.length), ...arr.map(i32)]);
    }
    case TAG_LIST: {
      const arr = value as NbtValue[];
      const elemType = arr.length === 0 ? TAG_END : inferTag(arr[0]!);
      return Buffer.concat([
        Buffer.from([elemType]),
        i32(arr.length),
        ...arr.map(writePayload),
      ]);
    }
    case TAG_COMPOUND:
      return writeCompoundBody(value as NbtCompound);
    default:
      throw new Error(`nbt: cannot encode tag ${tag}`);
  }
}

function writeCompoundBody(obj: NbtCompound): Buffer {
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(obj)) {
    parts.push(Buffer.from([inferTag(value)]), nbtString(name), writePayload(value));
  }
  parts.push(Buffer.from([TAG_END]));
  return Buffer.concat(parts);
}

export function writeNbt(root: NbtCompound, name = ""): Buffer {
  return Buffer.concat([
    Buffer.from([TAG_COMPOUND]),
    nbtString(name),
    writeCompoundBody(root),
  ]);
}
