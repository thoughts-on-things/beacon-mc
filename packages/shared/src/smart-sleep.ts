import { compareMinecraftReleaseVersions } from "./minecraft-version.js";
import { loaderSupports, resolveActiveLoader } from "./server-loader.js";

export const SMART_SLEEP_ENV_KEY = "PAUSE_WHEN_EMPTY_SECONDS";
export const SMART_SLEEP_DEFAULT_SECONDS = 60;
export const SMART_SLEEP_MAX_SECONDS = 86_400;
const WATCHDOG_ORIGINAL_ENV_KEY = "AUTOPAUSE_BEACON_MAX_TICK_TIME_ORIGINAL";
const WATCHDOG_UNSET = "__BEACON_UNSET__";

export type SmartSleepMode = "disabled" | "native" | "legacy";

/**
 * One product setting backs both implementations:
 *
 * - Minecraft 1.21.2+ uses Mojang's native empty-server pause.
 * - Older/unknown versions use itzg's process-level autopause.
 * - zero explicitly disables both.
 */
export function smartSleepSeconds(
  env: Readonly<Record<string, string | undefined>>,
): number {
  const raw = env[SMART_SLEEP_ENV_KEY]?.trim();
  if (!raw) return SMART_SLEEP_DEFAULT_SECONDS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return SMART_SLEEP_DEFAULT_SECONDS;
  }
  return Math.min(parsed, SMART_SLEEP_MAX_SECONDS);
}

export function smartSleepMode(
  mcVersion: string | null | undefined,
  seconds: number,
): SmartSleepMode {
  if (seconds <= 0) return "disabled";
  const nativeComparison = compareMinecraftReleaseVersions(
    mcVersion ?? "",
    "1.21.2",
  );
  return nativeComparison !== null && nativeComparison >= 0
    ? "native"
    : "legacy";
}

/**
 * The mode a server with this env sleeps in. Only the itzg runtime has the
 * autopause wrapper, and Beacon only infers Mojang's native pause there, so
 * any other runtime (Pumpkin) is "disabled" whatever the setting says.
 */
export function smartSleepModeOf(
  env: Readonly<Record<string, string | undefined>>,
): SmartSleepMode {
  if (!loaderSupports(resolveActiveLoader(env), "smartSleep")) return "disabled";
  return smartSleepMode(env.VERSION, smartSleepSeconds(env));
}

/**
 * Whether a live value is one `applySmartSleepRuntimeEnv` stamps on every
 * recreate when nothing declares the key. Removing it changes nothing, since
 * the next recreate puts it back, so it is neither drift nor a planned change.
 */
export function isSmartSleepStampedEnv(
  key: string,
  liveEnv: Readonly<Record<string, string | undefined>>,
): boolean {
  if (key === SMART_SLEEP_ENV_KEY) {
    return liveEnv[key] === String(SMART_SLEEP_DEFAULT_SECONDS);
  }
  return (
    key === "MAX_TICK_TIME" &&
    liveEnv[key] === "-1" &&
    liveEnv[WATCHDOG_ORIGINAL_ENV_KEY] !== undefined
  );
}

/**
 * Stamp the itzg runtime knobs that implement Beacon's legacy fallback.
 * This runs at the recreate chokepoint so a loadout/version switch cannot
 * inherit stale autopause timing. Native and disabled releases do not start
 * the fallback daemon; `.skip-pause` remains a defense-in-depth marker for an
 * already-running daemon during transitions.
 */
export function applySmartSleepRuntimeEnv(
  entries: readonly string[],
  declaredEnv?: Readonly<Record<string, string | undefined>>,
): string[] {
  const map = new Map<string, string>();
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    map.set(eq < 0 ? entry : entry.slice(0, eq), eq < 0 ? "" : entry.slice(eq + 1));
  }

  const record = Object.fromEntries(map.entries());
  const seconds = smartSleepSeconds(record);
  const mode = smartSleepModeOf(record);

  // Materialise the common default so Minecraft and the fallback always agree.
  map.set(SMART_SLEEP_ENV_KEY, String(seconds));
  map.set("ENABLE_AUTOPAUSE", mode === "legacy" ? "TRUE" : "FALSE");
  map.set("AUTOPAUSE_TIMEOUT_EST", String(Math.max(1, seconds)));
  map.set("AUTOPAUSE_TIMEOUT_INIT", String(Math.max(1, seconds)));
  // Status-list knocks wake legacy Java briefly. A short knock lease plus a
  // low-cost two-second player-count check lets it settle again promptly.
  map.set("AUTOPAUSE_TIMEOUT_KN", "5");
  map.set("AUTOPAUSE_PERIOD", "2");
  // Docker Compose normally exposes the game port on eth0. Preserve an
  // explicit advanced override for hosts whose container networking differs.
  if (!map.get("AUTOPAUSE_KNOCK_INTERFACE")?.trim()) {
    map.set("AUTOPAUSE_KNOCK_INTERFACE", "eth0");
  }

  // A process-level SIGSTOP looks like one very long tick to old watchdogs.
  // Remember the declared/original value in the container, force safety only
  // for legacy mode, and restore it exactly when a version switch returns to
  // native/disabled mode.
  const hasDeclaredWatchdog = declaredEnv
    ? Object.hasOwn(declaredEnv, "MAX_TICK_TIME")
    : false;
  if (mode === "legacy") {
    if (hasDeclaredWatchdog) {
      map.set(
        WATCHDOG_ORIGINAL_ENV_KEY,
        declaredEnv?.MAX_TICK_TIME ?? WATCHDOG_UNSET,
      );
    } else if (!map.has(WATCHDOG_ORIGINAL_ENV_KEY)) {
      map.set(
        WATCHDOG_ORIGINAL_ENV_KEY,
        map.get("MAX_TICK_TIME") ?? WATCHDOG_UNSET,
      );
    }
    map.set("MAX_TICK_TIME", "-1");
  } else if (map.has(WATCHDOG_ORIGINAL_ENV_KEY)) {
    const original = hasDeclaredWatchdog
      ? declaredEnv?.MAX_TICK_TIME
      : map.get(WATCHDOG_ORIGINAL_ENV_KEY);
    if (original && original !== WATCHDOG_UNSET) {
      map.set("MAX_TICK_TIME", original);
    } else {
      map.delete("MAX_TICK_TIME");
    }
    map.delete(WATCHDOG_ORIGINAL_ENV_KEY);
  }

  return [...map.entries()].map(([key, value]) => `${key}=${value}`);
}
