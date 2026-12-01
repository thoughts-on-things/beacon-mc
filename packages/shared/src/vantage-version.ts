// Lightweight Vantage release-channel validation shared by the admin RPC and
// the client-side map form. Keep this free of database/runtime dependencies.

export const VANTAGE_VERSION_PATTERN = /^(?:latest|\d+\.\d+\.\d+)$/;
export type VantageVersionPreference = string | null;

export function coerceVantageVersion(
  value: unknown,
): VantageVersionPreference {
  if (value === null || value === undefined || value === "") return null;
  const normalized = String(value).trim().toLowerCase().replace(/^v/, "");
  return VANTAGE_VERSION_PATTERN.test(normalized) ? normalized : null;
}

// The release each map feature Beacon drives arrived in. Shared so the two
// tiers that care can't drift: admin-rpc gates the CLI flags it passes (an
// older binary rejects an unknown flag and exits, so a wrong guess crash-loops
// the map), and the admin map panel uses the same table to tell an operator
// that a setting they just turned on won't take effect until they upgrade.
export const VANTAGE_FEATURE_VERSIONS = {
  // `--memory` — an explicit cap on concurrent tile working sets.
  memoryBudget: [0, 5, 0],
  // `vantage server` — the live data plane.
  liveServer: [0, 7, 0],
  // `--prebake` — continuously warm unbaked tiles while the sidecar is idle.
  prebake: [0, 10, 0],
  // `--focus-file` — point background prebake at the online players.
  focusFile: [0, 10, 0],
  // `--dimension` / `--ceiling` — the nether and the end.
  dimensions: [0, 11, 0],
  // `--lod` — turn the live low-resolution pyramid off. Shipped three
  // releases after `--prebake`, so it needs its own gate: passing it to a
  // 0.10–0.12 sidecar is the unknown-flag exit that crash-loops the map.
  lodToggle: [0, 13, 0],
  // `--players-file` — serve the live roster the map draws.
  livePlayers: [0, 13, 0],
} as const satisfies Record<string, readonly [number, number, number]>;

export type VantageFeature = keyof typeof VANTAGE_FEATURE_VERSIONS;

// Whether an installed Vantage has a feature.
//
// A version string that doesn't parse — "unknown", "latest", or a custom
// VANTAGE_BIN whose build Beacon can't name — answers `true`. Guessing high is
// the right default in both callers: admin-rpc follows up with a `--help`
// probe against the real binary, and the panel stays quiet rather than warning
// an operator about a build it cannot actually read.
export function vantageSupports(version: string, feature: VantageFeature): boolean {
  const parsed = parseVantageVersion(version);
  if (!parsed) return true;
  const wanted = VANTAGE_FEATURE_VERSIONS[feature];
  for (let index = 0; index < 3; index += 1) {
    if (parsed[index]! !== wanted[index]!) return parsed[index]! > wanted[index]!;
  }
  return true;
}

export function parseVantageVersion(
  version: string,
): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim().replace(/^v/, ""));
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : null;
}
