// Core contract for Beacon's in-game chat commands. A command is the in-game
// analogue of an RPC verb: it declares who may run it (minRole), is
// rate-limited and audited by the dispatcher, validates its own arguments, and
// runs in admin-rpc (the only service with RCON). The dispatcher owns
// authorization, rate-limiting, and audit; a command owns its argument parsing
// and its effect.

import type { Role } from "@beacon/shared/db";
import type { DB } from "../../db/client.js";
import type { RateLimitSpec } from "../rate-limit.js";

export type RconExec = (command: string) => Promise<string>;

// A single Minecraft `tellraw` component. Loose by design — we only ever set a
// handful of fields and JSON-encode the whole thing, which neutralises any
// quotes/backslashes in interpolated text (the one injection surface on the
// reply path).
export type TellrawPart = {
  text: string;
  color?: string;
  bold?: boolean;
  underlined?: boolean;
  clickEvent?: { action: "open_url"; value: string };
  hoverEvent?: { action: "show_text"; contents: string };
};

export type PlayerLocation = {
  x: number;
  y: number;
  z: number;
  // Canonical dimension key, e.g. "minecraft:overworld".
  dimension: string;
};

// The invoking player, resolved to a Beacon account. `location` lazily reads
// the live position over RCON so commands that don't need coordinates pay
// nothing for them.
export type GamePlayer = {
  mcUsername: string;
  userId: string;
  role: Role;
  displayName: string;
  location: () => Promise<PlayerLocation | null>;
};

// A command as seen by `!help`: identity + a usage string already rendered for
// the active prefix. The list handed to a command is pre-filtered to what the
// invoking player may run, so `!help` never reveals admin commands to players.
export type CommandDescriptor = {
  name: string;
  aliases: readonly string[];
  summary: string;
  usage: string;
  minRole: GameCommandRole;
  source: "builtin" | "custom";
};

export type GameCommandContext = {
  db: DB;
  player: GamePlayer;
  exec: RconExec;
  publicUrl: string | null;
  // The active command prefix and the commands this player may run — populated
  // by the dispatcher so `!help` can introspect without touching the registry.
  prefix: string;
  commands: readonly CommandDescriptor[];
  // tellraw the given components to the invoking player only.
  reply: (parts: TellrawPart[]) => Promise<void>;
};

export type CommandOutcome =
  | { status: "ok"; summary?: string }
  // Bad arguments — the dispatcher replies the usage string.
  | { status: "usage"; message: string }
  // Runtime failure. `playerSafe` messages are shown verbatim to the player;
  // otherwise the player gets a generic line and the detail is only audited.
  | { status: "error"; message: string; playerSafe: boolean };

export type GameCommandRole = Extract<Role, "admin" | "player">;

// A built command, ready to register. `execute` folds argument parsing and the
// effect together so the parsed type never escapes the command that owns it.
export interface GameCommand {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly summary: string;
  readonly minRole: GameCommandRole;
  readonly rateLimit: RateLimitSpec;
  readonly source: "builtin" | "custom";
  usage(prefix: string): string;
  // `rawArgs` is everything after the command name; the command tokenizes it
  // however it needs (a waypoint name keeps its spaces; typed params split).
  execute(ctx: GameCommandContext, rawArgs: string): Promise<CommandOutcome>;
}

// What a command may return from `run` for the audit summary.
export type GameCommandRunResult = { summary?: string } | void;

// The role gate: admins may run everything; players only player-level commands.
export function roleAllows(role: GameCommandRole, minRole: GameCommandRole): boolean {
  return minRole === "player" || role === "admin";
}

// The slice of the dispatcher the chat ingester depends on. Kept as an
// interface so the ingester imports a type, not the whole command module graph.
export interface GameCommandDispatcher {
  // The active prefix to divert from web chat, or null when commands are off.
  activePrefix(): string | null;
  dispatch(input: { mcUsername: string; body: string }): Promise<void>;
}

// Thrown by a command's `run` for an expected, player-safe failure (e.g.
// "couldn't read your position"). The dispatcher relays the message to the
// player. Any other thrown value is treated as an internal error.
export class CommandError extends Error {}

export type { DB, RateLimitSpec };
