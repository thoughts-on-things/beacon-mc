// Where the live map should be warm: the online players' positions,
// published to the file the `vantage server` sidecar watches.
//
// The sidecar bakes tiles on demand and spends idle bake slots prebaking
// outward from a focus point. Left alone that focus is spawn until somebody
// opens /map, which is the wrong place on any world older than a week — the
// bases people actually visit are hours of walking away. admin-rpc is the
// one process that knows better: it holds RCON, so it can ask who is online
// and where they are standing, and hand that to the sidecar as a scheduling
// hint. By the time a player opens the map, the terrain around them is
// already baked.
//
// A hint is all it is. The file is advisory, size-capped, and read-only to
// the sidecar (see Vantage's docs/server.md): it can reorder background
// work, never widen what the sidecar will serve. Every failure here — RCON
// down, a player logging out mid-sample, a paused server — degrades to
// "fewer points, or none", which is exactly the pre-existing behaviour.
//
// This is the fallback path. When the operator leaves live players on,
// map-players.ts publishes a full roster instead and Vantage steers prebake
// at the people in it, so `--focus-file` is redundant and goes unused.

import { rename, writeFile } from "node:fs/promises";

import { collectRoster, type RosterPlayer } from "./map-players.js";
import { rconExecOrUnavailable } from "./rcon.js";

type RconExec = (command: string) => Promise<string>;

// Tile coordinates, already reduced from the block positions players
// reported. Deduplicating here (rather than leaving it to the sidecar) is
// what keeps a party standing in one base from consuming the whole budget.
export type FocusPoint = { x: number; z: number };

// Vantage keeps at most 16. Beacon dedupes first so all 16 slots go to
// distinct areas.
const MAX_FOCUS_POINTS = 16;

// Block position → the tile that contains it, then deduplicated. Vantage
// takes block coordinates (it owns the tiling), so the points are converted
// back to the tile's origin block after dedupe: same tile, canonical value.
export function dedupeByTile(
  points: readonly FocusPoint[],
  tileChunks: number,
  limit = MAX_FOCUS_POINTS,
): FocusPoint[] {
  const blocksPerTile = Math.max(1, tileChunks) * 16;
  const seen = new Set<string>();
  const out: FocusPoint[] = [];
  for (const point of points) {
    if (out.length >= limit) break;
    const tx = Math.floor(point.x / blocksPerTile);
    const tz = Math.floor(point.z / blocksPerTile);
    const key = `${tx},${tz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x: tx * blocksPerTile, z: tz * blocksPerTile });
  }
  return out;
}

// Nether and End players are left out: their coordinates are in another
// dimension's frame (the Nether's are 1/8 scale), so pointing overworld
// prebake at them would warm the wrong terrain. This file only ever reaches
// the overworld's sidecar for exactly that reason — the other dimensions run
// without background prebake, so they have no focus to point anywhere.
//
// A player whose dimension didn't parse (a fork that answers `data get entity`
// differently) is kept rather than dropped: these are advisory scheduling
// hints, so the cost of occasionally warming a tile nobody visits is one
// background bake, while dropping every unlabelled player costs the whole
// feature on that server.
const ELSEWHERE = new Set(["minecraft:the_nether", "minecraft:the_end"]);

export function focusPointsFromRoster(
  roster: readonly RosterPlayer[],
  tileChunks: number,
): FocusPoint[] {
  return dedupeByTile(
    roster
      .filter((player) => !ELSEWHERE.has(player.dimension ?? ""))
      .map((player) => ({ x: player.x, z: player.z })),
    tileChunks,
  );
}

// Ask the server who is online and where, reduced to warm-up points.
export async function collectFocusPoints(opts: {
  exec?: RconExec;
  tileChunks: number;
}): Promise<FocusPoint[]> {
  const roster = await collectRoster(opts.exec ?? rconExecOrUnavailable);
  return focusPointsFromRoster(roster, opts.tileChunks);
}

export function focusDocument(points: readonly FocusPoint[]): string {
  return `${JSON.stringify({ points })}\n`;
}

// Publish atomically: the sidecar polls this file on its own schedule and a
// torn read would cost it a scan interval of focus (it keeps the previous
// points and logs, but there is no reason to make it).
export async function writeFocusFile(
  path: string,
  points: readonly FocusPoint[],
): Promise<void> {
  const temp = `${path}.tmp`;
  await writeFile(temp, focusDocument(points), "utf8");
  await rename(temp, path);
}
