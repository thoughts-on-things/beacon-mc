/**
 * The installed-servers library — the launcher's record of what the player has
 * installed and played.
 *
 * Written on a successful real launch (see `flow/launching.tsx`), read by the
 * Library, Downloads, and globe. Each entry stores install-time IDENTITY
 * (`loadoutId`, `beaconOrigin`, name/summary/loader/mcVersion, `lastPlayedAt`):
 * enough to re-launch the server and label it. Member-only access is authorized
 * at launch by the launcher's per-beacon session (see `beacon-session.ts`), so
 * no credential is stored on the entry. Every LIVE fact (players online,
 * capacity, map placement) is rendered from a directory match at render time and
 * is simply absent when the server isn't listed — never stored, never faked.
 *
 * Persistence mirrors `settings.ts`: hermetic `<app data>/library.json` via the
 * Rust `library_read`/`library_write` commands (wiped by "Remove all data"),
 * with a `localStorage` fallback for the dev preview. The store is a tiny
 * external store read via `useSyncExternalStore`, hydrated once on boot.
 */
import { useSyncExternalStore } from "react";

import { invoke } from "@tauri-apps/api/core";
import {
  parseClientMods,
  type ClientModEntry,
} from "@beacon/shared/client-pack";

import { isTauri } from "./tauri";

/** One installed (and playable-again) server in the player's library. */
export interface InstalledServer {
  /** The loadout id — the record key and the launch/manifest target. */
  loadoutId: string;
  /** The beacon web origin to re-launch from (where the manifest is fetched). */
  beaconOrigin: string;
  /** Display name (from the resolved client pack). */
  name: string;
  /** One-line summary, or null. */
  summary: string | null;
  /** Loader id (`fabric`/`quilt`/…), for the card chip. */
  loader: string;
  /** Minecraft version, for the card chip. */
  mcVersion: string;
  /** Epoch ms of the most recent successful launch — drives "Continue playing"
   *  and the Library sort. */
  lastPlayedAt: number;
  /** The pack content hash (`LaunchManifest.hash`) at the last launch. Compared
   *  against the beacon's live manifest to flag "Update available" — absent on
   *  pre-tracking entries (treated as "unknown", no badge) or when a beacon
   *  serves no hash. */
  installedHash?: string;
  /** Stable keys (`clientModKey`) of OPTIONAL mods the player has turned off for
   *  this server. Carried forward across launches; applied on the next launch.
   *  Absent / empty = the full pack installs. */
  disabledMods?: string[];
  /** Client-side mods the PLAYER added on top of the server's loadout (from the
   *  in-launcher Modrinth search). Full trust-validated `ClientModEntry`s so the
   *  launch engine can install them exactly like a pack mod. Merged into the
   *  fetched manifest at launch (the server's pack always wins on a slug clash),
   *  and never sent back to the beacon. Absent / empty = just the server pack. */
  extraMods?: ClientModEntry[];
  /** Per-mod version choices keyed by `clientModKey`. Missing = follow the
   *  global policy; `loadout` = keep the beacon snapshot; any other value is
   *  an exact provider version id. */
  modVersionOverrides?: Record<string, string>;
}

const STORAGE_KEY = "beacon.launcher.library.v1";

/* ── Pure helpers (unit-tested) ───────────────────────────────────────── */

/** True when two URLs share an origin (scheme + host + port), tolerant of
 *  trailing slashes and invalid input. Used to geo-match an installed server's
 *  `beaconOrigin` to a live directory pin's `publicUrl`. */
