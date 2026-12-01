import { promises as fs } from "node:fs";
import { desc, eq } from "drizzle-orm";
import { mcPlayerPresence, user } from "@beacon/shared/db";
import { appendConsoleLog } from "@beacon/shared/console-log-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { resolveActiveLoader } from "@beacon/shared/server-loader";
import { rconSendOrUnavailable, RconUnavailableError } from "../lib/rcon.js";
import { withRconLock } from "../lib/rcon-lock.js";
import {
  collectRconOutput,
  readLogWindow,
} from "../lib/console-rcon-output.js";
import { harvestServerCommands } from "../lib/console-catalog-source.js";
import { defineVerb } from "./registry.js";
import type { DB } from "../db/client.js";

// Tests inject a stub; in prod this drives the shared RCON connection directly
// (unlocked — `execute`/`catalog` hold the RCON lock for a wider window).
type RconExec = (command: string) => Promise<string>;
let rconExec: RconExec = rconSendOrUnavailable;
export function _setConsoleRconExecForTests(impl: RconExec): void {
  rconExec = impl;
}
export function _resetConsoleRconExecForTests(): void {
  rconExec = rconSendOrUnavailable;
}

// Recovers a command's output from `latest.log`. Tests inject a stub; in prod
// it reads the slice of the log written while the command ran (see
// console-rcon-output.ts). Returns null when the log yields nothing.
type OutputCollector = (
  startOffset: number,
  expectImmediate: boolean,
) => Promise<string | null>;
let collectCommandOutput: OutputCollector = defaultCollectCommandOutput;
export function _setConsoleOutputCollectorForTests(impl: OutputCollector): void {
  collectCommandOutput = impl;
}
export function _resetConsoleOutputCollectorForTests(): void {
  collectCommandOutput = defaultCollectCommandOutput;
}

// Give a background RCON command's log flush a moment to land before we mark the
// window start, so the previous caller's `[Rcon]` line doesn't bleed in.
const SETTLE_MS = 150;
// Upper bound on how long a fresh `/help` harvest holds the lock to let its
// output settle. The harvest is cached for minutes, so this is rarely paid.
const HARVEST_DRAIN_MAX_MS = 600;
const COLLECT = {
  graceMs: 400,
  quietMs: 150,
  maxMs: 1200,
  pollMs: 60,
};

function logFilePath(): string | null {
  return process.env.LOG_FILE ?? null;
}

async function defaultCollectCommandOutput(
  startOffset: number,
  expectImmediate: boolean,
): Promise<string | null> {
  const file = logFilePath();
  if (!file || startOffset < 0) return null;
  return collectRconOutput(
    () => readLogWindow(file, startOffset),
    { expectImmediate, ...COLLECT },
  );
}

