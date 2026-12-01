// Anvil region (.mca) reader.
//
// A region file holds up to 32×32 chunks behind an 8 KiB header:
//   - bytes 0..4095   : 1024 location entries (3-byte sector offset + 1-byte
//                       sector count), one per chunk.
//   - bytes 4096..8191: 1024 timestamps (ignored here).
// Each present chunk lives at `offset * 4096` and starts with a 4-byte big-
// endian length (counting the compression byte), a 1-byte compression type
// (1=gzip, 2=zlib, 3=uncompressed), then the compressed NBT payload.
//
// We decode synchronously: a render-cadence biome pass reads a bounded set of
// region files off the bind mount, and zlib's sync inflate keeps the chunk-
// extraction code straight-line. Every per-chunk failure (corrupt sector,
// partial write mid-save, an externalised `.mcc` chunk) is swallowed so one
// bad chunk never sinks the whole region.

import { gunzipSync, inflateSync } from "node:zlib";

import { readNbt, type NbtCompound } from "./mc-nbt.js";

const SECTOR_BYTES = 4096;
const HEADER_BYTES = SECTOR_BYTES * 2;

export interface RegionChunk {
  // Chunk coordinates within the region, 0..31. Callers add the region's
  // origin (`r.<rx>.<rz>.mca` → rx*32, rz*32) to get absolute chunk coords.
  localX: number;
  localZ: number;
  root: NbtCompound;
}

export function readRegion(buf: Buffer): RegionChunk[] {
  if (buf.length < HEADER_BYTES) return [];
  const out: RegionChunk[] = [];

  for (let i = 0; i < 1024; i++) {
    const entry = buf.readUInt32BE(i * 4);
    const sectorOffset = entry >>> 8;
    const sectorCount = entry & 0xff;
    if (sectorOffset === 0 || sectorCount === 0) continue; // chunk not present

    const start = sectorOffset * SECTOR_BYTES;
    if (start + 5 > buf.length) continue;

    const length = buf.readUInt32BE(start); // includes the compression byte
    if (length <= 1) continue;
    const compression = buf.readUInt8(start + 4);
    // High bit means the chunk payload was externalised to a sibling
    // `c.<x>.<z>.mcc` file. Rare; skip rather than chase a second file.
    if (compression & 0x80) continue;

    const dataStart = start + 5;
    const dataEnd = dataStart + (length - 1);
    if (dataEnd > buf.length) continue;
    const payload = buf.subarray(dataStart, dataEnd);

    let nbtBuf: Buffer;
    try {
      if (compression === 1) nbtBuf = gunzipSync(payload);
      else if (compression === 2) nbtBuf = inflateSync(payload);
      else if (compression === 3) nbtBuf = Buffer.from(payload);
      else continue;
    } catch {
      continue; // truncated or corrupt: skip this chunk
    }

    try {
      out.push({ localX: i & 31, localZ: i >> 5, root: readNbt(nbtBuf) });
    } catch {
      continue; // unreadable NBT: skip this chunk
    }
  }

  return out;
}
