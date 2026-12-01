// Who is playing, and where — published as the roster Vantage draws on the
// map (Vantage 0.13.0+, see its docs/players.md).
//
// Vantage reads persisted region files and never joins the game, so it cannot
// see a moving player by itself. It offers two sources: the save's own
// `playerdata/*.dat` (last-known positions, including for people who logged
// off months ago) and a host feed — a JSON document the privileged process
// rewrites as often as it likes. admin-rpc is that process: it holds RCON, so
// it already knows who is online and where they are standing, and it is the
// only tier allowed to. The feed is deliberately the only source Beacon uses;
// `vantage server` reads no player files unless asked, and Beacon never asks.
//
// The same document serves every dimension's sidecar. Each one re-marks
// players who are somewhere else as `foreign` against the dimension it
// streams, so the nether's map lists an overworld player without pretending
// their coordinates mean anything there.
//
// It doubles as the prebake hint `--focus-file` used to carry: live positions
// in the roster steer the sidecar's background bake at the people in it, so
// the map is already warm where they are.
//
// Cost: five RCON commands per publish, whatever the player count. `execute
// as @a run data get entity @s <path>` fans one command out over everyone
// online and answers with one `<name> has the following entity data: …` line
// each, so the roster does not get more expensive as the server fills up.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { parseListUuids } from "./presence.js";
import { rconExecOrUnavailable } from "./rcon.js";

type RconExec = (command: string) => Promise<string>;

// One player as the map should see them. Everything but the name and the
// position is best-effort: a field that didn't parse is simply left out, and
// Vantage treats every one of them as optional.
export type RosterPlayer = {
  uuid: string | null;
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  // Resource id, e.g. "minecraft:the_nether". Drives Vantage's `foreign`
  // flag, so a player in another dimension is listed but not placed.
  dimension: string | null;
  // Minecraft's raw 0–20 scale, shown in the roster's hover.
  health: number | null;
};

// The reply prefix every `data get entity` answer carries. The name in front
// of it is how a fanned-out `execute as @a` result is attributed back to a
// player without asking each of them separately.
const DATA_MARKER = " has the following entity data: ";

// Spectators are excluded at the source rather than filtered afterwards:
// deciding who appears on the map is the host's job (Vantage draws exactly
// the roster it is handed), and a spectator is invisible in-game. Vanish
// plugins are not detectable over vanilla RCON, so a vanished player still
// shows — a server that runs one should turn live players off.
const ROSTER_SELECTOR = "@a[gamemode=!spectator]";

// A bound on how much of a reply is parsed, so a torn or hostile read can
// never turn into unbounded work. Far above any real server's player cap.
const MAX_ROSTER = 200;

function batched(path: string): string {
  return `execute as ${ROSTER_SELECTOR} run data get entity @s ${path}`;
}

// Split one fanned-out reply into `name -> raw NBT value`. Lines that carry
// no marker (`No entity was found`, a blank line, a plugin's chatter) are
// skipped rather than treated as failures: one unparseable line must not cost
// the rest of the server its position on the map.
export function parseBatchedEntityData(reply: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of reply.split("\n")) {
    if (out.size >= MAX_ROSTER) break;
    const marker = line.indexOf(DATA_MARKER);
    if (marker === -1) continue;
    const name = line.slice(0, marker).trim();
    const value = line.slice(marker + DATA_MARKER.length).trim();
    if (!name || !value) continue;
    out.set(name.toLowerCase(), value);
  }
  return out;
}

// The numbers out of an SNBT list, ignoring each element's type suffix:
// `[123.45d, 64.0d, -678.9d]` and `[8.8f, 13.9f]` both read cleanly. Returns
// null unless exactly `count` finite numbers are present, so a partial read
// is a miss rather than a plausible-looking wrong answer.
export function parseNbtNumberList(
  value: string,
  count: number,
): number[] | null {
  if (!value.startsWith("[")) return null;
  const matches = value.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g);
  if (!matches || matches.length !== count) return null;
  const numbers = matches.map(Number);
  return numbers.every(Number.isFinite) ? numbers : null;
}

// A quoted NBT string: `"minecraft:overworld"` -> `minecraft:overworld`.
export function parseNbtQuotedString(value: string): string | null {
  const quoted = value.match(/^"((?:[^"\\]|\\.)*)"$/);
  if (!quoted) return null;
  const text = quoted[1]!.replace(/\\(.)/g, "$1");
  return text.length > 0 ? text : null;
}

