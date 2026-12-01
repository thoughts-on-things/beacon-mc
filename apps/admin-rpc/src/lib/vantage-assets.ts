// Client-asset provisioning for the Vantage renderer.
//
// Vantage resolves block models, textures, colormaps, and biome data from an
// extracted vanilla *client* jar (Mojang assets are not redistributable, so
// they can't ship in the image — same reason Vantage downloads them at
// runtime behind its `accept-download` flag). This module downloads the
// client jar for the active world's Minecraft version from Mojang's piston
// metadata and extracts exactly the slice Vantage reads:
//
//   assets/minecraft/blockstates/*        assets/minecraft/models/block/*
//   assets/minecraft/textures/block/*     assets/minecraft/textures/colormap/*
//   assets/minecraft/lang/en_us.json      data/minecraft/worldgen/biome/*
//
// Cached per version under VANTAGE_ASSETS_ROOT with a `.complete` stamp, so
// the ~25 MB download happens once per MC version per container lifetime.
// Extraction shells out to `unzip` (installed in the admin-rpc image).

import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { vantageAssetsDirFor } from "./vantage-paths.js";

const VERSION_MANIFEST_URL =
  "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";

// The jar paths Vantage reads (see its `just extract` recipe). Passed to
// unzip as include patterns.
const EXTRACT_PATTERNS = [
  "assets/minecraft/blockstates/*",
  "assets/minecraft/models/block/*",
  "assets/minecraft/textures/block/*",
  "assets/minecraft/textures/colormap/*",
  "assets/minecraft/lang/en_us.json",
  "data/minecraft/worldgen/biome/*",
];

// Extraction is complete when these exist — the minimum Vantage needs to
// render at all (biome data degrades gracefully when absent).
const REQUIRED_DIRS = [
  "assets/minecraft/blockstates",
  "assets/minecraft/models/block",
  "assets/minecraft/textures/block",
];

const STAMP_FILE = ".complete";

type VersionManifest = {
  versions?: Array<{ id?: string; url?: string }>;
};

type VersionMeta = {
  downloads?: { client?: { url?: string } };
};

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`fetch ${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

// Resolves the client jar download URL for a Minecraft release via Mojang's
// piston metadata. Exported for tests.
export function clientJarUrlFromManifest(
  manifest: VersionManifest,
  mcVersion: string,
): string | null {
  const entry = manifest.versions?.find((v) => v.id === mcVersion);
  return entry?.url ?? null;
}

async function unzipSubset(jarPath: string, outDir: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      "unzip",
      ["-q", "-o", jarPath, ...EXTRACT_PATTERNS, "-d", outDir],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", (err) =>
      reject(new Error(`unzip unavailable: ${err.message}`)),
    );
    // Exit 11 = "no files matched a pattern" — tolerated because pattern
    // availability varies across MC versions (the required-dirs check below
    // is what decides success).
    proc.on("exit", (code) => {
      if (code === 0 || code === 11) resolve();
      else reject(new Error(`unzip exited ${code}: ${stderr.slice(0, 400)}`));
    });
  });
}

// Ensures the asset slice for `mcVersion` exists locally and returns the
// `assets/minecraft` path to pass to `vantage render --assets`. Throws with
// an operator-actionable message on any failure (surfaced through the
// `missing-resources` status state).
export async function ensureVantageAssets(mcVersion: string): Promise<string> {
  const root = vantageAssetsDirFor(mcVersion);
  const assetsDir = join(root, "assets", "minecraft");
  const stamp = join(root, STAMP_FILE);
  if (existsSync(stamp)) return assetsDir;

  // Rebuild from scratch: a partial previous extraction must not pass the
  // required-dirs check by accident.
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });

  const manifest = await fetchJson<VersionManifest>(VERSION_MANIFEST_URL);
  const metaUrl = clientJarUrlFromManifest(manifest, mcVersion);
  if (!metaUrl) {
    throw new Error(
      `Minecraft version '${mcVersion}' not found in Mojang's version manifest.`,
    );
  }
  const meta = await fetchJson<VersionMeta>(metaUrl);
  const clientUrl = meta.downloads?.client?.url;
  if (!clientUrl) {
    throw new Error(
      `Mojang metadata for '${mcVersion}' has no client jar download.`,
    );
  }

  const jarPart = join(root, "client.jar.part");
  const jar = join(root, "client.jar");
  const res = await fetch(clientUrl, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`client jar download failed: HTTP ${res.status}`);
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(jarPart));
  await rename(jarPart, jar);

  try {
    await unzipSubset(jar, root);
  } finally {
    // The jar is only needed for extraction; don't keep ~25 MB per version.
    await rm(jar, { force: true });
  }

  const missing = REQUIRED_DIRS.filter((dir) => !existsSync(join(root, dir)));
  if (missing.length > 0) {
    throw new Error(
      `client jar extraction incomplete (missing ${missing.join(", ")}).`,
    );
  }

  await writeFile(stamp, `${mcVersion}\n`, "utf8");
  return assetsDir;
}

// Best-effort read of which versions are already cached (diagnostics only).
export async function cachedAssetVersions(rootDir: string): Promise<string[]> {
  try {
    const entries = await readdir(rootDir);
    const out: string[] = [];
    for (const entry of entries) {
      if (existsSync(join(rootDir, entry, STAMP_FILE))) out.push(entry);
    }
    return out.sort();
  } catch {
    return [];
  }
}
