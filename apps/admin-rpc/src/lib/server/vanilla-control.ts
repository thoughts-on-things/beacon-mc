// `ServerControl` spoken as vanilla Minecraft commands over a game console.
//
// This is where Beacon's knowledge of the vanilla command set lives: which
// command does what, how each reply reads, and the injection boundary for
// anything interpolated into a command. Paper, Purpur, Folia, Fabric, Quilt,
// Forge and NeoForge all answer these commands the same way, so one
// implementation serves every loader whose console Beacon can reach.

import { COMMAND_SAFE_PLAYER_NAME_RE } from "@thoughts-on-things/beacon-minecraft/mc-identity";
import type { GameConsole } from "./console.js";
import type {
  ChangeOutcome,
  OnlinePlayer,
  OnlinePlayers,
  ServerControl,
  TextComponent,
} from "./control.js";

// ---- injection boundary ----------------------------------------------------
//
// RPC schemas and profile validation already constrain these values; they are
// re-checked here, where they become part of a command string, so a loosened
// schema upstream can never turn `whitelist add foo; stop` into two commands.

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

export function assertCommandSafePlayerName(name: string): void {
  if (!COMMAND_SAFE_PLAYER_NAME_RE.test(name)) {
    throw new Error(`invalid minecraft username: ${JSON.stringify(name)}`);
  }
}

export function assertCommandSafeIp(ip: string): void {
  const ok =
    IPV4.test(ip) ||
    (ip.includes(":") && /^[0-9A-Fa-f:]+$/.test(ip) && ip.length <= 45);
  if (!ok) throw new Error(`invalid IP address: ${JSON.stringify(ip)}`);
}

// A ban reason becomes the remainder of a single-line command, so collapse
// control characters (newlines, tabs) to keep it one line. Minecraft commands
// have no shell-style separator, so this is hygiene, not injection.
function withReason(command: string, reason: string | undefined): string {
  const clean = (reason ?? "").replace(/[\x00-\x1f]+/g, " ").trim();
  return clean ? `${command} ${clean}` : command;
}

// ---- replies ---------------------------------------------------------------

/** Drops Minecraft's legacy `§`-prefixed color/format codes, which Paper and
 *  plugins embed in command replies. */
export function stripFormattingCodes(raw: string): string {
  return raw.replace(/§./g, "");
}

type ReplyShape = { unchanged: RegExp; changed: RegExp };

// "Unchanged" is tested first: vanilla phrases a no-op as "Nothing changed. The
// player is already banned", which would otherwise read as a successful ban.
const REPLIES = {
  allowlistAdd: { unchanged: /already whitelisted/i, changed: /added/i },
  allowlistRemove: { unchanged: /not whitelisted/i, changed: /removed/i },
  op: {
    unchanged: /nothing changed|already (?:is )?an? operator/i,
    changed: /server operator/i,
  },
  deop: { unchanged: /nothing changed|not an operator/i, changed: /no longer/i },
  ban: { unchanged: /nothing changed|already banned/i, changed: /banned/i },
  pardon: { unchanged: /nothing changed|isn't banned|not banned/i, changed: /unbanned|pardoned/i },
} satisfies Record<string, ReplyShape>;

export function classifyReply(reply: string, shape: ReplyShape): ChangeOutcome {
  const message = reply.trim();
  if (shape.unchanged.test(message)) return { status: "unchanged", message };
  if (shape.changed.test(message)) return { status: "changed", message };
  return { status: "rejected", message };
}

/** The reply a server gives a command it doesn't have (a plugin command on a
 *  server without the plugin, say). */
export function isUnknownCommandReply(reply: string): boolean {
  return /unknown|incomplete command/i.test(reply);
}

// `whitelist list`: "There are N whitelisted player(s): a, b, c" or
// "There are no whitelisted players".
export function parseAllowlist(reply: string): string[] {
  const colon = reply.indexOf(":");
  if (colon < 0 || /no whitelisted/i.test(reply)) return [];
  return splitNames(reply.slice(colon + 1));
}

const LIST_ENTRY_RE = /^(\S+?)(?:\s*\(([^)]*)\))?$/;
const UUID_RE = /^[0-9a-fA-F]{8}-?(?:[0-9a-fA-F]{4}-?){3}[0-9a-fA-F]{12}$/;

