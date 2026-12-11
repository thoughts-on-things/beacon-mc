// The in-game command dispatcher — the chat-side counterpart of the RPC
// router. For each prefixed chat line it: resolves the player to a Beacon
// account, looks the command up, enforces the role gate, rate-limits, runs the
// command, replies to the player in-game, and writes an audit row. Identity and
// authorization mirror `router.ts` exactly, so chat commands are governed by
// the same spine as privileged RPC verbs.
//
// It runs in admin-rpc (the only service that talks to the game server) and is
// invoked by the chat ingester *after* its database transaction commits — never
// inside it — because command effects do server I/O.

import { eq, sql } from "drizzle-orm";
import { user, userProfile } from "@beacon/shared/db";
import {
  getGameCommandConfig,
  listCustomCommands,
} from "@beacon/shared/game-command-service";

import { writeAudit } from "../audit.js";
import { RateLimiter } from "../rate-limit.js";
import {
  gameServer,
  ServerUnavailableError,
  type ServerConnection,
  type TextComponentObject,
} from "../server/index.js";
import type { DB } from "../../db/client.js";

import { helpCommand } from "./builtins/help.js";
import { waypointCommand } from "./builtins/waypoint.js";
import { buildCustomCommand } from "./custom-commands.js";
import { readPlayerLocation } from "./player-location.js";
import { liveLoaderSupports } from "../live-container-env.js";
import { GameCommandRegistry } from "./registry.js";
import { closestName } from "./suggest.js";
import {
  roleAllows,
  type CommandDescriptor,
  type GameCommand,
  type GameCommandContext,
  type GameCommandRole,
  type GamePlayer,
} from "./types.js";

// The command vocabulary that ships with Beacon. Order matters: registered
// first, so they win any key collision.
export const BUILTIN_COMMANDS: readonly GameCommand[] = [helpCommand, waypointCommand];

type PlayerCaller = {
  userId: string;
  role: GameCommandRole;
  status: string;
  mcUsername: string;
  displayName: string;
};

// Resolve an in-game name to a Beacon account, case-insensitively. We never
// trust the name alone for privilege — role/status come from the DB, exactly
// like `resolveCaller` does for RPC.
function resolvePlayerCaller(db: DB, mcUsername: string): PlayerCaller | null {
  const row = db
    .select({
      userId: user.id,
      role: userProfile.role,
      status: userProfile.status,
      mcUsername: userProfile.mcUsername,
      name: user.name,
    })
    .from(userProfile)
    .innerJoin(user, eq(user.id, userProfile.userId))
    .where(sql`lower(${userProfile.mcUsername}) = ${mcUsername.toLowerCase()}`)
    .limit(1)
    .all()[0];
  if (!row || !row.mcUsername) return null;
  return {
    userId: row.userId,
    role: (row.role ?? "player") as GameCommandRole,
    status: row.status ?? "pending",
    mcUsername: row.mcUsername,
    displayName: row.name ?? row.mcUsername,
  };
}

const AUDIT_ARGS_MAX = 500;

export type GameCommandRouterOptions = {
  db: DB;
  /** Defaults to the live server connection. */
  server?: ServerConnection;
  publicUrl?: string | null;
  rateLimiter?: RateLimiter;
  builtins?: readonly GameCommand[];
  now?: () => number;
};

export class GameCommandRouter {
  private readonly db: DB;
  private readonly injectedServer: ServerConnection | undefined;
  private readonly publicUrl: string | null;
  private readonly limiter: RateLimiter;
  private readonly builtins: readonly GameCommand[];

  constructor(opts: GameCommandRouterOptions) {
    this.db = opts.db;
    this.injectedServer = opts.server;
    this.publicUrl = opts.publicUrl ?? process.env.PUBLIC_APP_URL ?? null;
    this.limiter = opts.rateLimiter ?? new RateLimiter(opts.now);
    this.builtins = opts.builtins ?? BUILTIN_COMMANDS;
  }

  private get server(): ServerConnection {
    return this.injectedServer ?? gameServer();
  }

  // The prefix the chat ingester should divert, or null when commands are off.
  activePrefix(): string | null {
    const cfg = getGameCommandConfig(this.db);
    return cfg.enabled ? cfg.prefix : null;
  }

  private registry(): GameCommandRegistry {
    const custom = listCustomCommands(this.db)
      .filter((c) => c.enabled)
      .map(buildCustomCommand);
    return new GameCommandRegistry([...this.builtins, ...custom]);
  }

