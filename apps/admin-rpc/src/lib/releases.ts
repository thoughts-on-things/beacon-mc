// "Is a newer Beacon available?" for the admin Updates surface. Reads the
// public Atlas release feed (built from the CHANGELOG) rather than the GitHub
// Releases API, so it needs no GH_TOKEN even while the repo is private.
const ATLAS_URL = (process.env.BEACON_ATLAS_URL?.trim() || "https://beacon-mc.io").replace(/\/+$/, "");
const RELEASES_URL = `${ATLAS_URL}/api/releases`;
const CACHE_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_NOTES = 20;

export type ReleaseNote = {
  version: string;
  tag: string;
  name: string;
  url: string;
  body: string;
  prerelease: boolean;
  publishedAt: string | null;
};

export type ReleaseStatus = {
  current: string | null;
  tracking: "pinned" | "latest";
  latest: string | null;
  updateAvailable: boolean;
  checkedAt: number;
  available: boolean;
  error: string | null;
  // Releases strictly newer than `current`, newest first (or the most recent
  // when the version is unknown).
  releases: ReleaseNote[];
};

type AtlasReleaseFeed = {
  latest: string | null;
  releases: Array<{ version: string; date?: string; prerelease?: boolean; body?: string }>;
};

let cache: { at: number; notes: ReleaseNote[] } | null = null;

function normalizeVersion(tag: string): string {
  return tag.trim().replace(/^v/i, "");
}

// >0 when a is newer than b. Beacon ships plain x.y.z release tags.
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function toNote(release: AtlasReleaseFeed["releases"][number]): ReleaseNote {
  const version = normalizeVersion(release.version);
  return {
    version,
    tag: release.version,
    name: version,
    url: `${ATLAS_URL}/changelog`,
    body: release.body ?? "",
    prerelease: release.prerelease === true,
    publishedAt: release.date?.trim() || null,
  };
}

async function fetchReleases(): Promise<ReleaseNote[]> {
  const res = await fetch(RELEASES_URL, {
    headers: { Accept: "application/json", "User-Agent": "beacon-admin-rpc" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Atlas release feed responded ${res.status}`);
  }
  const feed = (await res.json()) as AtlasReleaseFeed;
  return (feed.releases ?? [])
    .map(toNote)
    .sort((a, b) => compareVersions(b.version, a.version));
}

function resolveCurrent(): { current: string | null; tracking: "pinned" | "latest" } {
  const pinned = process.env.BEACON_VERSION?.trim();
  if (!pinned || pinned.toLowerCase() === "latest") {
    return { current: null, tracking: "latest" };
  }
  return { current: normalizeVersion(pinned), tracking: "pinned" };
}

export async function getReleaseStatus(): Promise<ReleaseStatus> {
  const { current, tracking } = resolveCurrent();

  let notes: ReleaseNote[];
  let error: string | null = null;
  try {
    if (!cache || Date.now() - cache.at > CACHE_TTL_MS) {
      cache = { at: Date.now(), notes: await fetchReleases() };
    }
    notes = cache.notes;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    if (!cache) {
      return {
        current,
        tracking,
        latest: null,
        updateAvailable: false,
        checkedAt: Date.now(),
        available: false,
        error,
        releases: [],
      };
    }
    notes = cache.notes; // serve stale on transient failure
  }

  const latestNote = notes.find((note) => !note.prerelease) ?? notes[0] ?? null;
  const latest = latestNote?.version ?? null;

  const newer = current
    ? notes.filter((note) => compareVersions(note.version, current) > 0)
    : notes;

  const updateAvailable =
    tracking === "pinned" && current !== null && latest !== null
      ? compareVersions(latest, current) > 0
      : false;

  return {
    current,
    tracking,
    latest,
    updateAvailable,
    checkedAt: cache?.at ?? Date.now(),
    available: true,
    error,
    releases: newer.slice(0, MAX_NOTES),
  };
}
