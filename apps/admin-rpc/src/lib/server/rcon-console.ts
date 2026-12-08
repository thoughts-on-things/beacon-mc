// The game console over RCON, the control channel the itzg/minecraft-server
// image exposes on the compose network.
//
// One connection, reconnected on demand: per the rcon-client docs it survives
// many commands, and when it drops (a lifecycle op restarts Minecraft out from
// under it) the next command builds a fresh one.

import { Rcon, RconError, type RconErrorCode } from "rcon-client";
import { requireEnv } from "@beacon/shared/util";
import { isSmartSleepPaused, wakeSmartSleep } from "../smart-sleep.js";
import type { CommandRunner, GameConsole } from "./console.js";
import { ServerUnavailableError } from "./errors.js";
import { createSerialLock } from "./serial-lock.js";

// Cap the connect() handshake and each command. A wedged Minecraft (booted
// but RCON listener not yet accepting writes) would otherwise hold every
// caller for rcon-client's 10s/30s defaults. 5s is well above a healthy
// round-trip on the compose network but short enough that callers get a typed
// ServerUnavailableError instead of timing out at the HTTP layer.
const RCON_TIMEOUT_MS = 5000;

export type RconEndpoint = { host: string; port: number; password: string };

export function rconEndpointFromEnv(): RconEndpoint {
  return {
    host: process.env.RCON_HOST ?? "minecraft",
    port: Number(process.env.RCON_PORT ?? 25575),
    password: requireEnv("RCON_PASSWORD"),
  };
}

// Drop the cached connection when its socket closes, so the next call builds
// a fresh one. The socket resets routinely (a lifecycle op stops/restarts
// Minecraft out from under this long-lived connection), and a fresh connect is
// what wakes a smart-sleep-paused server. rcon-client 5 no longer emits
// "error" (socket errors reject the affected command instead), so a reset can't
// crash the process; "disconnect" is the one close signal. Exported so a
// regression test can lock in that a close drops the cache.
export function registerLifecycleListeners(
  rcon: Pick<Rcon, "on">,
  onClosed: () => void,
): void {
  rcon.on("disconnect", onClosed);
}

// Codes that mean the server could not be reached or went away mid-command.
// AUTH_FAILED and TIMEOUT stay plain errors: a wrong password or a slow
// command is not "MC is offline".
const UNAVAILABLE_CODES: ReadonlySet<RconErrorCode> = new Set([
  "CONNECTION_FAILED",
  "CONNECTION_LOST",
  "CLOSED",
]);

/** Rethrows an RCON failure as `ServerUnavailableError` when it means the
 *  server is unreachable, and as itself otherwise. */
export function asUnavailable(err: unknown): never {
  if (err instanceof RconError && UNAVAILABLE_CODES.has(err.code)) {
    throw new ServerUnavailableError(`Minecraft server unreachable: ${err.message}`);
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/ECONN|ETIMEDOUT|EHOSTUNREACH|connect|getaddrinfo|RCON/i.test(message)) {
    throw new ServerUnavailableError(`Minecraft server unreachable: ${message}`);
  }
  throw err instanceof Error ? err : new Error(message);
}

export function createRconConsole(
  endpoint: () => RconEndpoint = rconEndpointFromEnv,
): GameConsole {
  const withLock = createSerialLock();
  let conn: Rcon | null = null;
  let connecting: Promise<Rcon> | null = null;

  async function connect(): Promise<Rcon> {
    // reconnect: false keeps reconnects here, where smart-sleep and the
    // unavailable mapping can see them, instead of retrying inside the client.
    const rcon = new Rcon({
      ...endpoint(),
      timeout: RCON_TIMEOUT_MS,
      connectTimeout: RCON_TIMEOUT_MS,
      reconnect: false,
    });
    registerLifecycleListeners(rcon, () => {
      if (conn === rcon) conn = null;
    });
    await rcon.connect();
    return rcon;
  }

  async function close(): Promise<void> {
    const current = conn;
    conn = null;
    connecting = null;
    if (current) {
      try {
        await current.end();
      } catch {
        // Already torn down; nothing to do.
      }
    }
  }

  // One command on the shared connection, without the lock: only for callers
  // already holding it (`run` and `exclusive` below).
  async function send(command: string): Promise<string> {
    if (isSmartSleepPaused()) {
      // A cached socket was accepted before Java was SIGSTOP'd and cannot wake
      // the process by itself. Force the next send through a fresh connection;
      // the image's RCON knock rule resumes Java before authentication.
      const stale = conn;
      conn = null;
      connecting = null;
      await wakeSmartSleep();
      if (stale) {
        try {
          await stale.end();
        } catch {
          // The resumed process may already have discarded the old socket.
        }
      }
    }
    if (!conn) {
      connecting ??= connect()
        .then((c) => (conn = c))
        .finally(() => {
          connecting = null;
        });
      await connecting;
    }
    if (!conn) throw new Error("rcon connect failed");
    return conn.send(command);
  }

  const sendOrUnavailable: CommandRunner = async (command) => {
    try {
      return await send(command);
    } catch (err) {
      asUnavailable(err);
    }
  };

  return {
    run: (command) => withLock(() => sendOrUnavailable(command)),
    exclusive: (fn) => withLock(() => fn(sendOrUnavailable)),
    close,
  };
}