  async dispatch(input: { mcUsername: string; body: string }): Promise<void> {
    const cfg = getGameCommandConfig(this.db);
    if (!cfg.enabled || !input.body.startsWith(cfg.prefix)) return;

    const afterPrefix = input.body.slice(cfg.prefix.length).trim();
    if (!afterPrefix) return; // bare prefix — ignore

    const spaceIdx = afterPrefix.search(/\s/);
    const name = (spaceIdx === -1 ? afterPrefix : afterPrefix.slice(0, spaceIdx)).toLowerCase();
    const rawArgs = spaceIdx === -1 ? "" : afterPrefix.slice(spaceIdx + 1);

    const registry = this.registry();
    const command = registry.get(name);
    const caller = resolvePlayerCaller(this.db, input.mcUsername);

    // Unknown command: suggest the closest command the player can actually run
    // (so we never reveal an admin command they can't see), else point at help.
    // No audit row — typos are constant.
    if (!command) {
      const suggestion =
        caller && caller.status === "approved"
          ? this.suggestCommand(name, caller.role, registry)
          : null;
      const tail = suggestion
        ? [
            { text: " Did you mean ", color: "gray" },
            { text: `${cfg.prefix}${suggestion}`, color: "aqua" },
            { text: "?", color: "gray" },
          ]
        : [
            { text: " Try ", color: "gray" },
            { text: `${cfg.prefix}help`, color: "aqua" },
            { text: ".", color: "gray" },
          ];
      await this.tell(input.mcUsername, [
        { text: "Unknown command.", color: "gray" },
        ...tail,
      ]);
      return;
    }

    const verb = `game:${command.name}`;

    if (!caller || caller.status !== "approved") {
      await this.tell(input.mcUsername, [
        { text: "You need an approved Beacon account to use commands.", color: "red" },
      ]);
      this.audit(verb, caller?.userId ?? null, input.mcUsername, rawArgs, "error", caller ? `status: ${caller.status}` : "unlinked player");
      return;
    }

    if (!roleAllows(caller.role, command.minRole)) {
      await this.tell(input.mcUsername, [
        { text: `You don't have permission to use ${cfg.prefix}${command.name}.`, color: "red" },
      ]);
      this.audit(verb, caller.userId, input.mcUsername, rawArgs, "error", `role ${caller.role} < ${command.minRole}`);
      return;
    }

    const decision = this.limiter.check(caller.userId, verb, command.rateLimit);
    if (!decision.allowed) {
      await this.tell(input.mcUsername, [
        { text: `You're using ${cfg.prefix}${command.name} too fast — wait a moment.`, color: "yellow" },
      ]);
      this.audit(verb, caller.userId, input.mcUsername, rawArgs, "error", "rate limited");
      return;
    }

    const ctx = this.buildContext(caller, cfg.prefix, registry);
    const outcome = await command.execute(ctx, rawArgs);

    if (outcome.status === "usage") {
      await this.tell(input.mcUsername, [
        { text: outcome.message, color: "red" },
        { text: `  ${command.usage(cfg.prefix)}`, color: "gray" },
      ]);
      this.audit(verb, caller.userId, input.mcUsername, rawArgs, "error", `usage: ${outcome.message}`);
      return;
    }
    if (outcome.status === "error") {
      await this.tell(input.mcUsername, [
        {
          text: outcome.playerSafe ? outcome.message : "Something went wrong running that command.",
          color: "red",
        },
      ]);
      this.audit(verb, caller.userId, input.mcUsername, rawArgs, "error", outcome.message);
      return;
    }
    this.audit(verb, caller.userId, input.mcUsername, rawArgs, "ok", outcome.summary ?? null);
  }

  private buildContext(
    caller: PlayerCaller,
    prefix: string,
    registry: GameCommandRegistry,
  ): GameCommandContext {
    const commands: CommandDescriptor[] = registry
      .all()
      .filter((c) => roleAllows(caller.role, c.minRole))
      .map((c) => ({
        name: c.name,
        aliases: c.aliases,
        summary: c.summary,
        usage: c.usage(prefix),
        minRole: c.minRole,
        source: c.source,
      }));

    const player: GamePlayer = {
      mcUsername: caller.mcUsername,
      userId: caller.userId,
      role: caller.role,
      displayName: caller.displayName,
      // Read off `data get` replies, which a console that doesn't answer
      // (Pumpkin) can't give: no location rather than a command in its log.
      location: async () =>
        (await liveLoaderSupports("commandReplies"))
          ? readPlayerLocation(caller.mcUsername, this.server.console.run)
          : null,
    };

    return {
      db: this.db,
      player,
      runCommand: (command) => this.server.console.run(command),
      publicUrl: this.publicUrl,
      prefix,
      commands,
      reply: (parts) => this.tell(caller.mcUsername, parts),
    };
  }

  // The closest command the given role may run to a mistyped name, or null.
  // Filters to role-visible commands so a suggestion never leaks an admin
  // command's existence to a player.
  private suggestCommand(
    name: string,
    role: GameCommandRole,
    registry: GameCommandRegistry,
  ): string | null {
    const candidates: string[] = [];
    for (const c of registry.all()) {
      if (!roleAllows(role, c.minRole)) continue;
      // Skip punctuation aliases (e.g. "?") so suggestions read as words.
      candidates.push(c.name, ...c.aliases.filter((a) => /^[a-z]/.test(a)));
    }
    return closestName(name, candidates);
  }

  private async tell(player: string, parts: TextComponentObject[]): Promise<void> {
    try {
      await this.server.control.tell(player, parts);
    } catch (err) {
      // If the server is down we simply can't notify; the command itself will
      // also have failed. Anything else is unexpected — let it surface to the
      // ingester's per-dispatch catch.
      if (err instanceof ServerUnavailableError) return;
      throw err;
    }
  }

  private audit(
    verb: string,
    actorUserId: string | null,
    mcUsername: string,
    rawArgs: string,
    resultStatus: "ok" | "error",
    resultSummary: string | null,
  ): void {
    writeAudit(this.db, {
      actorUserId,
      verb,
      argsJson: JSON.stringify({ player: mcUsername, args: rawArgs.slice(0, AUDIT_ARGS_MAX) }),
      resultStatus,
      resultSummary,
      requestId: null,
    });
  }
}
