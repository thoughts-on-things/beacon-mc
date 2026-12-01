import { readFileSync } from "node:fs";

let cached: string | null = null;

/**
 * The CLI's own version, read from the bundled package.json. Release tarballs
 * are version-stamped by the release workflow, so an installed CLI reports its
 * real release (e.g. "0.23.0"); a source/dev build reports "0.0.0".
 *
 * Beacon ships the CLI and the service images in lockstep (one release-please
 * version for the whole repo), so the CLI's version IS the version of the
 * images and compose templates it knows how to deploy. That makes it the right
 * default for BEACON_VERSION and the right upgrade target.
 */
export function cliVersion(): string {
  if (cached != null) return cached;
  let version = "0.0.0";
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (typeof pkg.version === "string") version = pkg.version;
  } catch {
    // Fall back to the dev sentinel.
  }
  cached = version;
  return version;
}

/** "0.0.0" means an unstamped source build — there is no matching published image. */
export function isReleaseBuild(version = cliVersion()): boolean {
  return isConcreteVersion(version) && version !== "0.0.0";
}

/**
 * A concrete, pinnable release tag: plain `x.y.z` (optionally `v`-prefixed).
 * Rejects the moving `latest`/`snapshot` tags, which hide which version is
 * running and break "is an update available?" comparisons.
 */
export function isConcreteVersion(value: string): boolean {
  return /^v?[0-9]+\.[0-9]+(\.[0-9]+){0,2}$/.test(value.trim());
}

/** The BEACON_VERSION a fresh install should pin to: this CLI's own version. */
export function defaultBeaconVersion(): string {
  return cliVersion();
}

export function normalizeVersion(tag: string): string {
  return tag.trim().replace(/^v/i, "");
}

/** >0 when a is newer than b. Beacon ships plain x.y.z release tags. */
export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a).split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeVersion(b).split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
