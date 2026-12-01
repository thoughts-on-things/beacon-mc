// Jar inspection for custom server mods: proves a downloaded file is a real
// zip archive and reads whatever loader metadata it carries (fabric.mod.json,
// quilt.mod.json, META-INF/[neoforge.]mods.toml, plugin.yml,
// paper-plugin.yml), so a custom mod gets the same loader-compatibility
// check as a registry mod.
//
// A deliberately tiny zip reader rather than a dependency: we only need the
// central directory and a handful of small entries. Everything is bounded —
// the EOCD search window, the entry count, and each inflated entry — so a
// hostile archive can't make admin-rpc allocate without limit.

import { open, type FileHandle } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

import { parse as parseYaml } from "yaml";

import type { CustomModJarMetadata } from "@beacon/shared/custom-mods";

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
// EOCD (22 bytes) + the longest possible archive comment.
const EOCD_SEARCH = 22 + 0xffff;
const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024;
const MAX_DESCRIPTOR_BYTES = 1024 * 1024;

const DESCRIPTORS = [
  "fabric.mod.json",
  "quilt.mod.json",
  "META-INF/neoforge.mods.toml",
  "META-INF/mods.toml",
  "paper-plugin.yml",
  "plugin.yml",
] as const;
type Descriptor = (typeof DESCRIPTORS)[number];

export class InvalidJarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidJarError";
  }
}

type CentralEntry = {
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

async function readAt(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, position);
  return buf.subarray(0, bytesRead);
}

async function readCentralDirectory(
  fh: FileHandle,
  size: number,
): Promise<Map<string, CentralEntry> | null> {
  const windowStart = Math.max(0, size - EOCD_SEARCH);
  const tail = await readAt(fh, windowStart, size - windowStart);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new InvalidJarError("not a jar: no zip directory found");

  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  // Zip64 archives mark these as 0xFFFFFFFF. A valid jar, just one we don't
  // read metadata from.
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff) return null;
  if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES || cdOffset + cdSize > size) {
    throw new InvalidJarError("not a jar: zip directory is out of bounds");
  }

  const cd = await readAt(fh, cdOffset, cdSize);
  const wanted = new Set<string>(DESCRIPTORS);
  const found = new Map<string, CentralEntry>();
  let p = 0;
  while (p + 46 <= cd.length) {
    if (cd.readUInt32LE(p) !== CDH_SIG) {
      throw new InvalidJarError("not a jar: corrupt zip directory");
    }
    const nameLength = cd.readUInt16LE(p + 28);
    const extraLength = cd.readUInt16LE(p + 30);
    const commentLength = cd.readUInt16LE(p + 32);
    const name = cd.toString("utf8", p + 46, p + 46 + nameLength);
    if (wanted.has(name)) {
      found.set(name, {
        method: cd.readUInt16LE(p + 10),
        compressedSize: cd.readUInt32LE(p + 20),
        uncompressedSize: cd.readUInt32LE(p + 24),
        localHeaderOffset: cd.readUInt32LE(p + 42),
      });
    }
    p += 46 + nameLength + extraLength + commentLength;
  }
  return found;
}

async function readEntry(
  fh: FileHandle,
  size: number,
  entry: CentralEntry,
): Promise<string | null> {
  if (
    entry.uncompressedSize > MAX_DESCRIPTOR_BYTES ||
    entry.compressedSize > MAX_DESCRIPTOR_BYTES
  ) {
    return null;
  }
  const header = await readAt(fh, entry.localHeaderOffset, 30);
  if (header.length < 30 || header.readUInt32LE(0) !== LFH_SIG) return null;
  const dataStart =
    entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (dataStart + entry.compressedSize > size) return null;
  const raw = await readAt(fh, dataStart, entry.compressedSize);
  try {
    if (entry.method === 0) return raw.toString("utf8");
    if (entry.method === 8) {
      return inflateRawSync(raw, { maxOutputLength: MAX_DESCRIPTOR_BYTES }).toString(
        "utf8",
      );
    }
  } catch {
    return null;
  }
  return null;
}

// ---- Descriptor parsers ----

type ParsedMeta = Omit<CustomModJarMetadata, "loaders"> & { loaders: string[] };

const EMPTY: ParsedMeta = {
  modId: null,
  name: null,
  version: null,
  description: null,
  loaders: [],
  projectType: null,
  minecraftRequirement: null,
};

function str(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  // Unexpanded build placeholders (`${version}`) carry no information.
  if (!trimmed || trimmed.includes("${")) return null;
  return trimmed.slice(0, max);
}

function requirement(value: unknown): string | null {
  if (Array.isArray(value)) {
    const parts = value.map((v) => str(v)).filter((v): v is string => v !== null);
    return parts.length ? parts.join(" || ").slice(0, 200) : null;
  }
  return str(value);
}

function parseFabric(text: string): ParsedMeta | null {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const depends = (json.depends ?? {}) as Record<string, unknown>;
  return {
    modId: str(json.id),
    name: str(json.name),
    version: str(json.version),
    description: str(json.description, 2000),
    loaders: ["fabric"],
    projectType: "mod",
    minecraftRequirement: requirement(depends.minecraft),
  };
}

