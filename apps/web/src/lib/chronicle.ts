import "server-only";

import { and, asc, eq, gte, lte } from "drizzle-orm";
import { getActiveLoadoutId, getLoadout } from "@beacon/shared/loadouts-service";
import { waypoints, worlds } from "@beacon/shared/db";
import { addDays, utcDayStart } from "@beacon/shared/summary-service";

import { db } from "@/db/client";
import {
  getWeeklyChronicle,
  latestChronicleWeek,
  listChronicleWeeks,
} from "@/lib/summary";

export type ChronicleWaypoint = {
  id: string;
  name: string;
  note: string | null;
  mapId: string;
  x: number;
  y: number;
  z: number;
  icon: string;
  createdAt: Date;
};

export type ChroniclePageData = {
  chronicle: ReturnType<typeof getWeeklyChronicle>;
  archive: string[];
  latestWeek: string;
  world: {
    name: string;
    description: string | null;
    startedAt: number | null;
  } | null;
  newWaypoints: ChronicleWaypoint[];
  totalPublicWaypoints: number;
};

export function getChroniclePageData(weekStart?: string): ChroniclePageData {
  const latestWeek = latestChronicleWeek();
  const targetWeek = weekStart ?? latestWeek;
  const activeLoadoutId = getActiveLoadoutId(db);
  const activeLoadout = activeLoadoutId ? getLoadout(db, activeLoadoutId) : null;
  const worldName = activeLoadout?.worldName ?? null;
  const worldRow = worldName
    ? db
        .select({
          name: worlds.name,
          description: worlds.description,
          createdAt: worlds.createdAt,
          fieldsJson: worlds.fieldsJson,
        })
        .from(worlds)
        .where(eq(worlds.name, worldName))
        .limit(1)
        .all()[0] ?? null
    : null;
  const world = worldRow
    ? {
        name: worldRow.name,
        description: worldRow.description,
        startedAt: worldStartedAt(worldRow.fieldsJson, worldRow.createdAt),
      }
    : null;
  const start = utcDayStart(targetWeek);
  const end = new Date(utcDayStart(addDays(targetWeek, 7)).getTime() - 1);
  const newWaypoints = db
    .select({
      id: waypoints.id,
      name: waypoints.name,
      note: waypoints.note,
      mapId: waypoints.mapId,
      x: waypoints.x,
      y: waypoints.y,
      z: waypoints.z,
      icon: waypoints.icon,
      createdAt: waypoints.createdAt,
    })
    .from(waypoints)
    .where(
      and(
        eq(waypoints.visibility, "public"),
        gte(waypoints.createdAt, start),
        lte(waypoints.createdAt, end),
      ),
    )
    .orderBy(asc(waypoints.createdAt))
    .all();
  const totalPublicWaypoints = db
    .select({ id: waypoints.id })
    .from(waypoints)
    .where(eq(waypoints.visibility, "public"))
    .all().length;

  return {
    chronicle: getWeeklyChronicle(targetWeek),
    archive: listChronicleWeeks({ limit: 16 }),
    latestWeek,
    world,
    newWaypoints,
    totalPublicWaypoints,
  };
}

function worldStartedAt(fieldsJson: string, createdAt: number | null): number | null {
  try {
    const fields = JSON.parse(fieldsJson) as Array<{ label?: unknown; value?: unknown }>;
    const started = fields.find(
      (field) => typeof field.label === "string" && field.label.toLowerCase() === "started",
    );
    if (typeof started?.value === "string") {
      const parsed = Date.parse(`${started.value}T00:00:00.000Z`);
      if (Number.isFinite(parsed)) return parsed;
    }
  } catch {
    // Custom fields are operator-authored; fall back to the durable row date.
  }
  return createdAt;
}