function parseNbtScalar(value: string): number | null {
  const match = value.match(/^-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

// Assemble the roster from the five replies. Pure and exported so the
// stitching — which is the part with edge cases — is testable without RCON.
export function buildRoster(replies: {
  list: string;
  pos: string;
  rotation: string;
  dimension: string;
  health: string;
}): RosterPlayer[] {
  const positions = parseBatchedEntityData(replies.pos);
  const rotations = parseBatchedEntityData(replies.rotation);
  const dimensions = parseBatchedEntityData(replies.dimension);
  const healths = parseBatchedEntityData(replies.health);

  // `list uuids` is the only source of stable identity. A name it doesn't
  // cover (a fork without the command, a player who joined between the two
  // replies) still makes the map: Vantage accepts a name-only entry and keys
  // the player on it.
  const uuids = new Map<string, string>();
  for (const entry of parseListUuids(replies.list)) {
    if (entry.mcUuid) uuids.set(entry.mcUsername.toLowerCase(), entry.mcUuid);
  }

  // Position is the one field a player cannot appear without, so the position
  // reply is what defines the roster. Whoever the selector excluded (a
  // spectator) simply isn't in it.
  const players: RosterPlayer[] = [];
  for (const [key, raw] of positions) {
    const position = parseNbtNumberList(raw, 3);
    if (!position) continue;
    const rotation = parseNbtNumberList(rotations.get(key) ?? "", 2);
    const dimensionValue = dimensions.get(key);
    const healthValue = healths.get(key);
    players.push({
      uuid: uuids.get(key) ?? null,
      // `list uuids` preserves the player's real casing; the entity reply is
      // the fallback when they weren't in it.
      name: displayName(replies.list, key),
      x: position[0]!,
      y: position[1]!,
      z: position[2]!,
      yaw: rotation?.[0] ?? 0,
      pitch: rotation?.[1] ?? 0,
      dimension: dimensionValue ? parseNbtQuotedString(dimensionValue) : null,
      health: healthValue ? parseNbtScalar(healthValue) : null,
    });
  }
  return players;
}

function displayName(listReply: string, key: string): string {
  for (const entry of parseListUuids(listReply)) {
    if (entry.mcUsername.toLowerCase() === key) return entry.mcUsername;
  }
  return key;
}

// Ask the server who is online and where.
//
// A fork that answers something unexpected degrades to a shorter roster (see
// `buildRoster`), but an unreachable server rejects — `rconExecOrUnavailable`
// throws `RconUnavailableError`. Callers must decide what that means for
// them: the supervisor publishes an empty roster, because a document marked
// `source: "host"` that stops being refreshed would keep drawing offline
// players at their last coordinates; the focus cadence simply skips a tick,
// because its file is an advisory prebake hint with no such claim on it.
export async function collectRoster(
  exec: RconExec = rconExecOrUnavailable,
): Promise<RosterPlayer[]> {
  const list = await exec("list uuids");
  const [pos, rotation, dimension, health] = await Promise.all([
    exec(batched("Pos")),
    exec(batched("Rotation")),
    exec(batched("Dimension")),
    exec(batched("Health")),
  ]);
  return buildRoster({ list, pos, rotation, dimension, health });
}

// The `players` array of Vantage's `players.json`, serialized on its own.
//
// Splitting it from the envelope is what lets the publisher tell "nobody
// moved" from "here is the same roster again": the payload is byte-identical
// when nothing changed, so an idle server stops rewriting the file entirely
// and every watching map settles into `304 Not Modified` instead of
// re-downloading a roster per second. Coordinates are rounded for the same
// reason — a player standing still still jitters in the sixth decimal.
export function rosterPayload(players: readonly RosterPlayer[]): string {
  return JSON.stringify(
    players.map((player) => ({
      ...(player.uuid ? { uuid: player.uuid } : {}),
      name: player.name,
      position: { x: round(player.x), y: round(player.y), z: round(player.z) },
      rotation: { yaw: round(player.yaw, 1), pitch: round(player.pitch, 1) },
      ...(player.dimension ? { dimension: player.dimension } : {}),
      ...(player.health === null ? {} : { health: round(player.health, 1) }),
    })),
  );
}

// Vantage's `players.json`, a superset of BlueMap's. `source: "host"` is what
// tells the viewer these are live reports rather than last-known positions
// off disk, which is what keeps them drawn solid instead of translucent.
export function rosterDocument(payload: string, now: number): string {
  return `{"format":1,"source":"host","updated":${now},"players":${payload}}\n`;
}

function round(value: number, places = 2): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

// Publish atomically to every path that wants a copy: live mode has one file
// the sidecars read, scheduled mode has one per served dimension inside the
// static render tree. A torn read would blank the map for a poll, and Vantage
// explicitly asks feeds to write-then-rename.
//
// The directory is created on the way: in scheduled mode the roster can be
// ready before the first render pass has laid out a dimension's folder, and
// waiting for that would leave the map player-less for a whole pass.
export async function writeRosterFiles(
  paths: readonly string[],
  document: string,
): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.tmp`;
    await writeFile(temp, document, "utf8");
    await rename(temp, path);
  }
}

// One world's roster feed: writes when the roster actually changed, and
// keeps quiet when it didn't. Destinations are passed per publish rather than
// captured, because a scheduled map's set of them grows as the world does.
//
// The "didn't change" case is the common one — most ticks on most servers —
// and skipping the write is what the whole 304 story rests on, so the state
// that decides it belongs with the feed rather than with whoever happens to
// be driving the clock.
export type RosterPublisher = {
  // Returns whether it wrote. Publishing the same roster to the same paths
  // twice writes once; a new destination is a change like any other.
  publish(
    paths: readonly string[],
    players: readonly RosterPlayer[],
  ): Promise<boolean>;
};

export function createRosterPublisher(
  deps: { now?: () => number; write?: typeof writeRosterFiles } = {},
): RosterPublisher {
  const now = deps.now ?? Date.now;
  const write = deps.write ?? writeRosterFiles;
  // Keyed on the destinations as well as the roster: a scheduled map gains a
  // dimension without a re-apply, and "nobody moved" must not be the reason
  // its `players.json` never appears. Keeping that here rather than asking the
  // caller to reset something is what stops it being forgotten.
  let last: string | null = null;
  return {
    async publish(paths, players) {
      const payload = rosterPayload(players);
      // `JSON.stringify` on the paths rather than a join: a separator could
      // appear inside a path, and two different destination lists must not
      // be able to produce the same key.
      const key = `${JSON.stringify(paths)}${payload}`;
      if (key === last) return false;
      await write(paths, rosterDocument(payload, now()));
      last = key;
      return true;
    },
  };
}
