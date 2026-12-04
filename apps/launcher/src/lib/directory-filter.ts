/**
 * Pure filter + sort for the launcher's Browse screen.
 *
 * Free of React so it stays unit-testable, mirroring Atlas's
 * `lib/directory-filter.ts`. It reads only fields the public `GlobeBeacon`
 * actually carries — the richer Atlas filters (version, tags, join policy,
 * recency) are stripped from the public directory payload, so they can't be
 * offered here.
 */
import type { Region } from "@thoughts-on-things/beacon-protocol";
import type { GlobeBeacon } from "@thoughts-on-things/beacon-ui/globe";

/** Capacity buckets — a view over the directory's `cap`. Boundaries match Atlas. */
export type SizeFilter = "any" | "small" | "medium" | "big";
/** Result ordering. */
export type SortKey = "online" | "biggest" | "az";

export const SIZE_FILTERS: { id: SizeFilter; label: string }[] = [
  { id: "any", label: "Any size" },
  { id: "small", label: "Up to 16" },
  { id: "medium", label: "17 to 40" },
  { id: "big", label: "Over 40" },
];

export const SORT_OPTIONS: { id: SortKey; label: string }[] = [
  { id: "online", label: "Most players online" },
  { id: "biggest", label: "Biggest capacity" },
  { id: "az", label: "A to Z" },
];

/** Human labels for the coarse `Region` codes, for the region picker. */
export const REGION_LABELS: Record<Region, string> = {
  na: "North America",
  sa: "South America",
  eu: "Europe",
  uk: "United Kingdom",
  africa: "Africa",
  asia: "Asia",
  oce: "Oceania",
  other: "Other",
};

export interface DirectoryFilters {
  /** Free-text search over name, vibe, and locality. */
  query: string;
  /** A `Region` code, or "any". */
  region: Region | "any";
  size: SizeFilter;
}

export const EMPTY_FILTERS: DirectoryFilters = {
  query: "",
  region: "any",
  size: "any",
};

function matchesSize(cap: number, size: SizeFilter): boolean {
  switch (size) {
    case "small":
      return cap <= 16;
    case "medium":
      return cap > 16 && cap <= 40;
    case "big":
      return cap > 40;
    default:
      return true;
  }
}

function matchesQuery(beacon: GlobeBeacon, query: string): boolean {
  const haystack = [
    beacon.name,
    beacon.vibe,
    beacon.serverLocation.locality ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query.trim().toLowerCase());
}

/** Narrow a beacon list to those matching every active filter. Generic so it
 *  preserves a richer pin type (e.g. `PublicGlobeBeacon` with `publicUrl`). */
export function filterBeacons<T extends GlobeBeacon>(
  beacons: T[],
  filters: DirectoryFilters,
): T[] {
  return beacons.filter((beacon) => {
    if (filters.query.trim() && !matchesQuery(beacon, filters.query))
      return false;
    if (
      filters.region !== "any" &&
      beacon.serverLocation.region !== filters.region
    )
      return false;
    if (!matchesSize(beacon.cap, filters.size)) return false;
    return true;
  });
}

/** Order a beacon list by the chosen sort key. Returns a new array. Generic so
 *  it preserves a richer pin type (e.g. `PublicGlobeBeacon`). */
export function sortBeacons<T extends GlobeBeacon>(
  beacons: T[],
  sort: SortKey,
): T[] {
  const ordered = [...beacons];
  switch (sort) {
    case "online":
      // Online beacons first, then by player count, so a stale offline count
      // never outranks a live one.
      return ordered.sort(
        (a, b) =>
          Number(b.isOnline ?? true) - Number(a.isOnline ?? true) ||
          b.online - a.online,
      );
    case "biggest":
      return ordered.sort((a, b) => b.cap - a.cap);
    case "az":
      return ordered.sort((a, b) => a.name.localeCompare(b.name));
    default:
      return ordered;
  }
}

/** The regions that actually have a beacon, in canonical order, for the picker. */
export function availableRegions(beacons: GlobeBeacon[]): Region[] {
  const present = new Set(beacons.map((b) => b.serverLocation.region));
  return (Object.keys(REGION_LABELS) as Region[]).filter((r) =>
    present.has(r),
  );
}

/** How many filters are narrowing the results. */
export function countActiveFilters(filters: DirectoryFilters): number {
  let count = 0;
  if (filters.region !== "any") count += 1;
  if (filters.size !== "any") count += 1;
  return count;
}
