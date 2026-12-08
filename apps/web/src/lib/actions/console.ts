"use server";

import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";
import { CONSOLE_COMMAND_MAX } from "@beacon/shared/console";

export type ConsoleCommandResult =
  | { ok: true; reply: string; unavailable: boolean; seq: number }
  | { ok: false; error: string };

export type ConsoleCatalog = {
  serverCommands: string[];
  onlinePlayers: string[];
  recentPlayers: string[];
  version: string | null;
  loaderId: string;
  loaderKind: string;
  consoleAvailable: boolean;
};

// Read-only autocomplete metadata for the console (live command vocabulary +
// player roster + version/loader). Best-effort: returns null if the privileged
// call fails so the client simply falls back to its static catalog.
export async function fetchConsoleCatalog(): Promise<ConsoleCatalog | null> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "console.catalog",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return {
      serverCommands: res.serverCommands,
      onlinePlayers: res.onlinePlayers,
      recentPlayers: res.recentPlayers,
      version: res.version,
      loaderId: res.loaderId,
      loaderKind: res.loaderKind,
      consoleAvailable: res.consoleAvailable,
    };
  } catch {
    return null;
  }
}

// Runs a single console command via the privileged `console.execute` verb.
// admin-rpc re-checks the admin role at the boundary and audits the full
// command in `audit_log` (the durable record) — and appends the command + reply
// to the live console feed — so this action stays thin: guard, call, surface.
export async function runConsoleCommand(
  command: string,
): Promise<ConsoleCommandResult> {
  const me = await requireAdmin();
  const trimmed = command.trim();
  if (!trimmed) return { ok: false, error: "Enter a command." };
  if (trimmed.length > CONSOLE_COMMAND_MAX) {
    return { ok: false, error: `Command too long (max ${CONSOLE_COMMAND_MAX}).` };
  }

  try {
    const res = await rpc.call(
      "console.execute",
      { command: trimmed },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return {
      ok: true,
      reply: res.reply,
      unavailable: res.unavailable,
      seq: res.seq,
    };
  } catch (err) {
    const msg =
      err instanceof RpcError
        ? `${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, error: msg };
  }
}
