import {
  pingMinecraftServer,
  type ServerListPingResult,
} from "@thoughts-on-things/beacon-minecraft/server-list-ping";
import type { MinecraftServerStatus } from "@beacon/shared/server-status";
import { getLiveContainerEnv } from "./live-container-env.js";
import { gameServer, type OnlinePlayers } from "./server/index.js";
import {
  isSmartSleepPaused,
  observeSmartSleepPlayerCount,
} from "./smart-sleep.js";

// The raw Server List Ping protocol lives in @thoughts-on-things/beacon-minecraft/server-list-ping —
// this module is the admin-rpc-specific wrapper around it: env-driven defaults
// for the single local server, a short result cache, and the mapping into the
// `MinecraftServerStatus` shape the web app consumes.
//
// Stealth mode (enable-status=false) makes the server stop answering Server
// List Pings — by design, to hide from scanners. But that's the same probe
// Beacon's own dashboard uses, so a naive ping would report the server offline
// while it's up and joinable. admin-rpc holds a privileged management
// connection on the private Docker network that is independent of
// enable-status, so the local status path falls back to asking the server who
// is online whenever the ping comes up empty: the server stays hidden from the
// outside while Beacon keeps full visibility.

// Re-exported for callers (and tests) that flatten MOTD chat components.
export { descriptionToText } from "@thoughts-on-things/beacon-minecraft/server-list-ping";