async function logSize(): Promise<number> {
  const file = logFilePath();
  if (!file) return -1;
  try {
    return (await fs.stat(file)).size;
  } catch {
    return -1;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Wait (bounded) for the log to stop growing — used after a fresh `/help`
// harvest so its `[Rcon]` burst has fully flushed before the lock is released
// and a command can open its recovery window over the same file.
async function drainLogTail(maxMs: number): Promise<void> {
  const file = logFilePath();
  if (!file) return;
  const deadline = Date.now() + maxMs;
  let prev = -1;
  for (;;) {
    let size: number;
    try {
      size = (await fs.stat(file)).size;
    } catch {
      return;
    }
    if (size === prev || Date.now() >= deadline) return;
    prev = size;
    await sleep(80);
  }
}

// A true server console: run an arbitrary RCON command and return its output.
// The command is intentionally NOT filtered — full operator power — but it is
// admin-only (re-checked at the router), rate-limited, and audited with the
// full command text by the router. We echo the command (attributed to the
// operator) and its output into the shared `console_log` feed so every admin
// watching the live console sees who ran what, in order.
//
// Output is read back out of `latest.log` rather than from the RCON reply,
// which is empty/misattributed for async plugins like LuckPerms (see
// console-rcon-output.ts). The whole send-then-read happens under the RCON lock
// so no other command's output can land in the window; the synchronous reply is
// kept only as a fallback for when `broadcast-rcon-to-ops` is off.
export const execute = defineVerb("console.execute", async ({ command }, ctx) => {
  const trimmed = command.trim();
  const actorName = resolveActorName(ctx.db, ctx.caller.userId);

  appendConsoleLog(ctx.db, {
    source: "command",
    message: trimmed,
    actorUserId: ctx.caller.userId,
    actorName,
  });

  const executedAt = Date.now();
  try {
    const display = await withRconLock(async () => {
      await sleep(SETTLE_MS);
      const startOffset = await logSize();
      const reply = await rconExec(trimmed);
      const text = reply.replace(/\s+$/, "");
      const recovered = await collectCommandOutput(startOffset, text.length > 0);
      if (recovered != null) return recovered;
      return text.length === 0 ? "(no output)" : text;
    });
    const row = appendConsoleLog(ctx.db, { source: "reply", message: display });
    return { reply: display, unavailable: false, seq: row.seq, executedAt };
  } catch (err) {
    if (err instanceof RconUnavailableError) {
      const message =
        "Minecraft server is unreachable — the command was not delivered.";
      const row = appendConsoleLog(ctx.db, {
        source: "system",
        level: "error",
        message,
      });
      return { reply: message, unavailable: true, seq: row.seq, executedAt };
    }
    throw err;
  }
});

function resolveActorName(db: DB, userId: string): string | null {
  const row = db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
    .all()[0];
  return row?.name ?? null;
}

// Read-only autocomplete metadata for the console. Combines the live command
// vocabulary (harvested over RCON, cached) with the player roster and the active
// version/loader. Never mutates; safe to poll. When RCON is down the harvest is
// best-effort/stale (`rconAvailable: false`) and the client leans on its static
// catalog. Routed through the same injectable rconExec seam as `execute` so
// tests can stub the server.
export const catalog = defineVerb("console.catalog", async (_args, ctx) => {
  const managed = getManagedEnv(ctx.db);
  const loader = resolveActiveLoader(managed);
  const roster = readPlayerRoster(ctx.db);
  // Under the RCON lock: the harvest fires several `/help` pages whose `[Rcon]`
  // output would otherwise pollute a concurrent command's recovery window. On a
  // fresh query, hold the lock until that burst has flushed to the log so it
  // can't bleed into the next command either.
  const harvest = await withRconLock(async () => {
    const result = await harvestServerCommands((cmd) => rconExec(cmd));
    if (result.queried) await drainLogTail(HARVEST_DRAIN_MAX_MS);
    return result;
  });
  return {
    version: managed.VERSION ?? null,
    loaderId: loader.id,
    loaderKind: loader.kind,
    serverCommands: harvest.commands,
    onlinePlayers: roster.online,
    recentPlayers: roster.recent,
    rconAvailable: harvest.available,
    harvestedAt: harvest.at,
  };
});

const RECENT_PLAYER_LIMIT = 30;

// Online players (alphabetical) plus a short tail of recently-seen-but-offline
// players, for completing target arguments. Read straight from the presence
// table the chat/presence poller maintains — no extra RCON round-trip.
function readPlayerRoster(db: DB): { online: string[]; recent: string[] } {
  const rows = db
    .select({
      name: mcPlayerPresence.mcUsername,
      online: mcPlayerPresence.online,
    })
    .from(mcPlayerPresence)
    .orderBy(desc(mcPlayerPresence.lastSeenAt))
    .limit(200)
    .all();

  const online: string[] = [];
  const recent: string[] = [];
  for (const row of rows) {
    if (row.online) online.push(row.name);
    else if (recent.length < RECENT_PLAYER_LIMIT) recent.push(row.name);
  }
  online.sort((a, b) => a.localeCompare(b));
  return { online, recent };
}
