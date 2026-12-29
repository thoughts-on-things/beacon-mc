// Reads a Minecraft world's *real* version straight from its `level.dat`.
//
// This is the ground truth the server itself checks on boot: `Data.Version.Name`
// is the release string the world was last saved by (e.g. "26.2"), and
// `Data.DataVersion` is the monotonic numeric world-format id. Beacon's
// downgrade safety used to reason only about the container's `VERSION` env
// string, which can drift from the bytes on disk (an out-of-band compose `up`
// or a self-upgrade can boot a newer jar than the managed env records). When it
// drifts, a restore/recreate trusts the stale string, picks an older jar, and
// Minecraft refuses the newer world — the server crash-loops and rolls back.
// Reading the version the world actually carries closes that gap.
//
// `level.dat` is gzip-compressed NBT. We parse just enough NBT to navigate to
// the two fields we need and fully skip everything else; any malformed/oversized
// input yields `null` so a parse hiccup degrades to the legacy string-based
// guard rather than blocking a legitimate operation.

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, inflateSync } from "node:zlib";
import { serverHost } from "./server-host/index.js";
import {
  compareMinecraftReleaseVersions,
} from "@beacon/shared/minecraft-version";

export type WorldVersionInfo = {
  // `Data.DataVersion` — the monotonic world-format id (increases with every
  // release and snapshot). The most reliable ordering signal between two worlds.
  // Null if the tag was absent (very old / non-vanilla worlds).
  dataVersion: number | null;
  // `Data.Version.Name` — the human release string the world was last saved by,
  // e.g. "26.2" or a snapshot id like "24w14a". Null if absent.
  versionName: string | null;
};

// NBT tag ids (https://minecraft.wiki/w/NBT_format).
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

// A bounded NBT root: level.dat is a few KB. Cap the decompressed size so a
// crafted file can't exhaust memory, and cap recursion depth against cycles.
const MAX_NBT_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 512;

type Cursor = { buf: Buffer; off: number };

function need(c: Cursor, n: number): void {
  if (n < 0 || c.off + n > c.buf.length) throw new Error("nbt: out of bounds");
}

function readUByte(c: Cursor): number {
  need(c, 1);
  const v = c.buf.readUInt8(c.off);
  c.off += 1;
  return v;
}

function readUShort(c: Cursor): number {
  need(c, 2);
  const v = c.buf.readUInt16BE(c.off);
  c.off += 2;
  return v;
}

function readInt(c: Cursor): number {
  need(c, 4);
  const v = c.buf.readInt32BE(c.off);
  c.off += 4;
  return v;
}

function readString(c: Cursor): string {
  const len = readUShort(c);
  need(c, len);
  // Version strings are ASCII; UTF-8 decoding is identical for them. (Java's
  // "modified UTF-8" only diverges on NUL and supplementary chars, absent here.)
  const s = c.buf.toString("utf8", c.off, c.off + len);
  c.off += len;
  return s;
}

// Reads a tag payload, materializing compounds/strings/ints (the shapes we
// navigate) and skipping the rest by advancing the cursor the right width.
function readPayload(c: Cursor, type: number, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new Error("nbt: too deep");
  switch (type) {
    case TAG_BYTE: {
      need(c, 1);
      const v = c.buf.readInt8(c.off);
      c.off += 1;
      return v;
    }
    case TAG_SHORT: {
      need(c, 2);
      const v = c.buf.readInt16BE(c.off);
      c.off += 2;
      return v;
    }
    case TAG_INT:
      return readInt(c);
    case TAG_LONG: {
      need(c, 8);
      c.off += 8; // not needed; skip
      return null;
    }
    case TAG_FLOAT: {
      need(c, 4);
      c.off += 4;
      return null;
    }
    case TAG_DOUBLE: {
      need(c, 8);
      c.off += 8;
      return null;
    }
    case TAG_BYTE_ARRAY: {
      const n = readInt(c);
      need(c, n);
      c.off += n;
      return null;
    }
    case TAG_STRING:
      return readString(c);
    case TAG_LIST: {
      const itemType = readUByte(c);
      const n = readInt(c);
      if (n < 0) throw new Error("nbt: negative list length");
      // An empty list is written with item type END; nothing to read.
      if (itemType === TAG_END) return [];
      for (let i = 0; i < n; i += 1) readPayload(c, itemType, depth + 1);
      return null;
    }
    case TAG_COMPOUND:
      return readCompound(c, depth + 1);
    case TAG_INT_ARRAY: {
      const n = readInt(c);
      need(c, n * 4);
      c.off += n * 4;
      return null;
    }
    case TAG_LONG_ARRAY: {
      const n = readInt(c);
      need(c, n * 8);
      c.off += n * 8;
      return null;
    }
    default:
      throw new Error(`nbt: unknown tag ${type}`);
  }
}

