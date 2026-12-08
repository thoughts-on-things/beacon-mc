import type { PlayerVitals } from "@beacon/shared/server-presence";
import { gameServer, type CommandRunner } from "./server/index.js";

// `data get entity <name> <path>` replies
// "<Name> has the following entity data: <value>". Anything else: an empty
// reply, "No entity was found", "Found no elements matching ...": means the
// query failed, so we return null and let the caller degrade gracefully.
function extractDataValue(reply: string): string | null {
  const marker = "entity data: ";
  const idx = reply.indexOf(marker);
  if (idx === -1) return null;
  const value = reply.slice(idx + marker.length).trim();
  return value.length > 0 ? value : null;
}

// NBT scalars carry a type suffix: Health comes back as "19.0f", foodLevel
// as "17", XpLevel as "30". Take the leading numeric literal, ignoring the
// suffix and any surrounding text.
export function parseNbtNumber(reply: string): number | null {
  const value = extractDataValue(reply);
  if (value == null) return null;
  const match = value.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

// String NBT comes back double-quoted, e.g. Dimension → "minecraft:overworld".
export function parseNbtString(reply: string): string | null {
  const value = extractDataValue(reply);
  if (value == null) return null;
  const quoted = value.match(/^"((?:[^"\\]|\\.)*)"$/);
  return quoted ? quoted[1]!.replace(/\\(.)/g, "$1") : value;
}

// Drop the namespace from a resource id: "minecraft:the_nether" → "the_nether".
function stripNamespace(id: string): string {
  const colon = id.indexOf(":");
  return colon === -1 ? id : id.slice(colon + 1);
}

// Samples one online player's live stats with five targeted `data get`
// queries. Querying individual NBT paths (rather than the whole entity
// blob) keeps every reply a single stable scalar, no SNBT parsing. The read
// is all-or-nothing: unless every field parses it returns null, so callers
// render "no vitals" rather than a partial card padded with zeros. A player
// who is offline, gone, or hit by a dropped connection mid-sample yields null.
export async function readPlayerVitals(
  name: string,
  exec: CommandRunner = gameServer().console.run,
): Promise<PlayerVitals | null> {
  try {
    const health = parseNbtNumber(await exec(`data get entity ${name} Health`));
    const food = parseNbtNumber(await exec(`data get entity ${name} foodLevel`));
    const xpLevel = parseNbtNumber(
      await exec(`data get entity ${name} XpLevel`),
    );
    // XpP is the 0–1 fraction filled toward the next level.
    const xpProgress = parseNbtNumber(await exec(`data get entity ${name} XpP`));
    const dimension = parseNbtString(
      await exec(`data get entity ${name} Dimension`),
    );
    if (
      health == null ||
      food == null ||
      xpLevel == null ||
      xpProgress == null ||
      dimension == null
    ) {
      return null;
    }
    return {
      health,
      food,
      xpLevel,
      xpProgress: Math.max(0, Math.min(1, xpProgress)),
      dimension: stripNamespace(dimension),
    };
  } catch {
    return null;
  }
}