// `list` / `list uuids`: "There are 2 of a max of 20 players online: Steve,
// Alex (uuid)". Counts come from the prefix, players from the tail. Missing
// pieces degrade to null/[] rather than throwing: any reply at all means the
// server is up, even from a fork that phrases `list` differently.
export function parsePlayerList(raw: string): OnlinePlayers {
  const reply = stripFormattingCodes(raw);
  const counts = reply.match(
    /There are\s+(\d+)\s+of a max of\s+(\d+)\s+players online/i,
  );
  const colon = reply.indexOf(":");
  const players = colon === -1 ? [] : splitNames(reply.slice(colon + 1)).flatMap(
    (entry): OnlinePlayer[] => {
      const match = LIST_ENTRY_RE.exec(entry);
      if (!match || !COMMAND_SAFE_PLAYER_NAME_RE.test(match[1]!)) return [];
      const uuid = match[2] && UUID_RE.test(match[2]) ? dashedUuid(match[2]) : null;
      return [{ name: match[1]!, uuid }];
    },
  );
  return {
    online: counts ? Number(counts[1]) : null,
    max: counts ? Number(counts[2]) : null,
    players,
  };
}

function splitNames(tail: string): string[] {
  return tail
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function dashedUuid(raw: string): string {
  const hex = raw.replace(/-/g, "").toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---- control ---------------------------------------------------------------

export function createVanillaControl({ run }: Pick<GameConsole, "run">): ServerControl {
  const mutate = async (command: string, shape: ReplyShape) =>
    classifyReply(await run(command), shape);

  // Guards run inside async functions so a bad argument rejects like any other
  // failure instead of throwing synchronously at the call site.
  const forPlayer = (verb: string, shape: ReplyShape) => async (name: string) => {
    assertCommandSafePlayerName(name);
    return mutate(`${verb} ${name}`, shape);
  };

  // `tellraw` rather than `say`: Paper logs `say` back into `latest.log`, and
  // the chat ingester would then echo it into the web room a second time.
  const tellraw = async (target: string, message: TextComponent) => {
    await run(`tellraw ${target} ${JSON.stringify(message)}`);
  };

  return {
    // `list` is the cheapest command that proves the server is answering.
    ping: async () => {
      await run("list");
    },
    players: async (options) =>
      parsePlayerList(await run(options?.uuids ? "list uuids" : "list")),
    allowlist: {
      list: async () => parseAllowlist(await run("whitelist list")),
      add: forPlayer("whitelist add", REPLIES.allowlistAdd),
      remove: forPlayer("whitelist remove", REPLIES.allowlistRemove),
    },
    operators: {
      add: forPlayer("op", REPLIES.op),
      remove: forPlayer("deop", REPLIES.deop),
    },
    bans: {
      ban: async (name, reason) => {
        assertCommandSafePlayerName(name);
        return mutate(withReason(`ban ${name}`, reason), REPLIES.ban);
      },
      pardon: forPlayer("pardon", REPLIES.pardon),
      banIp: async (ip, reason) => {
        assertCommandSafeIp(ip);
        return mutate(withReason(`ban-ip ${ip}`, reason), REPLIES.ban);
      },
      pardonIp: async (ip) => {
        assertCommandSafeIp(ip);
        return mutate(`pardon-ip ${ip}`, REPLIES.pardon);
      },
    },
    broadcast: (message) => tellraw("@a", message),
    tell: async (player, message) => {
      assertCommandSafePlayerName(player);
      return tellraw(player, message);
    },
    save: async (options) => {
      await run(options?.flush ? "save-all flush" : "save-all");
    },
    setAutosave: async (enabled) => {
      await run(enabled ? "save-on" : "save-off");
    },
  };
}
