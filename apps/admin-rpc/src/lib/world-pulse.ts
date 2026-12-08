import type { WorldPulse } from "@beacon/shared/server-pulse";
import {
  DEFAULT_LOADER_ID,
  getLoaderById,
  loaderSupports,
  type ServerLoader,
} from "@beacon/shared/server-loader";
import { gameServer, type CommandRunner } from "./server/index.js";
import { readTps } from "./server/tick-metrics.js";
import { stripFormattingCodes } from "./server/vanilla-control.js";
import { getLiveLoader } from "./live-container-env.js";
import { isSmartSleepActive } from "./smart-sleep.js";

// `time query daytime` and `time query gametime` both reply "The time is N".
export function parseTimeQuery(raw: string): number | null {
  const match = stripFormattingCodes(raw).match(/-?\d+/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

export function gameTimeTicksToDays(ticks: number | null): number | null {
  if (ticks == null) return null;
  return Math.max(0, Math.floor(ticks / 24_000));
}

const CACHE_TTL_MS = 5_000;
let cached: { value: WorldPulse; expiresAt: number } | null = null;
let inflight: Promise<WorldPulse> | null = null;

// Samples world health through the server console: tick rate plus the
// in-game clock. The no-arg form is cached + in-flight-deduped so concurrent
// web polls (and multiple open dashboards) collapse onto one sample instead
// of each firing three serial commands. Passing an explicit `run` (only
// tests do) bypasses the cache; tests also pass an explicit `loader`.
export async function getWorldPulse(
  run?: CommandRunner,
  loader?: ServerLoader,
): Promise<WorldPulse> {
  if (run) {
    return computeWorldPulse(
      run,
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
        tpsSupported: loaderSupports(live, "tickMetrics"),
        loaderLabel: live.label,
        tps: null,
        dayTime: null,
        dayNumber: null,
        error: null,
      };
    }
    return computeWorldPulse(gameServer().console.run, live);
  })().finally(() => {
    inflight = null;
  });
  const value = await inflight;
  cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

// `available: false` (every metric null) when the server is unreachable
//: callers render an explicit "unavailable" state rather than inventing
// numbers. `tps` is only asked of loaders with the `tickMetrics`
// capability; the rest report `tpsSupported: false` while the vanilla
// `time query` clock still samples.
async function computeWorldPulse(
  run: CommandRunner,
  loader: ServerLoader,
): Promise<WorldPulse> {
  const checkedAt = new Date().toISOString();
  const tpsSupported = loaderSupports(loader, "tickMetrics");
  // The clock is read off `time query` replies; a console that doesn't answer
  // (Pumpkin) has no clock to report, and typing the queries would only
  // spam its log.
  const clockSupported = loaderSupports(loader, "commandReplies");
  try {
    const tps = tpsSupported ? await readTps(run) : null;
    const dayTimeRaw = clockSupported ? await run("time query daytime") : "";
    const gameTimeRaw = clockSupported ? await run("time query gametime") : "";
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