export function sameOrigin(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** Coerce stored/hand-edited JSON into a valid entry list, dropping anything
 *  malformed, so a stale payload can never break the UI. */
export function normalizeLibrary(raw: unknown): InstalledServer[] {
  if (!Array.isArray(raw)) return [];
  const out: InstalledServer[] = [];
  for (const item of raw) {
    const entry = normalizeEntry(item);
    if (entry) out.push(entry);
  }
  return out;
}

function normalizeEntry(raw: unknown): InstalledServer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.loadoutId !== "string" || !r.loadoutId) return null;
  if (typeof r.beaconOrigin !== "string" || !r.beaconOrigin) return null;
  const disabledMods = Array.isArray(r.disabledMods)
    ? r.disabledMods.filter((k): k is string => typeof k === "string" && k.length > 0)
    : undefined;
  // parseClientMods drops any malformed row, so a stale payload can't break the
  // UI (and a bad extra mod could never reach the trust-gated launch anyway).
  const extraMods =
    r.extraMods !== undefined ? parseClientMods(r.extraMods) : undefined;
  const modVersionOverrides = normalizeVersionOverrides(r.modVersionOverrides);
  return {
    loadoutId: r.loadoutId,
    beaconOrigin: r.beaconOrigin,
    name: typeof r.name === "string" && r.name.trim() ? r.name : "Server",
    summary: typeof r.summary === "string" ? r.summary : null,
    loader: typeof r.loader === "string" ? r.loader : "",
    mcVersion: typeof r.mcVersion === "string" ? r.mcVersion : "",
    lastPlayedAt: typeof r.lastPlayedAt === "number" && Number.isFinite(r.lastPlayedAt)
      ? r.lastPlayedAt
      : 0,
    ...(typeof r.installedHash === "string" && r.installedHash
      ? { installedHash: r.installedHash }
      : {}),
    ...(disabledMods && disabledMods.length ? { disabledMods } : {}),
    ...(extraMods && extraMods.length ? { extraMods } : {}),
    ...(Object.keys(modVersionOverrides).length ? { modVersionOverrides } : {}),
  };
}

function normalizeVersionOverrides(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw).slice(0, 500)) {
    if (!key || key.length > 200 || typeof value !== "string" || !value || value.length > 300) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** Insert or replace an entry by `loadoutId`. The incoming entry's
 *  `lastPlayedAt` wins (the caller stamps it). */
export function upsertEntry(
  entries: InstalledServer[],
  entry: InstalledServer,
): InstalledServer[] {
  const rest = entries.filter((e) => e.loadoutId !== entry.loadoutId);
  return [...rest, entry];
}

/** Drop an entry by `loadoutId`. */
export function removeEntry(
  entries: InstalledServer[],
  loadoutId: string,
): InstalledServer[] {
  return entries.filter((e) => e.loadoutId !== loadoutId);
}

/** Most-recently-played first (stable for equal timestamps). */
export function sortByRecent(entries: InstalledServer[]): InstalledServer[] {
  return [...entries].sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
}

/* ── The external store ───────────────────────────────────────────────── */

/** Browser-only fallback read (the dev preview has no Tauri). */
function loadLocal(): InstalledServer[] {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!stored) return [];
    return normalizeLibrary(JSON.parse(stored));
  } catch {
    return [];
  }
}

function persist(value: InstalledServer[]): void {
  if (isTauri()) {
    void invoke("library_write", { library: value });
    return;
  }
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Private mode / disabled storage: the library simply doesn't persist.
  }
}

let current: InstalledServer[] = isTauri() ? [] : loadLocal();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

// Hydrate from app-data once on boot (Tauri only); the UI re-renders when it
// lands. An empty library stands if the read fails or no file exists yet.
let hydrated = false;
async function hydrate(): Promise<void> {
  if (hydrated || !isTauri()) return;
  hydrated = true;
  try {
    const raw = await invoke<unknown>("library_read");
    if (raw != null) {
      current = normalizeLibrary(raw);
      notify();
    }
  } catch {
    // Keep the empty list; the next write will create the file.
  }
}
void hydrate();

/** Record a successful launch: upsert the server and stamp `lastPlayedAt` now.
 *  The player's per-server optional-mod opt-outs are owned by the sheet, not the
 *  launch, so carry the existing `disabledMods` forward unless the caller passes
 *  its own. Persists + notifies subscribers. */
