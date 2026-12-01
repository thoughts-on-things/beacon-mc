// Test helper: builds a realistic gzipped `level.dat` so version-safety tests
// can exercise the real NBT reader (level-dat.ts) instead of a stub byte. Lives
// outside any `*.test.ts` file so several test files can share it without
// re-registering each other's tests on import. Not used by production code.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

function nbtString(v: string): Buffer {
  const body = Buffer.from(v, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(body.length, 0);
  return Buffer.concat([len, body]);
}
function tagByte(name: string, v: number): Buffer {
  return Buffer.concat([Buffer.from([1]), nbtString(name), Buffer.from([v & 0xff])]);
}
function tagInt(name: string, v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(v, 0);
  return Buffer.concat([Buffer.from([3]), nbtString(name), b]);
}
function tagLong(name: string, v: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64BE(v, 0);
  return Buffer.concat([Buffer.from([4]), nbtString(name), b]);
}
function tagStr(name: string, v: string): Buffer {
  return Buffer.concat([Buffer.from([8]), nbtString(name), nbtString(v)]);
}
function tagCompound(name: string, ...children: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from([10]),
    nbtString(name),
    ...children,
    Buffer.from([0]), // TAG_End
  ]);
}

export type LevelDatFixture = {
  dataVersion?: number;
  versionName?: string;
  // Set `Data.Version.Id` instead of `Data.DataVersion` (older-world layout).
  versionId?: number;
  // Add unrelated tags the reader must skip over to reach the version fields.
  extraNoise?: boolean;
};

/** Raw (uncompressed) level.dat NBT — root is an unnamed compound holding `Data`. */
export function buildLevelDat(opts: LevelDatFixture): Buffer {
  const dataChildren: Buffer[] = [];
  if (opts.extraNoise) {
    dataChildren.push(tagLong("Time", 123456789n));
    dataChildren.push(tagByte("raining", 0));
    dataChildren.push(tagStr("LevelName", "friends"));
  }
  if (opts.dataVersion !== undefined) {
    dataChildren.push(tagInt("DataVersion", opts.dataVersion));
  }
  const versionChildren: Buffer[] = [];
  if (opts.versionName !== undefined) versionChildren.push(tagStr("Name", opts.versionName));
  if (opts.versionId !== undefined) versionChildren.push(tagInt("Id", opts.versionId));
  versionChildren.push(tagByte("Snapshot", 0));
  dataChildren.push(tagCompound("Version", ...versionChildren));
  return tagCompound("", tagCompound("Data", ...dataChildren));
}

/** gzip-compressed level.dat, as the server actually writes it. */
export function gzipLevelDat(opts: LevelDatFixture): Buffer {
  return gzipSync(buildLevelDat(opts));
}

/** Write `<dataDir>/<levelName>/level.dat` with the given real version. */
export function writeWorldLevelDat(
  dataDir: string,
  levelName: string,
  opts: LevelDatFixture,
): void {
  mkdirSync(join(dataDir, levelName), { recursive: true });
  writeFileSync(join(dataDir, levelName, "level.dat"), gzipLevelDat(opts));
}
