import { compareVersions, isConcreteVersion, normalizeVersion } from "./version.js";

// The release list comes from the public Atlas feed (built from the CHANGELOG),
// not the GitHub API, so `beacon upgrade` needs no token and never hits GitHub's
// anonymous rate limit. BEACON_ATLAS_URL overrides the feed origin for local
// development.
const DEFAULT_ATLAS_URL = "https://beacon-mc.io";
const FETCH_TIMEOUT_MS = 8_000;

export type Release = {
  version: string;
  tag: string;
  name: string;
  prerelease: boolean;
  publishedAt: string | null;
};

type AtlasReleaseFeed = {
  latest: string | null;
  releases: Array<{ version: string; date?: string; prerelease?: boolean; body?: string }>;
};

export function atlasBaseUrl(): string {
  return (process.env.BEACON_ATLAS_URL?.trim() || DEFAULT_ATLAS_URL).replace(/\/+$/, "");
}

/**
 * Published releases, newest first, with only concrete `x.y.z` versions. Throws
 * on a failed fetch so callers can surface a real reason rather than silently
 * offering an empty list.
 */
export async function fetchReleases(): Promise<Release[]> {
  const res = await fetch(`${atlasBaseUrl()}/api/releases`, {
    headers: { Accept: "application/json", "User-Agent": "beacon-cli" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Atlas release feed (${atlasBaseUrl()}) responded ${res.status}`);
  }

  const feed = (await res.json()) as AtlasReleaseFeed;
  return (feed.releases ?? [])
    .filter((release) => isConcreteVersion(release.version))
    .map((release) => ({
      version: normalizeVersion(release.version),
      tag: release.version,
      name: release.version,
      prerelease: release.prerelease === true,
      publishedAt: release.date?.trim() || null,
    }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

/** The version a picker should land on by default: newest stable, else newest. */
export function defaultRelease(releases: Release[]): Release | null {
  return releases.find((release) => !release.prerelease) ?? releases[0] ?? null;
}
