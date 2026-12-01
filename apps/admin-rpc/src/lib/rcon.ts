import { Rcon, RconError, type RconErrorCode } from "rcon-client";
import { requireEnv } from "@beacon/shared/util";
import { withRconLock } from "./rcon-lock.js";
import { isSmartSleepPaused, wakeSmartSleepForRcon } from "./smart-sleep.js";

// Single connection, reconnected on demand. Per the rcon-client docs the
// connection survives many commands; if it drops we reconnect.
let conn: Rcon | null = null;
let connecting: Promise<Rcon> | null = null;

// Cap the connect() handshake and each command. A wedged Minecraft (booted
// but RCON listener not yet accepting writes) would otherwise hold every
// caller for rcon-client's 10s/30s defaults. 5s is well above a healthy
// round-trip on the compose network but short enough that the verb surfaces
// a typed RconUnavailableError instead of timing out at the HTTP layer.
const RCON_TIMEOUT_MS = 5000;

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

async function connect(): Promise<Rcon> {
  const host = process.env.RCON_HOST ?? "minecraft";
  const port = Number(process.env.RCON_PORT ?? 25575);
  const password = requireEnv("RCON_PASSWORD");
  // reconnect: false keeps reconnects here, where smart-sleep and the
  // unavailable mapping can see them, instead of retrying inside the client.
  const rcon = new Rcon({
    host,
    port,
    password,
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

export async function rconDisconnect(): Promise<void> {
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

// Send one command on the shared connection WITHOUT taking the RCON lock. Only
// callers that already hold the lock for a wider critical section may use this
// (the console's send-then-read-log window, the harvest's multi-page `/help`).
// Everyone else goes through the locked `rconExec` / `rconExecOrUnavailable`.
export async function rconSend(command: string): Promise<string> {
  if (isSmartSleepPaused()) {
    // A cached socket was accepted before Java was SIGSTOP'd and cannot wake
    // the process by itself. Force the next send through a fresh connection;
    // the image's RCON knock rule resumes Java before authentication.
    const stale = conn;
    conn = null;
    connecting = null;
    await wakeSmartSleepForRcon();
    if (stale) {
      try {
        await stale.end();
      } catch {
        // The resumed process may already have discarded the old socket.
      }
    }
  }
  if (!conn) {
    if (!connecting) {
      connecting = connect()
        .then((c) => {
          conn = c;
          return c;
        })
        .finally(() => {
          connecting = null;
        });
    }
    await connecting;
  }
  if (!conn) throw new Error("rcon connect failed");
  return conn.send(command);
}

export async function rconExec(command: string): Promise<string> {
  return withRconLock(() => rconSend(command));
}

export class RconUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RconUnavailableError";
  }
}

// Codes that mean the server could not be reached or went away mid-command.
// AUTH_FAILED and TIMEOUT stay plain errors: a wrong password or a slow
// command is not "MC is offline".
const UNAVAILABLE_CODES: ReadonlySet<RconErrorCode> = new Set([
  "CONNECTION_FAILED",
  "CONNECTION_LOST",
  "CLOSED",
]);

export function asUnavailable(err: unknown): never {
  if (err instanceof RconError && UNAVAILABLE_CODES.has(err.code)) {
    throw new RconUnavailableError(`Minecraft server unreachable: ${err.message}`);
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/ECONN|ETIMEDOUT|EHOSTUNREACH|connect|getaddrinfo|RCON/i.test(message)) {
    throw new RconUnavailableError(`Minecraft server unreachable: ${message}`);
  }
  throw err instanceof Error ? err : new Error(message);
}

// Unlocked variant of `rconExecOrUnavailable` for callers already holding the
// RCON lock (see `rconSend`).
export async function rconSendOrUnavailable(command: string): Promise<string> {
  try {
    return await rconSend(command);
  } catch (err) {
    asUnavailable(err);
  }
}

// Wrapper that translates connect errors into a typed error so verbs can
// surface "MC is offline" cleanly instead of an opaque ECONNREFUSED.
export async function rconExecOrUnavailable(command: string): Promise<string> {
  return withRconLock(() => rconSendOrUnavailable(command));
}