export function recordLaunch(
  entry: Omit<InstalledServer, "lastPlayedAt">,
): void {
  const prior = current.find((e) => e.loadoutId === entry.loadoutId);
  const disabledMods = entry.disabledMods ?? prior?.disabledMods;
  // The player's per-server add-on mods are owned by the sheet, not the launch,
  // so carry the existing set forward unless the caller passes its own.
  const extraMods = entry.extraMods ?? prior?.extraMods;
  const modVersionOverrides = entry.modVersionOverrides ?? prior?.modVersionOverrides;
  current = upsertEntry(current, {
    ...entry,
    ...(disabledMods && disabledMods.length ? { disabledMods } : {}),
    ...(extraMods && extraMods.length ? { extraMods } : {}),
    ...(modVersionOverrides && Object.keys(modVersionOverrides).length
      ? { modVersionOverrides }
      : {}),
    lastPlayedAt: Date.now(),
  });
  persist(current);
  notify();
}

/** The player's opted-out optional mods for a server (stable `clientModKey`s),
 *  or an empty array when the server is unknown or has none. Non-reactive —
 *  read at launch time alongside the other launch knobs. */
export function getServerDisabledMods(loadoutId: string): string[] {
  return current.find((e) => e.loadoutId === loadoutId)?.disabledMods ?? [];
}

/** Set the player's opted-out optional mods for an already-installed server.
 *  No-op when no entry exists yet (toggles are reachable only from the per-server
 *  sheet, which always has one). Persists + notifies. */
export function setServerDisabledMods(loadoutId: string, keys: string[]): void {
  const entry = current.find((e) => e.loadoutId === loadoutId);
  if (!entry) return;
  const disabledMods = keys.filter((k, i) => k && keys.indexOf(k) === i);
  current = upsertEntry(current, { ...entry, disabledMods });
  persist(current);
  notify();
}

/** The player's add-on mods for a server (full `ClientModEntry`s), or an empty
 *  array when the server is unknown or has none. Non-reactive — read at launch
 *  time to merge into the manifest. */
export function getServerExtraMods(loadoutId: string): ClientModEntry[] {
  return current.find((e) => e.loadoutId === loadoutId)?.extraMods ?? [];
}

/** Replace the player's add-on mods for an already-installed server. No-op when
 *  no entry exists yet (add-ons are reachable only from the per-server sheet,
 *  which always has one). Persists + notifies. */
export function setServerExtraMods(loadoutId: string, mods: ClientModEntry[]): void {
  const entry = current.find((e) => e.loadoutId === loadoutId);
  if (!entry) return;
  current = upsertEntry(current, { ...entry, extraMods: mods });
  persist(current);
  notify();
}

export function getServerModVersionOverrides(loadoutId: string): Record<string, string> {
  return current.find((entry) => entry.loadoutId === loadoutId)?.modVersionOverrides ?? {};
}

/** Set or clear one per-mod version choice. `null` means inherit the global
 * policy, keeping the persisted record compact. */
export function setServerModVersionOverride(
  loadoutId: string,
  modKey: string,
  choice: string | null,
): void {
  const entry = current.find((candidate) => candidate.loadoutId === loadoutId);
  if (!entry || !modKey || modKey.length > 200) return;
  const next = { ...(entry.modVersionOverrides ?? {}) };
  if (!choice) delete next[modKey];
  else if (choice.length <= 300) next[modKey] = choice;
  current = upsertEntry(current, {
    ...entry,
    ...(Object.keys(next).length ? { modVersionOverrides: next } : { modVersionOverrides: undefined }),
  });
  persist(current);
  notify();
}

/** Forget an installed server (the on-disk instance is removed separately). */
export function forgetServer(loadoutId: string): void {
  current = removeEntry(current, loadoutId);
  persist(current);
  notify();
}

/** Reset to empty in memory (after a data wipe). Doesn't re-write the file, so
 *  the freshly-emptied data folder stays empty until the next launch. */
export function resetLibrary(): void {
  current = [];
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

// `current` only changes identity inside the mutators / hydrate, so the snapshot
// is referentially stable between renders.
function getSnapshot(): InstalledServer[] {
  return current;
}

const EMPTY: InstalledServer[] = [];

/** Reactive read of the installed-servers library, most-recent first. */
export function useLibrary(): InstalledServer[] {
  const entries = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);
  return sortByRecent(entries);
}
