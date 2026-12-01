// Shared waypoint validation + insert. Both the web server action
// (`apps/web/.../actions/waypoints.ts`, where a signed-in player drops a pin
// from the map UI) and the in-game `!wp` command (admin-rpc's game-command
// dispatcher) write waypoints. Keeping the limits, the coordinate parser, and
// the insert in one place stops the two paths from drifting apart.

import { randomUUID } from "node:crypto";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  waypoints,
  WAYPOINT_ICONS,
  WAYPOINT_VISIBILITIES,
  type WaypointIcon,
  type WaypointVisibility,
} from "./db/index.js";
import * as schema from "./db/index.js";

export type WaypointDb = BetterSQLite3Database<typeof schema>;

export const WAYPOINT_NAME_MAX = 60;
export const WAYPOINT_NOTE_MAX = 280;

// Minecraft worlds are bounded at ±29,999,984 blocks; ±30M is a clean cap
// that rejects fat-fingered input without tracking the exact engine limit.
export const WAYPOINT_COORD_LIMIT = 30_000_000;

// A whole-number block coordinate within the world bound, or null when the
// input isn't a finite integer in range. Waypoint coordinates are stored as
// integers, so a fractional player position must be rounded before it gets
// here.
export function parseWaypointCoord(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || Math.abs(n) > WAYPOINT_COORD_LIMIT) {
    return null;
  }
  return n;
}

export function isWaypointIcon(value: string): value is WaypointIcon {
  return (WAYPOINT_ICONS as readonly string[]).includes(value);
}

export function isWaypointVisibility(value: string): value is WaypointVisibility {
  return (WAYPOINT_VISIBILITIES as readonly string[]).includes(value);
}

export type NewWaypoint = {
  name: string;
  note: string | null;
  mapId: string;
  x: number;
  y: number;
  z: number;
  icon: WaypointIcon;
  visibility: WaypointVisibility;
  createdByUserId: string | null;
};

// Inserts a waypoint row and returns its id. Callers own validation (name
// length, coordinate range, map existence); this is the single write path so
// the column shape stays in one place.
export function insertWaypoint(db: WaypointDb, input: NewWaypoint): string {
  const id = randomUUID();
  db.insert(waypoints)
    .values({
      id,
      name: input.name,
      note: input.note,
      mapId: input.mapId,
      x: input.x,
      y: input.y,
      z: input.z,
      icon: input.icon,
      visibility: input.visibility,
      createdByUserId: input.createdByUserId,
    })
    .run();
  return id;
}
