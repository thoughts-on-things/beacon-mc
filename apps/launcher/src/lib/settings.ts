/**
 * Persisted launcher settings.
 *
 * A tiny external store (read via `useSyncExternalStore`) so any screen can read
 * or update settings and stay in sync, without prop-drilling or a context
 * re-render cascade.
 *
 * Persistence is hermetic: in the packaged app, settings live in
 * `<app data>/settings.json` (via the Rust `settings_read`/`settings_write`
 * commands) alongside everything else the launcher installs, so deleting that
 * one folder removes all state. The dev preview has no Tauri, so it falls back
 * to `localStorage`. The public API stays synchronous: `current` is hydrated
 * once on boot and updated in place.
 */
import { useSyncExternalStore } from "react";

import { invoke } from "@tauri-apps/api/core";

import { isTauri } from "./tauri";

export type JavaRuntime = "bundled" | "system";
export type ModUpdatePolicy = "compatible" | "latest" | "loadout";

export interface LauncherSettings {
  /** Bundled = a managed JRE the launcher downloads; system = the user's own. */
  javaRuntime: JavaRuntime;
  /** Heap allocated to the game, in gigabytes. */
  memoryGb: number;
  /** Carry Minecraft's own options (video, audio, controls) across servers —
   *  newest `options.txt` wins at launch time (see Rust `game_options.rs`). */
  syncGameOptions: boolean;
  /** Extra JVM arguments, as the player typed them (parsed with `parseJvmArgs`
   *  at launch). Empty by default. Advanced: a bad flag can stop the game from
   *  starting, so it's surfaced as such. */
  jvmArgs: string;
  /** Initial game window size, or null to let the client pick its own. Both
   *  dimensions are kept together so a half-set size never reaches the game. */
  windowSize: { width: number; height: number } | null;
  /** How unpinned mod versions are selected. `compatible` repairs only stale
   *  files, `latest` follows the newest stable compatible build, and `loadout`
   *  leaves the beacon's exact snapshots untouched. */
  modUpdatePolicy: ModUpdatePolicy;
}

export const MEMORY_MIN_GB = 2;
export const MEMORY_MAX_GB = 16;

/** Window-size bounds: small enough to fit a modest laptop, large enough for a
 *  6K display, so a typo can't ask for a 1px or 200000px window. */
export const WINDOW_MIN_PX = 320;
export const WINDOW_MAX_PX = 7680;

export const DEFAULT_SETTINGS: LauncherSettings = {
  javaRuntime: "bundled",
  memoryGb: 6,
  syncGameOptions: true,
  jvmArgs: "",
  windowSize: null,
  modUpdatePolicy: "compatible",
};

const STORAGE_KEY = "beacon.launcher.settings.v1";

/** Clamp a heap size to the supported range; non-finite falls back to default.
 *  Exported for unit tests. */
export function clampMemory(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.memoryGb;
  return Math.min(MEMORY_MAX_GB, Math.max(MEMORY_MIN_GB, Math.round(value)));
}

/** Coerce a stored/typed window size to a valid `{width,height}` (both clamped
 *  to the supported range) or null when it's absent or malformed. Exported for
 *  unit tests. */
export function normalizeWindowSize(
  raw: unknown,
): { width: number; height: number } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as { width?: unknown; height?: unknown };
  if (!Number.isFinite(r.width) || !Number.isFinite(r.height)) return null;
  const clamp = (n: number) =>
    Math.min(WINDOW_MAX_PX, Math.max(WINDOW_MIN_PX, Math.round(n)));
  return { width: clamp(r.width as number), height: clamp(r.height as number) };
}

/** Coerce arbitrary stored/patched data into a valid settings object, so a
 *  stale or hand-edited payload can never put the UI in a bad state. Exported
 *  for unit tests. */