function readCompound(c: Cursor, depth: number): Record<string, unknown> {
  if (depth > MAX_DEPTH) throw new Error("nbt: too deep");
  const obj: Record<string, unknown> = {};
  for (;;) {
    const type = readUByte(c);
    if (type === TAG_END) break;
    const name = readString(c);
    obj[name] = readPayload(c, type, depth);
  }
  return obj;
}

function decompress(raw: Buffer): Buffer {
  // Cap the decompressed size: level.dat from a restore-from-remote pull is
  // semi-untrusted (materialized from a user bucket), so a crafted gzip must not
  // be able to expand to gigabytes and OOM the process. zlib throws
  // ERR_BUFFER_TOO_LARGE past the cap; parseLevelDat catches it → null.
  const opts = { maxOutputLength: MAX_NBT_BYTES };
  // gzip (1f 8b) is what the server writes; tolerate zlib (78) and raw NBT too.
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    return gunzipSync(raw, opts);
  }
  if (raw.length >= 2 && raw[0] === 0x78) return inflateSync(raw, opts);
  try {
    return gunzipSync(raw, opts);
  } catch {
    /* not gzip */
  }
  try {
    return inflateSync(raw, opts);
  } catch {
    /* not zlib */
  }
  return raw;
}

/** Parse a raw (possibly compressed) level.dat buffer. Null on any problem. */
export function parseLevelDat(raw: Buffer): WorldVersionInfo | null {
  try {
    const buf = decompress(raw);
    if (buf.length > MAX_NBT_BYTES) return null;
    const c: Cursor = { buf, off: 0 };
    const rootType = readUByte(c);
    if (rootType !== TAG_COMPOUND) return null;
    readString(c); // root name (conventionally "")
    const root = readCompound(c, 0);
    const data = root.Data;
    if (!data || typeof data !== "object") return null;
    const d = data as Record<string, unknown>;

    let dataVersion: number | null =
      typeof d.DataVersion === "number" ? d.DataVersion : null;
    let versionName: string | null = null;
    const version = d.Version;
    if (version && typeof version === "object") {
      const v = version as Record<string, unknown>;
      if (typeof v.Name === "string") versionName = v.Name;
      if (dataVersion === null && typeof v.Id === "number") dataVersion = v.Id;
    }
    if (dataVersion === null && versionName === null) return null;
    return { dataVersion, versionName };
  } catch {
    return null;
  }
}

/** `<dataDir>/<levelName>/level.dat`. */
export function worldLevelDatPath(dataDir: string, levelName: string): string {
  return path.join(dataDir, levelName, "level.dat");
}

// A Minecraft level name is a single directory component. Reject anything that
// could escape the data dir (`..`, separators, NUL) before we build a path from
// it — `levelName` can originate from a restore-from-remote manifest's env.
function isUnsafeLevelName(levelName: string): boolean {
  return (
    levelName.length === 0 ||
    levelName.includes("/") ||
    levelName.includes("\\") ||
    levelName.includes("\0") ||
    levelName === "." ||
    levelName === ".."
  );
}

/** Read a world's real version from its level.dat, or null if unavailable. */
export async function readWorldVersion(
  levelDatPath: string,
): Promise<WorldVersionInfo | null> {
  let raw: Buffer;
  try {
    // level.dat is a few KB; refuse an absurdly large file before reading it
    // whole into memory (the non-gzipped decompression-bomb vector).
    const st = await stat(levelDatPath);
    if (!st.isFile() || st.size > MAX_NBT_BYTES) return null;
    raw = await readFile(levelDatPath).catch(async (err: NodeJS.ErrnoException) => {
      if (err.code !== "EACCES") throw err;
      await serverHost().shareFiles([levelDatPath]);
      return readFile(levelDatPath);
    });
  } catch {
    return null; // missing / unreadable (e.g. a fresh, ungenerated world)
  }
  return parseLevelDat(raw);
}

/**
 * Read a world's real version by data dir + level name. The single entrypoint
 * the guards use: it rejects path-traversal in `levelName` and builds the path,
 * so callers never duplicate either step. Null if missing/unsafe/unreadable.
 */
export async function readWorldVersionForLevel(
  dataDir: string,
  levelName: string,
): Promise<WorldVersionInfo | null> {
  const name = levelName.trim();
  if (isUnsafeLevelName(name)) return null;
  return readWorldVersion(worldLevelDatPath(dataDir, name));
}

export type WorldVsRequested = "older-or-equal" | "newer" | "unknown";

// Compares a world's real version against the release string a jar will boot.
// Only the human `versionName` is comparable to a release string; when it is a
// snapshot/pre-release (or absent) we report "unknown" and callers fall back to
// the legacy guard. DataVersion ints are not comparable to a release string
// (the target jar's DataVersion isn't known until it boots), so they inform
// diagnostics/UI, not this decision.
export function compareWorldToRequestedVersion(
  info: WorldVersionInfo,
  requested: string,
): WorldVsRequested {
  if (!info.versionName) return "unknown";
  const cmp = compareMinecraftReleaseVersions(info.versionName, requested);
  if (cmp === null) return "unknown";
  return cmp > 0 ? "newer" : "older-or-equal";
}
