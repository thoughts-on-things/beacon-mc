import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { arch } from "node:process";
import { join } from "node:path";

import {
  BUNDLED_VANTAGE_BIN,
  VANTAGE_BIN,
  VANTAGE_HOME,
  VANTAGE_VERSION,
} from "./vantage-paths.js";

const RELEASES_URL =
  "https://api.github.com/repos/thoughts-on-things/vantage-mc/releases?per_page=20";
const RELEASE_BY_TAG_URL =
  "https://api.github.com/repos/thoughts-on-things/vantage-mc/releases/tags/";

type ReleaseAsset = {
  name: string;
  browser_download_url: string;
  digest?: string | null;
};
type Release = {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: ReleaseAsset[];
};

export type VantageInstall = { binary: string; version: string };

export function vantageAssetName(platformArch = arch): string {
  if (platformArch === "x64") return "vantage-x86_64-linux.tar.gz";
  if (platformArch === "arm64") return "vantage-aarch64-linux.tar.gz";
  throw new Error(`unsupported Vantage architecture: ${platformArch}`);
}

export function selectVantageRelease(
  releases: readonly Release[],
  wanted: string,
  assetName: string,
): { release: Release; asset: ReleaseAsset; version: string } | null {
  const wantedTag = wanted === "latest" ? null : `v${wanted.replace(/^v/, "")}`;
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    if (wantedTag && release.tag_name !== wantedTag) continue;
    const asset = release.assets.find((candidate) => candidate.name === assetName);
    if (!asset?.digest?.startsWith("sha256:")) continue;
    return { release, asset, version: release.tag_name.replace(/^v/, "") };
  }
  return null;
}

// Resolve and install before the supervisor starts a render. Network and
// incomplete-release failures retain the cached (or image-bundled) binary.
export async function ensureVantageInstalled(
  wantedVersion = VANTAGE_VERSION,
): Promise<VantageInstall> {
  const custom = process.env.VANTAGE_BIN?.trim();
  if (custom) return { binary: custom, version: await readVersion(custom) };

  const cachedVersion = await readVersion(VANTAGE_BIN);
  try {
    const releaseUrl =
      wantedVersion === "latest"
        ? RELEASES_URL
        : `${RELEASE_BY_TAG_URL}${encodeURIComponent(`v${wantedVersion.replace(/^v/, "")}`)}`;
    const response = await fetch(releaseUrl, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "beacon-admin-rpc",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`release API returned HTTP ${response.status}`);
    const payload = (await response.json()) as Release | Release[];
    const releases = Array.isArray(payload) ? payload : [payload];
    const selected = selectVantageRelease(
      releases,
      wantedVersion,
      vantageAssetName(),
    );
    if (!selected) {
      throw new Error(
        `no stable ${wantedVersion} release has a verified ${vantageAssetName()} asset`,
      );
    }
    if (existsSync(VANTAGE_BIN) && cachedVersion === selected.version) {
      return { binary: VANTAGE_BIN, version: cachedVersion };
    }
    await installRelease(selected.asset, selected.version);
    console.log(`[vantage-installer] installed Vantage ${selected.version}`);
    return { binary: VANTAGE_BIN, version: selected.version };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (existsSync(VANTAGE_BIN)) {
      console.warn(`[vantage-installer] update check failed; using cached ${cachedVersion}: ${message}`);
      return { binary: VANTAGE_BIN, version: cachedVersion };
    }
    if (existsSync(BUNDLED_VANTAGE_BIN)) {
      const version = await readVersion(BUNDLED_VANTAGE_BIN);
      console.warn(`[vantage-installer] using bundled ${version}: ${message}`);
      return { binary: BUNDLED_VANTAGE_BIN, version };
    }
    throw new Error(`Vantage is unavailable: ${message}`);
  }
}

async function installRelease(asset: ReleaseAsset, version: string): Promise<void> {
  await mkdir(VANTAGE_HOME, { recursive: true });
  const staging = join(VANTAGE_HOME, `.install-${process.pid}-${Date.now()}`);
  const archive = join(staging, asset.name);
  const unpacked = join(staging, "unpacked");
  try {
    await mkdir(unpacked, { recursive: true });
    const response = await fetch(asset.browser_download_url, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`artifact download returned HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = createHash("sha256").update(bytes).digest("hex");
    const expected = asset.digest!.slice("sha256:".length);
    if (actual !== expected) throw new Error("Vantage artifact SHA-256 digest mismatch");
    await writeFile(archive, bytes);
    await runTar(archive, unpacked);
    const extracted = join(unpacked, "vantage");
    if (!existsSync(extracted)) throw new Error("Vantage archive did not contain a vantage binary");
    await chmod(extracted, 0o755);
    await runCommand(extracted, ["--help"], "downloaded Vantage binary");
    await writeFile(join(unpacked, ".version"), `${version}\n`, "utf8");
    const previous = `${join(VANTAGE_HOME, "bin")}.previous`;
    await rm(previous, { recursive: true, force: true });
    if (existsSync(join(VANTAGE_HOME, "bin"))) await rename(join(VANTAGE_HOME, "bin"), previous);
    await rename(unpacked, join(VANTAGE_HOME, "bin"));
    await rm(previous, { recursive: true, force: true });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function runTar(archive: string, destination: string): Promise<void> {
  return runCommand("tar", ["-xzf", archive, "-C", destination], "tar");
}

function runCommand(command: string, args: string[], label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${label} exited with code ${code}`)));
  });
}

async function readVersion(binary: string): Promise<string> {
  try {
    return (await readFile(binary.replace(/[^/]+$/, ".version"), "utf8")).trim() || "unknown";
  } catch {
    return "unknown";
  }
}