function parseQuilt(text: string): ParsedMeta | null {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const loader = (json.quilt_loader ?? {}) as Record<string, unknown>;
  const metadata = (loader.metadata ?? {}) as Record<string, unknown>;
  return {
    modId: str(loader.id),
    name: str(metadata.name),
    version: str(loader.version),
    description: str(metadata.description, 2000),
    loaders: ["quilt"],
    projectType: "mod",
    minecraftRequirement: null,
  };
}

// mods.toml is read with targeted patterns rather than a TOML parser: the
// fields we want are flat string keys in the first [[mods]] table and the
// `minecraft` dependency's versionRange.
function tomlString(block: string, key: string): string | null {
  const triple = new RegExp(`^\\s*${key}\\s*=\\s*'''([\\s\\S]*?)'''`, "m").exec(block);
  if (triple) return triple[1]!;
  const quoted = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"'\\n]*)["']`, "m").exec(block);
  return quoted ? quoted[1]! : null;
}

function parseModsToml(text: string, neoforge: boolean): ParsedMeta {
  const modsAt = text.indexOf("[[mods]]");
  const modsBlock = modsAt >= 0 ? text.slice(modsAt).split(/\n\s*\[\[(?!mods\]\])/)[0]! : text;
  // NeoForge 1.20.x still shipped META-INF/mods.toml; a dependency on
  // `neoforge` is the tell.
  const isNeo = neoforge || /modId\s*=\s*["']neoforge["']/.test(text);
  let minecraftRequirement: string | null = null;
  const mc = /modId\s*=\s*["']minecraft["'][\s\S]*?versionRange\s*=\s*["']([^"']+)["']/.exec(text);
  if (mc) minecraftRequirement = str(mc[1]);
  return {
    modId: str(tomlString(modsBlock, "modId")),
    name: str(tomlString(modsBlock, "displayName")),
    version: str(tomlString(modsBlock, "version")),
    description: str(tomlString(modsBlock, "description"), 2000),
    loaders: [isNeo ? "neoforge" : "forge"],
    projectType: "mod",
    minecraftRequirement,
  };
}

function parsePluginYaml(text: string, paperOnly: boolean): ParsedMeta | null {
  let doc: Record<string, unknown>;
  try {
    const parsed: unknown = parseYaml(text, { maxAliasCount: 10 });
    if (!parsed || typeof parsed !== "object") return null;
    doc = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const loaders = paperOnly
    ? ["paper", "purpur"]
    : ["paper", "purpur", "spigot", "bukkit"];
  if (doc["folia-supported"] === true) loaders.push("folia");
  const apiVersion = doc["api-version"];
  return {
    modId: str(doc.name),
    name: str(doc.name),
    version: str(typeof doc.version === "number" ? String(doc.version) : doc.version),
    description: str(doc.description, 2000),
    loaders,
    projectType: "plugin",
    minecraftRequirement: str(
      typeof apiVersion === "number" ? String(apiVersion) : apiVersion,
    ),
  };
}

function parseDescriptor(name: Descriptor, text: string): ParsedMeta | null {
  switch (name) {
    case "fabric.mod.json":
      return parseFabric(text);
    case "quilt.mod.json":
      return parseQuilt(text);
    case "META-INF/neoforge.mods.toml":
      return parseModsToml(text, true);
    case "META-INF/mods.toml":
      return parseModsToml(text, false);
    case "paper-plugin.yml":
      return parsePluginYaml(text, true);
    case "plugin.yml":
      return parsePluginYaml(text, false);
  }
}

// Validates `path` is a zip archive and extracts its loader metadata. Throws
// `InvalidJarError` for anything that isn't a jar (an HTML error page, a
// login wall, a truncated download).
export async function inspectJar(path: string): Promise<CustomModJarMetadata> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const magic = await readAt(fh, 0, 4);
    if (magic.length < 4 || magic.readUInt32LE(0) !== LFH_SIG) {
      throw new InvalidJarError(
        "the download is not a jar (it may be an error or sign-in page; check the URL and credential)",
      );
    }
    const entries = await readCentralDirectory(fh, size);
    const merged: ParsedMeta = { ...EMPTY, loaders: [] };
    if (!entries) return merged;
    // Multi-loader jars carry several descriptors: union the loaders, take
    // identity from the first (in DESCRIPTORS priority order).
    for (const name of DESCRIPTORS) {
      const entry = entries.get(name);
      if (!entry) continue;
      const text = await readEntry(fh, size, entry);
      if (text === null) continue;
      const parsed = parseDescriptor(name, text);
      if (!parsed) continue;
      for (const key of [
        "modId",
        "name",
        "version",
        "description",
        "projectType",
        "minecraftRequirement",
      ] as const) {
        if (merged[key] === null) (merged as Record<string, unknown>)[key] = parsed[key];
      }
      for (const loader of parsed.loaders) {
        if (!merged.loaders.includes(loader)) merged.loaders.push(loader);
      }
    }
    return merged;
  } finally {
    await fh.close();
  }
}
