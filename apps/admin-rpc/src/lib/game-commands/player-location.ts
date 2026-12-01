// Reads a player's live position + dimension over RCON, reusing the same
// vanilla `data get entity` queries and NBT parsers the Vantage live-player
// poller uses. No mod required: this is plain server-command output.

import { parseNbtString } from "../player-vitals.js";
import type { PlayerLocation, RconExec } from "./types.js";

export async function readPlayerLocation(
  mcUsername: string,
  exec: RconExec,
): Promise<PlayerLocation | null> {
  const [posReply, dimReply] = await Promise.all([
    exec(`data get entity ${mcUsername} Pos`),
    exec(`data get entity ${mcUsername} Dimension`),
  ]);
  const pos = parseNbtNumberArray(posReply);
  const dimension = parseNbtString(dimReply);
  if (!pos || !dimension) return null;
  const [x, y, z] = pos;
  if (x === undefined || y === undefined || z === undefined) return null;
  return { x, y, z, dimension };
}

function parseNbtNumberArray(reply: string): [number, number, number] | null {
  const match = reply.match(/\[\s*(-?\d+(?:\.\d+)?)[dDfF]?,\s*(-?\d+(?:\.\d+)?)[dDfF]?,\s*(-?\d+(?:\.\d+)?)[dDfF]?\s*\]/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