export function normalizeSettings(
  raw: Partial<LauncherSettings> | null | undefined,
): LauncherSettings {
  const runtime: JavaRuntime = raw?.javaRuntime === "system" ? "system" : "bundled";
  const modUpdatePolicy: ModUpdatePolicy =
    raw?.modUpdatePolicy === "latest" || raw?.modUpdatePolicy === "loadout"
      ? raw.modUpdatePolicy
      : "compatible";
  return {
    javaRuntime: runtime,
    memoryGb: clampMemory(raw?.memoryGb ?? DEFAULT_SETTINGS.memoryGb),
    // Default ON: only an explicit opt-out stays per-server.
    syncGameOptions: raw?.syncGameOptions !== false,
    jvmArgs: typeof raw?.jvmArgs === "string" ? raw.jvmArgs : "",
    windowSize: normalizeWindowSize(raw?.windowSize),
    modUpdatePolicy,
  };
}

/**
 * Tokenize a raw JVM-args string into argv the spawner can pass through. Splits
 * on whitespace but honours single/double quotes — including quotes that open
 * mid-token — so a value with spaces (`-Dpath="/a b/c"`) survives as one
 * argument. Whitespace-only gaps produce no tokens. Pure; exported for tests.
 */
export function parseJvmArgs(raw: string): string[] {
  const out: string[] = [];
  let token = "";
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
      inToken = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) out.push(token);
      token = "";
      inToken = false;
    } else {
      token += ch;
      inToken = true;
    }
  }
  if (inToken) out.push(token);
  return out;
}

/** Browser-only fallback read (the dev preview has no Tauri). */
function loadLocal(): LauncherSettings {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!stored) return DEFAULT_SETTINGS;
    return normalizeSettings(JSON.parse(stored) as Partial<LauncherSettings>);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function persist(value: LauncherSettings): void {
  if (isTauri()) {
    void invoke("settings_write", { settings: value });
    return;
  }
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Private mode / disabled storage: settings simply don't persist.
  }
}

let current: LauncherSettings = isTauri() ? DEFAULT_SETTINGS : loadLocal();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

// Hydrate from app-data once on boot (Tauri only); the UI re-renders when it
// lands. Defaults stand if the read fails or no file exists yet.
let hydrated = false;
async function hydrate(): Promise<void> {
  if (hydrated || !isTauri()) return;
  hydrated = true;
  try {
    const raw = await invoke<Partial<LauncherSettings> | null>("settings_read");
    if (raw != null) {
      current = normalizeSettings(raw);
      notify();
    }
  } catch {
    // Keep defaults; the next write will create the file.
  }
}
void hydrate();

/** Merge a partial update, normalize, persist, and notify subscribers. */
export function updateSettings(patch: Partial<LauncherSettings>): void {
  current = normalizeSettings({ ...current, ...patch });
  persist(current);
  notify();
}

/** Reset to defaults in memory (after a data wipe). Doesn't re-write the file,
 *  so the freshly-emptied data folder stays empty until the next change. */
export function resetSettingsToDefaults(): void {
  current = DEFAULT_SETTINGS;
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  notify();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

// `current` only changes identity inside `updateSettings` / `hydrate` / reset,
// so the snapshot is referentially stable between renders.
function getSnapshot(): LauncherSettings {
  return current;
}

/** Reactive read of the persisted settings. */
export function useSettings(): LauncherSettings {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_SETTINGS);
}

/** One-shot, non-reactive read — for work that must take its knobs once and
 *  not restart when a setting (or the async boot hydration) changes, like an
 *  in-flight launch. */
export function getSettings(): LauncherSettings {
  return current;
}

/**
 * Finder-style path abbreviation: keep the leading root and the final folder,
 * eliding the middle so a long path reads cleanly in a narrow field.
 * `~/Library/Application Support/Beacon` -> `~/Library/…/Beacon`.
 */
export function shortPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= 3) return path;
  return `${parts[0]}/${parts[1]}/…/${parts[parts.length - 1]}`;
}