type QueryOptions = {
  host?: string;
  port?: number;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 2500;
const CACHE_TTL_MS = 5_000;

let cached: { value: MinecraftServerStatus; expiresAt: number } | null = null;
let inflight: Promise<MinecraftServerStatus> | null = null;

// Server-list ping for online state, version, MOTD, and player counts. The
// no-arg form (web status polling + the presence fallback) targets the local
// server, falls back to the management connection under stealth, and is
// cached + in-flight-deduped so concurrent polls and multiple open tabs share
// one probe. Passing explicit options (only tests do) pings that exact address
// with no fallback and bypasses the cache.
export async function queryMinecraftStatus(
  opts: QueryOptions = {},
): Promise<MinecraftServerStatus> {
  if (Object.keys(opts).length > 0) return computeMinecraftStatus(opts);

  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.value;
  if (inflight) return inflight;

  inflight = computeLocalStatus().finally(() => {
    inflight = null;
  });
  const value = await inflight;
  cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

// Pure Server List Ping against an explicit address. No fallback: the
// management connection always targets the fixed local server, so it's
// meaningless for an arbitrary host/port. Used by the explicit-options callers (tests).
async function computeMinecraftStatus(
  opts: QueryOptions,
): Promise<MinecraftServerStatus> {
  const host =
    opts.host ??
    process.env.MC_STATUS_HOST ??
    process.env.RCON_HOST ??
    "minecraft";
  const port = opts.port ?? Number(process.env.MC_STATUS_PORT ?? 25565);
  const timeoutMs =
    opts.timeoutMs ??
    Number(process.env.MC_STATUS_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const checkedAt = new Date().toISOString();
  const diagnostics = { host, port, timeoutMs };

  // admin-rpc pings its own server on the private Docker network, so the
  // SSRF guard in the shared pinger is intentionally relaxed here.
  const result = await pingMinecraftServer({
    host,
    port,
    timeoutMs,
    allowPrivateAddresses: true,
  });

  if (result.reachable) return onlineFromPing(result, checkedAt, diagnostics);
  return offlineStatus(checkedAt, diagnostics, false, result.error);
}

// Injectable seams for `computeLocalStatus`: production wires the real docker
// inspect / SLP / management connection; tests substitute spies to drive each
// branch.
export type LocalStatusDeps = {
  liveEnv?: () => Promise<Record<string, string>>;
  ping?: () => Promise<ServerListPingResult>;
  listPlayers?: () => Promise<OnlinePlayers>;
  isPaused?: () => boolean;
  now?: () => number;
  observeSleep?: (
    env: Readonly<Record<string, string | undefined>>,
    online: number | null,
    nowMs: number,
  ) => boolean;
};

// Status of the single local server, resilient to stealth mode. When the live
// container has enable-status=false the doomed ping is skipped entirely (it
// would just burn the timeout) and liveness + counts come from the management
// connection; otherwise it pings, and only asks the server directly if the
// ping fails — which covers the brief
// window after a stealth toggle where the live-env cache still reads the old
// value. Exported for tests.
export async function computeLocalStatus(
  deps: LocalStatusDeps = {},
): Promise<MinecraftServerStatus> {
  const host = process.env.MC_STATUS_HOST ?? process.env.RCON_HOST ?? "minecraft";
  const port = Number(process.env.MC_STATUS_PORT ?? 25565);
  const timeoutMs = Number(process.env.MC_STATUS_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const nowMs = (deps.now ?? Date.now)();
  const checkedAt = new Date(nowMs).toISOString();
  const diagnostics = { host, port, timeoutMs };

  const liveEnv = deps.liveEnv ?? (() => getLiveContainerEnv());
  const listPlayers = deps.listPlayers ?? (() => gameServer().control.players());
  const ping =
    deps.ping ??
    (() =>
      pingMinecraftServer({ host, port, timeoutMs, allowPrivateAddresses: true }));
  const observeSleep = deps.observeSleep ?? observeSmartSleepPlayerCount;

  // A failed inspect returns {} → treated as non-stealth, so the path degrades
  // to the plain ping (today's behaviour) rather than ever making things worse.
  const env = await liveEnv().catch(() => ({}) as Record<string, string>);
  const stealthConfigured = isStealth(env.ENABLE_STATUS);
  const envVersion = env.VERSION?.trim() || null;

  // The legacy fallback wakes on any connection, including a harmless status
  // probe. Return an honest synthetic online sample from Docker env so Beacon's
  // own dashboards and Atlas heartbeat never keep an empty world ticking.
  if ((deps.isPaused ?? isSmartSleepPaused)()) {
    return onlineFromSleep(env, checkedAt, diagnostics);
  }

  if (stealthConfigured) {
    const direct = await controlStatus(listPlayers);
    if (direct) {
      const sleeping = observeSleep(env, direct.online, nowMs);
      return onlineFromControl(direct, envVersion, checkedAt, diagnostics, sleeping);
    }
    return offlineStatus(
      checkedAt,
      diagnostics,
      true,
      "Server is in stealth mode and unreachable over its management connection.",
    );
  }

  const result = await ping();
  if (result.reachable) {
    const sleeping = observeSleep(env, result.players.online, nowMs);
    return onlineFromPing(result, checkedAt, diagnostics, sleeping);
  }

  // Not stealth and the ping failed: most likely down, but ask the server
  // directly before declaring offline. This catches the race where stealth was just
  // toggled on but the 30s live-env cache still reports enable-status=true.
  const direct = await controlStatus(listPlayers);
  if (direct) {
    const sleeping = observeSleep(env, direct.online, nowMs);
    return onlineFromControl(direct, envVersion, checkedAt, diagnostics, sleeping);
  }
  return offlineStatus(checkedAt, diagnostics, false, result.error);
}

// enable-status defaults to true; stealth is the explicit FALSE. An unset or
// blank value is NOT stealth (mirrors the security posture's `envFlag`).
function isStealth(value: string | undefined): boolean {
  return (value ?? "").trim().toUpperCase() === "FALSE";
}

type ListCounts = {
  online: number | null;
  max: number | null;
  sample: { name: string }[];
};

// Any answer at all means the server is up, even if its counts couldn't be
// read. Returns null only when the server can't be reached.
async function controlStatus(
  listPlayers: () => Promise<OnlinePlayers>,
): Promise<ListCounts | null> {
  try {
    const { online, max, players } = await listPlayers();
    return { online, max, sample: players.map(({ name }) => ({ name })) };
  } catch {
    return null;
  }
}

function onlineFromPing(
  result: ServerListPingResult,
  checkedAt: string,
  diagnostics: MinecraftServerStatus["diagnostics"],
  sleeping = false,
): MinecraftServerStatus {
  return {
    status: "online",
    source: sleeping ? "sleep" : "ping",
    sleeping,
    stealth: false,
    checkedAt,
    latencyMs: result.latencyMs,
    version: result.version,
    motd: result.motd,
    players: result.players,
    error: null,
    diagnostics,
  };
}

function onlineFromControl(
  counts: ListCounts,
  envVersion: string | null,
  checkedAt: string,
  diagnostics: MinecraftServerStatus["diagnostics"],
  sleeping = false,
): MinecraftServerStatus {
  return {
    status: "online",
    source: sleeping ? "sleep" : "control",
    sleeping,
    stealth: true,
    checkedAt,
    // A direct answer has no round-trip latency or MOTD; the running version comes from
    // the live container env instead of the (suppressed) ping payload.
    latencyMs: null,
    version: { name: envVersion, protocol: null },
    motd: null,
    players: counts,
    error: null,
    diagnostics,
  };
}

function onlineFromSleep(
  env: Record<string, string>,
  checkedAt: string,
  diagnostics: MinecraftServerStatus["diagnostics"],
): MinecraftServerStatus {
  const maxRaw = Number(env.MAX_PLAYERS);
  return {
    status: "online",
    source: "sleep",
    sleeping: true,
    stealth: isStealth(env.ENABLE_STATUS),
    checkedAt,
    latencyMs: null,
    version: { name: env.VERSION?.trim() || null, protocol: null },
    motd: env.MOTD?.trim() || null,
    players: {
      online: 0,
      max: Number.isFinite(maxRaw) && maxRaw >= 0 ? maxRaw : null,
      sample: [],
    },
    error: null,
    diagnostics,
  };
}

function offlineStatus(
  checkedAt: string,
  diagnostics: MinecraftServerStatus["diagnostics"],
  stealth: boolean,
  error: string | null,
): MinecraftServerStatus {
  return {
    status: "offline",
    source: "ping",
    sleeping: false,
    stealth,
    checkedAt,
    latencyMs: null,
    version: { name: null, protocol: null },
    motd: null,
    players: { online: null, max: null, sample: [] },
    error,
    diagnostics,
  };
}
