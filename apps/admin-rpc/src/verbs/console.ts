import { promises as fs } from "node:fs";
import { desc, eq } from "drizzle-orm";
import { mcPlayerPresence, user } from "@beacon/shared/db";
import { appendConsoleLog } from "@beacon/shared/console-log-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { loaderSupports, resolveActiveLoader } from "@beacon/shared/server-loader";
import { gameServer, ServerUnavailableError } from "../lib/server/index.js";
import {
  collectRconOutput,
  readLogWindow,
} from "../lib/console-rcon-output.js";
import { harvestServerCommands } from "../lib/console-catalog-source.js";
import { liveLoaderSupports } from "../lib/live-container-env.js";
import { defineVerb } from "./registry.js";
import type { DB } from "../db/client.js";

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

// Give a background console command's log flush a moment to land before we mark the
// window start, so the previous caller's `[Rcon]` line doesn't bleed in.
const SETTLE_MS = 150;
// Upper bound on how long a fresh `/help` harvest holds the console to let its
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
// harvest so its `[Rcon]` burst has fully flushed before the console is released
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

// A true server console: run an arbitrary command and return its output.
// The command is intentionally NOT filtered — full operator power — but it is
// admin-only (re-checked at the router), rate-limited, and audited with the
// full command text by the router. We echo the command (attributed to the
// operator) and its output into the shared `console_log` feed so every admin
// watching the live console sees who ran what, in order.
//
// Output is read back out of `latest.log` rather than from the RCON reply,
// which is empty/misattributed for async plugins like LuckPerms (see
// console-rcon-output.ts). The whole send-then-read holds the console
// exclusively so no other command's output can land in the window; the
// synchronous reply is kept only as a fallback for when
// `broadcast-rcon-to-ops` is off.
//
// A server whose console doesn't answer (Pumpkin reads commands from stdin)
// logs the output untagged, where the live feed already shows it, so the
// reply row just confirms delivery.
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
    const answers = await liveLoaderSupports("commandReplies");
    const display = await gameServer().console.exclusive(async (run) => {
      if (!answers) {
        await run(trimmed);
        return "Sent. The output appears in the live log.";
      }
      await sleep(SETTLE_MS);
      const startOffset = await logSize();
      const reply = await run(trimmed);
      const text = reply.replace(/\s+$/, "");
      const recovered = await collectCommandOutput(startOffset, text.length > 0);
      if (recovered != null) return recovered;
      return text.length === 0 ? "(no output)" : text;
    });
    const row = appendConsoleLog(ctx.db, { source: "reply", message: display });
    return { reply: display, unavailable: false, seq: row.seq, executedAt };
  } catch (err) {
    if (err instanceof ServerUnavailableError) {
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
// vocabulary (harvested from the server console, cached) with the player roster
// and the active version/loader. Never mutates; safe to poll. When the server is
// down the harvest is best-effort/stale (`consoleAvailable: false`) and the
// client leans on its static catalog.
export const catalog = defineVerb("console.catalog", async (_args, ctx) => {
  const managed = getManagedEnv(ctx.db);
  const loader = resolveActiveLoader(managed);
  const roster = readPlayerRoster(ctx.db);
  // Holding the console exclusively: the harvest fires several `/help` pages
  // whose `[Rcon]` output would otherwise pollute a concurrent command's
  // recovery window. On a fresh query, hold it until that burst has flushed to
  // the log so it can't bleed into the next command either.
  // A console that doesn't answer has nothing to harvest, and `/help` pages
  // typed into it would only spam the log.
  const harvest = loaderSupports(loader, "commandReplies")
    ? await gameServer().console.exclusive(async (run) => {
        const result = await harvestServerCommands(run);
        if (result.queried) await drainLogTail(HARVEST_DRAIN_MAX_MS);
        return result;
      })
    : { commands: [], available: false, at: null };
  return {
    version: managed.VERSION ?? null,
    loaderId: loader.id,
    loaderKind: loader.kind,
    serverCommands: harvest.commands,
    onlinePlayers: roster.online,
    recentPlayers: roster.recent,
    consoleAvailable: harvest.available,
    harvestedAt: harvest.at,
  };
});

const RECENT_PLAYER_LIMIT = 30;

// Online players (alphabetical) plus a short tail of recently-seen-but-offline
// players, for completing target arguments. Read straight from the presence
// table the chat/presence poller maintains — no extra server round-trip.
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
