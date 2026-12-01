// `.mrpack` assembly for a client pack. A `.mrpack` is just a ZIP whose
// root holds one `modrinth.index.json` manifest; mod jars are not bundled
// — the manifest references each by download URL + hash and the launcher
// fetches them. So the archive is tiny and store-mode (no compression) is
// fine.
//
// This module uses `node:zlib` (crc32) and is therefore server-only; the
// pure types/labels it consumes live in `client-pack.ts`.

import { crc32 } from "node:zlib";
import {
  LOADER_DEPENDENCY_KEYS,
  type ClientPack,
} from "./client-pack.js";

export type MrpackFile = {
  path: string;
  // sha512 is omitted when the source provider doesn't publish one
  // (CurseForge ships SHA-1 + MD5 only). Launchers verify with what's
  // present; Beacon's own launch engine verifies SHA-1.
  hashes: { sha1: string; sha512?: string };
  env: {
    client: "required" | "optional";
    server: "required" | "optional" | "unsupported";
  };
  downloads: string[];
  fileSize: number;
};

export type MrpackIndex = {
  formatVersion: 1;
  game: "minecraft";
  versionId: string;
  name: string;
  summary?: string;
  files: MrpackFile[];
  dependencies: Record<string, string>;
};

// Builds the `modrinth.index.json` manifest. `versionId` is the pack's own
// version string: we use the content hash so a player can tell which pack
// snapshot a downloaded archive came from.
export function buildMrpackIndex(pack: ClientPack): MrpackIndex {
  const index: MrpackIndex = {
    formatVersion: 1,
    game: "minecraft",
    versionId: pack.hash || "draft",
    name: pack.name,
    files: pack.mods.map((mod) => ({
      path: `mods/${mod.fileName}`,
      hashes: mod.sha512
        ? { sha1: mod.sha1, sha512: mod.sha512 }
        : { sha1: mod.sha1 },
      env: {
        client: mod.required ? "required" : "optional",
        // Client packs are client-only by definition.
        server: "unsupported",
      },
      downloads: [mod.downloadUrl],
      fileSize: mod.fileSizeBytes,
    })),
    dependencies: {
      minecraft: pack.mcVersion,
      [LOADER_DEPENDENCY_KEYS[pack.loader]]: pack.loaderVersion,
    },
  };
  if (pack.summary && pack.summary.trim()) {
    index.summary = pack.summary.trim();
  }
  return index;
}

export const MRPACK_INDEX_FILENAME = "modrinth.index.json";

// Builds the full `.mrpack` archive bytes for a pack.
export function buildMrpack(pack: ClientPack): Uint8Array {
  const json = JSON.stringify(buildMrpackIndex(pack), null, 2);
  return zipStore([
    { name: MRPACK_INDEX_FILENAME, data: new TextEncoder().encode(json) },
  ]);
}

// ---- minimal store-only ZIP encoder ----

// Fixed 1980-01-01 00:00:00 DOS timestamp so the same pack always produces
// byte-identical archives.
const DOS_DATE = 0x0021;
const DOS_TIME = 0x0000;

export type ZipEntry = { name: string; data: Uint8Array };

// Encodes entries into a ZIP using the "store" method (no compression).
// Sufficient for `.mrpack`, whose only payload is a small JSON manifest.
export function zipStore(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data) >>> 0;
    const size = entry.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    locals.push(local, entry.data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length + size;
  }

  const centralSize = centrals.reduce((sum, c) => sum + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of [...locals, ...centrals, eocd]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
