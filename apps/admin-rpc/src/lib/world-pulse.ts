import type { WorldPulse, WorldPulseTps } from "@beacon/shared/server-pulse";
import {
  DEFAULT_LOADER_ID,
  getLoaderById,
  type ServerLoader,
} from "@beacon/shared/server-loader";
import { rconExecOrUnavailable } from "./rcon.js";
import { getLiveLoader } from "./live-container-env.js";
import { isSmartSleepActive } from "./smart-sleep.js";

// Strip Minecraft's legacy §-prefixed formatting codes (e.g. §a, §6, §r)
// that Paper embeds in RCON command replies.
function stripFormatting(raw: string): string {
  return raw.replace(/§./g, "");
}

// Paper's `tps` reply is "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0"
// (older Paper) or "...5s, 1m, 5m, 15m: 20.0, 20.0, 20.0, 20.0" (1.21+).
// Values may carry a `*` prefix when the sample is capped and §-color
// codes. We take the numbers after the final colon: 3 values map to
// 1m/5m/15m, 4 values drop the leading 5s sample.
export function parseTps(raw: string): WorldPulseTps | null {
  const clean = stripFormatting(raw);
  const colon = clean.lastIndexOf(":");
  const tail = colon === -1 ? clean : clean.slice(colon + 1);
  const nums = (tail.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (nums.length === 4) {
    return { m1: nums[1]!, m5: nums[2]!, m15: nums[3]! };
  }
  if (nums.length === 3) {
    return { m1: nums[0]!, m5: nums[1]!, m15: nums[2]! };
  }
  return null;
}

// `time query daytime` and `time query gametime` both reply "The time is N".
export function parseTimeQuery(raw: string): number | null {
  const match = stripFormatting(raw).match(/-?\d+/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

export function gameTimeTicksToDays(ticks: number | null): number | null {
  if (ticks == null) return null;
  return Math.max(0, Math.floor(ticks / 24_000));
}

type RconExec = (command: string) => Promise<string>;

const CACHE_TTL_MS = 5_000;
let cached: { value: WorldPulse; expiresAt: number } | null = null;
let inflight: Promise<WorldPulse> | null = null;

// Samples world health over RCON: tick rate plus the in-game clock. The
// no-arg form is cached + in-flight-deduped so concurrent web polls (and
// multiple open dashboards) collapse onto one RCON round-trip instead of
// each firing three serial commands. Passing an explicit `exec`: only
// tests do: bypasses the cache; tests also pass an explicit `loader`.
export async function getWorldPulse(
  exec?: RconExec,
  loader?: ServerLoader,
): Promise<WorldPulse> {
  if (exec) {
    return computeWorldPulse(
      exec,
      loader ?? getLoaderById(DEFAULT_LOADER_ID)!,
    );
  }

  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.value;
  if (inflight) return inflight;

  inflight = (async () => {
    const live = loader ?? (await getLiveLoader());
    if (isSmartSleepActive()) {
      return {
        checkedAt: new Date().toISOString(),
        available: false,
        sleeping: true,
        tpsSupported: live.kind === "plugin",
        loaderLabel: live.label,
        tps: null,
        dayTime: null,
        dayNumber: null,
        error: null,
      };
    }
    return computeWorldPulse(rconExecOrUnavailable, live);
  })().finally(() => {
    inflight = null;
  });
  const value = await inflight;
  cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

// `available: false` (every metric null) when the server is unreachable
//: callers render an explicit "unavailable" state rather than inventing
// numbers. `tps` is a Paper(Bukkit-API) RCON extension, so it is only
// queried on plugin loaders; vanilla and mod loaders report
// `tpsSupported: false` while the vanilla `time query` clock still
// samples. `exec` and `loader` are injectable for tests.
async function computeWorldPulse(
  exec: RconExec,
  loader: ServerLoader,
): Promise<WorldPulse> {
  const checkedAt = new Date().toISOString();
  const tpsSupported = loader.kind === "plugin";
  try {
    const tps = tpsSupported ? parseTps(await exec("tps")) : null;
    const dayTimeRaw = await exec("time query daytime");
    const gameTimeRaw = await exec("time query gametime");
    return {
      checkedAt,
      available: true,
      sleeping: false,
      tpsSupported,
      loaderLabel: loader.label,
      tps,
      dayTime: parseTimeQuery(dayTimeRaw),
      dayNumber: gameTimeTicksToDays(parseTimeQuery(gameTimeRaw)),
      error: null,
    };
  } catch (err) {
    return {
      checkedAt,
      available: false,
      sleeping: false,
      tpsSupported,
      loaderLabel: loader.label,
      tps: null,
      dayTime: null,
      dayNumber: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
