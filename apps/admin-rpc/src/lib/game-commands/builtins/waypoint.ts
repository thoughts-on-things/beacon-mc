// `!wp` / `!waypoint` — drop a Vantage waypoint where the player is standing.
// Reads the live position over RCON, maps the player's dimension to a Vantage
// map id, and writes the shared `waypoints` table. The web map synthesises its
// markers from that table on every poll, so the pin appears with no re-render.

import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";
import {
  insertWaypoint,
  isWaypointIcon,
  WAYPOINT_NAME_MAX,
} from "@beacon/shared/waypoint-service";
import type { WaypointIcon } from "@beacon/shared/db";

import { defineGameCommand } from "../define.js";
import { BEACON_LABEL, linkPart, text } from "../reply.js";
import { CommandError } from "../types.js";

type WaypointArgs = { icon: WaypointIcon; name: string };

function mapIdForDimension(worldName: string, dimension: string): string | null {
  return dimension === "minecraft:overworld" ? worldName : null;
}

function stripWrappingQuotes(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).trim();
  }
  return value;
}

export const waypointCommand = defineGameCommand<WaypointArgs>({
  name: "wp",
  aliases: ["waypoint"],
  summary: "Drop a map waypoint where you're standing",
  minRole: "player",
  rateLimit: { windowMs: 60_000, max: 8 },
  usage: (prefix) => `${prefix}wp [icon] <name>`,
  parseArgs: (rawArgs) => {
    const trimmed = rawArgs.trim();
    if (!trimmed) return { ok: false, error: "give your waypoint a name" };

    // An optional leading icon keyword (`base`, `mine`, …); otherwise the whole
    // remainder is the name. A single-word arg is always the name, so a pin
    // literally named "mine" still works.
    let icon: WaypointIcon = "pin";
    let name = trimmed;
    const sp = trimmed.indexOf(" ");
    if (sp !== -1) {
      const first = trimmed.slice(0, sp);
      if (isWaypointIcon(first)) {
        icon = first;
        name = trimmed.slice(sp + 1).trim();
      }
    }

    name = stripWrappingQuotes(name);
    if (!name) return { ok: false, error: "give your waypoint a name" };
    if (name.length > WAYPOINT_NAME_MAX) {
      return { ok: false, error: `name must be ${WAYPOINT_NAME_MAX} characters or fewer` };
    }
    return { ok: true, value: { icon, name } };
  },
  run: async (ctx, { icon, name }) => {
    const loc = await ctx.player.location();
    if (!loc) {
      throw new CommandError("Couldn't read your position — try again in a moment.");
    }

    const worldName = resolveActiveWorldName(getManagedEnv(ctx.db));
    const mapId = mapIdForDimension(worldName, loc.dimension);
    if (!mapId) {
      throw new CommandError("Waypoints aren't available in this dimension.");
    }

    const x = Math.round(loc.x);
    const y = Math.round(loc.y);
    const z = Math.round(loc.z);

    insertWaypoint(ctx.db, {
      name,
      note: null,
      mapId,
      x,
      y,
      z,
      icon,
      visibility: "public",
      createdByUserId: ctx.player.userId,
    });

    const parts = [
      BEACON_LABEL,
      text("Waypoint "),
      text(`“${name}”`, "green"),
      text(` saved at ${x}, ${y}, ${z}.`),
    ];
    if (ctx.publicUrl) {
      parts.push(text("  "), linkPart(`${ctx.publicUrl}/map`, "View on map"));
    }
    await ctx.reply(parts);

    return { summary: `${icon} "${name}" @ ${mapId} (${x},${y},${z})` };
  },
});
