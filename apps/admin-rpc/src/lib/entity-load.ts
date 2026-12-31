// Loaded-entity telemetry through the server console, no plugin required. Uses the vanilla
// scoreboard trick — `execute … store result score <h> <obj> if entity
// <selector>` records the match count into a dummy objective, which we then
// read back — to count ticking entities by dimension. This works on any loader
// with the vanilla command set (Paper included).
//
// Two facts shape the implementation:
//   1. The server console executes in a single dimension, so a bare `@e` only
//      sees that dimension. We run the count inside each dimension explicitly
//      (`execute in <dim> …`) and sum, which is also correct on servers where
//      `@e` *is* global.
//   2. Counting scans every entity on the main thread, so this runs on a slow
//      cadence (see METRIC_ENTITY_SAMPLE_EVERY), not on every sample tick.
//
// Loaded *chunks* have no loader-agnostic command (forceload only reports
// force-loaded chunks), so `chunksLoaded` stays null — that one needs spark.

import { parseGameRuleReply } from "@beacon/shared/game-rules";
import type {
  WorldLoadDimension,
  WorldLoadSnapshot,
} from "@beacon/shared/server-metrics";
import type { CommandRunner } from "./server/index.js";

const OBJECTIVE = "beacon_perf";
const HOLDER = "#beacon"; // a fake score holder; never displayed in a slot

// Vanilla overworld/nether/end. Custom datapack dimensions are not counted —
// an explicit, documented limitation rather than a guess.
const DIMENSIONS = [
  "minecraft:overworld",
  "minecraft:the_nether",
  "minecraft:the_end",
] as const;

// "Entities" here means the load the server carries *beyond* players: mobs,
// items, projectiles, item frames, etc. Players are excluded so entities/player
// reads cleanly.
const NON_PLAYER = "@e[type=!minecraft:player]";
const ITEMS = "@e[type=minecraft:item]";

// `scoreboard players get` echoes e.g. "[#beacon] has 42 [beacon_perf]". Strip
// any leftover §-formatting first. Returns null on an unparseable reply.
export function parseScore(raw: string): number | null {
  const clean = raw.replace(/§./g, "");
  const m = clean.match(/has\s+(-?\d+)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

// Prepares the server for repeated entity counting. Idempotent and silent, so
// the caller re-runs it before every entity sample (see metrics-sampler) rather
// than once per process: both the gamerule and the objective live in the world,
// and Beacon recreates the Minecraft container under a long-lived admin-rpc, so a
// once-per-boot latch would leave a freshly recreated world un-silenced.
//
// It silences the spam first: the mutating commands below (`scoreboard players
// set`, `execute … store result score`) are echoed to every online operator —
// and to the server log — as `[Rcon: …]` lines while the vanilla
// `log_admin_commands` gamerule is on (its default). Because this counter fires
// every ~30s, that reads as constant console spam to anyone playing. Turning the
// gamerule off is itself silent: the command updates the rule before it would
// broadcast, so the rule that gates the echo is already off by the time it would
// echo. We run it *before* the objective-add so a fresh world stays quiet there
// too. This does not touch `send_command_feedback`, so the console *reply* we parse
// the counts out of is unaffected.
//
// Then the objective: the add command returns "already exists" text (a
// non-broadcast failure, not an exception) when present; it only throws if the server
// itself is unreachable, which the caller uses to decide whether to retry.
export async function ensureEntityObjective(exec: CommandRunner): Promise<void> {
  // Named `logAdminCommands` before 1.21.11; the wrong name is a harmless error.
  const reply = await exec("gamerule log_admin_commands false");
  if (parseGameRuleReply(reply) === null) {
    await exec("gamerule logAdminCommands false");
  }
  await exec(`scoreboard objectives add ${OBJECTIVE} dummy`);
}

// Count entities matching `selector` within one dimension. Resets the holder to
// 0 first so a zero-match conditional yields 0 rather than a stale value.
async function countInDimension(
  exec: CommandRunner,
  dimension: string,
  selector: string,
): Promise<number | null> {
  await exec(`scoreboard players set ${HOLDER} ${OBJECTIVE} 0`);
  await exec(
    `execute in ${dimension} store result score ${HOLDER} ${OBJECTIVE} if entity ${selector}`,
  );
  return parseScore(await exec(`scoreboard players get ${HOLDER} ${OBJECTIVE}`));
}

// One world-load read: entities + items per dimension, summed. Returns null
// when no dimension could be read (server down, or a loader without the vanilla
// scoreboard commands) so the caller leaves the panel gated rather than
// charting zeros. Assumes the objective already exists (see
// ensureEntityObjective).
export async function collectEntityLoad(
  exec: CommandRunner,
  now: number,
): Promise<WorldLoadSnapshot | null> {
  const byDimension: WorldLoadDimension[] = [];
  for (const dimension of DIMENSIONS) {
    const entities = await countInDimension(exec, dimension, NON_PLAYER);
    if (entities == null) continue; // this dimension didn't answer; skip it
    const items = await countInDimension(exec, dimension, ITEMS);
    byDimension.push({ dimension, entities, items: items ?? 0 });
  }
  if (byDimension.length === 0) return null;
  return {
    at: now,
    entitiesTotal: byDimension.reduce((a, d) => a + d.entities, 0),
    itemsTotal: byDimension.reduce((a, d) => a + d.items, 0),
    byDimension,
    chunksLoaded: null,
  };
}
