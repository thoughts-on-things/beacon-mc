// Pure loadouts logic: types, validation, drift detection, and the
// env-merge that activation hands to lifecycle.recreate.
//
// This file is intentionally drizzle-free so client components (the
// library page row, the drift banner) can compute drift from the same
// source of truth the server does — without pulling better-sqlite3 into
// the browser bundle. The db-touching helpers (CRUD + active pointer)
// live in `loadouts-service.ts` next door and re-export everything here
// so server callers can keep importing from one module.

import { z } from "zod";

import {
  clientModEntrySchema,
  computeClientPackHash,
  isClientPackLoader,
  type ClientModEntry,
} from "./client-pack.js";
import { isBeaconInternalEnvKey } from "./java-runtime.js";
import {
  loadoutModConfigSchema,
  modConfigEqual,
  sanitizeLoadoutModConfig,
  type LoadoutModConfig,
} from "./mod-config.js";
import {
  isAllowedEnvKey,
  isEnforcedEnvKey,
  isProtectedEnvKey,
  isValidEnvKeyName,
  isWorldCreateEnvKey,
} from "./server-env-spec.js";
import {
  SERVER_MODS_ENV_KEYS,
  parseServerModsSelection,
  selectionFromEnv,
  serializeServerModsEnv,
  serializeServerModsSelection,
} from "./server-mods-service.js";
import { isSmartSleepStampedEnv } from "./smart-sleep.js";
import { isValidBeaconWorldName } from "./world-name.js";

// Mirrors worlds-service's DEFAULT_LEVEL_NAME. Inlined because that
// module imports drizzle, and we want this file usable from a client
// bundle. Keep in sync if the default ever changes.
const DEFAULT_LEVEL_NAME = "world";

function isWorldOwnedKey(upperKey: string): boolean {
  return isWorldCreateEnvKey(upperKey);
}

// Stored shape on disk. Stricter validators live on the verb boundary
// (length caps, env-key allowlists); this is the persistence schema, so
// it stays permissive enough to round-trip an admin-edited row.
export const loadoutSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  description: z.string().max(500).nullable(),
  worldName: z.string().min(1).max(48),
  // Managed env overrides *excluding* LEVEL and MODRINTH_PROJECTS.
  // Stored as a plain object so a raw-editor user can round-trip any
  // key the settings form admits.
  env: z.record(z.string(), z.string()),
  // Canonical server-mod selection string; empty string = no mods.
  // Tokens are `[provider:]slug[:versionId]` — bare tokens are Modrinth,
  // so pre-multi-provider rows are already canonical. The verb layer
  // re-runs `serializeServerModsSelection` before saving so this is
  // always normalized at rest; env application splits it into the
  // per-provider buckets (MODRINTH_PROJECTS / CURSEFORGE_FILES).
  modsEnv: z.string().max(4000),
  // Operator-authored per-mod config: the settings Beacon writes into each
  // mod's own config file(s) on recreate (see mod-config.ts). Default [] so
  // rows saved before this feature round-trip cleanly.
  modConfig: loadoutModConfigSchema,
  // ---- Client pack (the mods players install to join this loadout) ----
  // Derived from the loadout's server mods + operator-added client-only
  // extras, resolved + snapshotted so `web` builds the player `.mrpack`
  // without ever touching Modrinth. All optional with defaults so rows
  // saved before this feature round-trip cleanly.
  clientMods: z.array(clientModEntrySchema).default([]),
  // The client-side loader the pack targets when it differs from the server
  // loader. Empty = derive from the server `TYPE` (a Fabric server serves a
  // Fabric pack). Set when the server has no client equivalent but still
  // needs a modded client — a Paper server running the Simple Voice Chat
  // plugin serves a Fabric pack so players get the matching client mod.
  // Stored permissively (a stale value reads as "" via isClientPackLoader);
  // the verb boundary constrains it to CLIENT_PACK_LOADERS.
  clientLoader: z.string().max(20).default(""),
  // The loader build the pack pins (e.g. fabric 0.16.9); a `.mrpack`
  // dependency the loadout's env doesn't otherwise carry.
  clientLoaderVersion: z.string().max(40).default(""),
  // When true, the pack is reachable at the public `/i/<id>` install link.
  shared: z.boolean().default(false),
  // Launcher-visible name/summary; null falls back to the loadout name.
  clientPackName: z.string().max(80).nullable().default(null),
  clientPackSummary: z.string().max(300).nullable().default(null),
  // Content digest of the pack, recomputed on every save. Identifies a
  // stale download without the old monotonic-version machinery.
  clientPackHash: z.string().default(""),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  createdByUserId: z.string().nullable(),
});
export type Loadout = z.infer<typeof loadoutSchema>;

export const loadoutListSchema = z.array(loadoutSchema);

export type SaveLoadoutInput = {
  // Absent for create; present id updates the matching row.
  id?: string;
  name: string;
  description: string | null;
  worldName: string;
  env: Record<string, string>;
  modsEnv: string;
  createdByUserId: string | null;
  // Client pack fields. Each is optional: omitted means "leave unchanged"
  // on update (carried forward in saveLoadout) and "default" on create.
  // Only the loadout editor's client-mods section sends them; every other
  // save path (rename, env edit, copy, saveCurrent) leaves them undefined
  // so the existing pack survives.
  clientMods?: ClientModEntry[];
  clientLoader?: string;
  clientLoaderVersion?: string;
  shared?: boolean;
  clientPackName?: string | null;
  clientPackSummary?: string | null;
  // Per-mod config. Optional like the client-pack fields: omitted means "leave
  // unchanged" on update (carried forward in saveLoadout) and [] on create.
  modConfig?: LoadoutModConfig;
};

// Build the storable Loadout from an input, validating env keys + mod
// payload along the way. Throws on a malformed env key, a protected key,
// LEVEL/MODRINTH_PROJECTS in the env (they belong elsewhere in the
// loadout shape), or an unparseable mods string.
export function buildLoadout(
  input: SaveLoadoutInput,
  options: { id: string; createdAt: number; now: number },
): Loadout {
  const name = input.name.trim();
  if (!name) throw new Error("loadout name is required");
  if (name.length > 80) {
    throw new Error("loadout name must be 80 characters or fewer");
  }

  const description = input.description?.trim()
    ? input.description.trim()
    : null;
  if (description && description.length > 500) {
    throw new Error("loadout description must be 500 characters or fewer");
  }

  const env: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(input.env)) {
    const key = rawKey.trim();
    if (!key) continue;
    if (!isValidEnvKeyName(key)) {
      throw new Error(`invalid env var name: '${key}'`);
    }
    if (isProtectedEnvKey(key)) {
      throw new Error(`protected env key cannot live in a loadout: ${key}`);
    }
    if (isEnforcedEnvKey(key)) continue;
    const upper = key.toUpperCase();
    if (upper === "LEVEL" || MOD_BUCKET_KEYS.has(upper)) {
      throw new Error(
        `${upper} belongs to the loadout's worldName/modsEnv, not its env map`,
      );
    }
    if (isWorldOwnedKey(upper)) {
      throw new Error(
        `${upper} is a world-generation setting owned by the loadout's world, not its env map`,
      );
    }
    if (typeof value !== "string") continue;
    if (value === "") continue; // empty = "unset"; don't persist clutter
    env[key] = value;
  }

  const selection = parseServerModsSelection(input.modsEnv);
  const modsEnv = serializeServerModsSelection(selection);
  const worldName = input.worldName.trim();
  if (!isValidBeaconWorldName(worldName)) {
    throw new Error(
      "loadout worldName must use lowercase letters, digits, _, or -",
    );
  }

  // Client pack. The caller has already resolved carry-forward (see
  // saveLoadout), so a missing field here means "no pack" / default. The
  // hash is keyed on content (loader/version/mods), never on `updatedAt`.
  const clientMods = input.clientMods ?? [];
  // Normalize the client-loader override: a recognised loader id or "".
  const clientLoaderRaw = (input.clientLoader ?? "").trim().toLowerCase();
  const clientLoader = isClientPackLoader(clientLoaderRaw) ? clientLoaderRaw : "";
  const clientLoaderVersion = (input.clientLoaderVersion ?? "").trim();
  const clientPackName = input.clientPackName?.trim()
    ? input.clientPackName.trim()
    : null;
  const clientPackSummary = input.clientPackSummary?.trim()
    ? input.clientPackSummary.trim()
    : null;
  const clientPackHash = computeClientPackHash({
    type: env.TYPE ?? "",
    mcVersion: env.VERSION ?? "",
    loader: clientLoader,
    loaderVersion: clientLoaderVersion,
    mods: clientMods,
  });

  // Normalize + path-validate the per-mod config (throws on a traversal path).
  const modConfig = sanitizeLoadoutModConfig(input.modConfig);

  return {
    id: options.id,
    name,
    description,
    worldName,
    env,
    modsEnv,
    modConfig,
    clientMods,
    clientLoader,
    clientLoaderVersion,
    shared: input.shared ?? false,
    clientPackName,
    clientPackSummary,
    clientPackHash,
    createdAt: options.createdAt,
    updatedAt: options.now,
    createdByUserId: input.createdByUserId,
  };
}

// ---- Drift ----
//
// The "current state" a loadout is compared against. Callers gather the
// pieces (managed env, MODRINTH_PROJECTS, active world name) from their
// usual sources and pass them in; this function stays pure so it can be
// unit-tested without a db and shared between server + client renders.

export type LoadoutCurrentState = {
  managedEnv: Record<string, string>;
  modsEnv: string;
  worldName: string;
  // The last-applied per-mod config snapshot (mc.appliedLoadout.modConfig).
  // modConfig materializes as files the container env can't reflect, so the
  // only honest baseline is what the last recreate wrote. Optional: callers
  // that can't see it (the legacy-backfill adoption in decideActiveLoadout,
  // which matches on server env/world/mods only) omit it, and the drift calc
  // then leaves modConfig out of the comparison entirely.
  appliedModConfig?: LoadoutModConfig;
};

export type LoadoutDrift = {
  // True iff none of the comparisons below report a change.
  inSync: boolean;
  worldChanged: boolean;
  modsChanged: boolean;
  // Keys present in either side that disagree. Excludes LEVEL +
  // MODRINTH_PROJECTS because those are reported via the dedicated
  // flags above.
  envChangedKeys: string[];
  // The declared per-mod config differs from the last-applied snapshot.
  // Always false when the caller didn't supply `appliedModConfig`.
  modConfigChanged: boolean;
};

// Strip MODRINTH_PROJECTS and the world-owned generation keys (LEVEL, SEED,
// world type, …) so env-only comparison reflects the loadout's env field
// directly, not the derived/world-owned keys. Empty-string and missing are
// treated identically (matches mergeManagedEnvPatch).
function normalizeManagedEnv(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    const upper = k.toUpperCase();
    if (MOD_BUCKET_KEYS.has(upper)) continue;
    if (isWorldOwnedKey(upper)) continue;
    if (isEnforcedEnvKey(k)) continue;
    if (v === "") continue;
    out[k] = v;
  }
  return out;
}

export function computeLoadoutDrift(
  loadout: Loadout,
  current: LoadoutCurrentState,
): LoadoutDrift {
  const worldChanged = loadout.worldName !== current.worldName;

  const canonicalCurrentMods = serializeServerModsSelection(
    parseServerModsSelection(current.modsEnv),
  );
  const modsChanged = loadout.modsEnv !== canonicalCurrentMods;

  const a = normalizeManagedEnv(loadout.env);
  const b = normalizeManagedEnv(current.managedEnv);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const envChangedKeys: string[] = [];
  for (const key of keys) {
    if ((a[key] ?? "") !== (b[key] ?? "")) envChangedKeys.push(key);
  }
  envChangedKeys.sort();

  // modConfig lives in files, not the container env, so it's compared against
  // the last-applied snapshot rather than the live env — mirroring the
  // recreate's own no-op gate (operations-executor). Skipped when the caller
  // can't supply the snapshot.
  const modConfigChanged =
    current.appliedModConfig !== undefined &&
    !modConfigEqual(loadout.modConfig, current.appliedModConfig);

  return {
    inSync:
      !worldChanged &&
      !modsChanged &&
      envChangedKeys.length === 0 &&
      !modConfigChanged,
    worldChanged,
    modsChanged,
    envChangedKeys,
    modConfigChanged,
  };
}

// ---- Out-of-band container drift ----
//
// `computeLoadoutDrift` compares the loadout against the LAST-APPLIED cache
// (mc.managedEnv) — the terraform "plan" (declared vs applied). It is blind
// to the running container being changed out of band: e.g. a
// `docker compose up` recreating the minecraft container from `.env`, which
// reverts every applied value while the cache still matches the loadout
// ("Active · In sync" over a server running something else entirely).
//
// This detector closes that gap, SYMMETRICALLY:
//   - for every key Beacon has applied (the cache), report where the live
//     container disagrees;
//   - for every live container key in Beacon's managed namespace that the
//     cache does NOT declare, report the stowaway (an out-of-band recreate
//     can introduce values, not just change them; the next apply removes
//     them under full derivation, so the operator should see them coming).
// Beacon-internal pseudo-keys (BEACON_*) never reach the container and
// protected/enforced keys are pinned elsewhere, so they're skipped.
// MODRINTH_PROJECTS is compared canonicalised.

export type OutOfBandEnvDrift = {
  key: string;
  /** The value Beacon last applied ("" = Beacon doesn't declare the key). */
  applied: string;
  /** What the live container actually runs ("" = key absent). */
  live: string;
};

function isComparableManagedKey(key: string): boolean {
  if (isBeaconInternalEnvKey(key)) return false;
  if (isProtectedEnvKey(key)) return false;
  if (isEnforcedEnvKey(key)) return false;
  return true;
}

// The namespace Beacon owns end-to-end: every key the apply derives — and
// therefore removes from the container when no declared state re-supplies
// it. Image/OS env (PATH, JAVA_HOME, itzg internals) is not Beacon's to
// police, so it never counts.
function isManagedNamespaceKey(upper: string): boolean {
  return (
    upper === "LEVEL" ||
    MOD_BUCKET_KEYS.has(upper) ||
    isWorldOwnedKey(upper) ||
    isAllowedEnvKey(upper)
  );
}

// The per-provider env keys a selection materializes as. Any of them in
// an env map is loadout-owned mod state, never plain managed env.
const MOD_BUCKET_KEYS: ReadonlySet<string> = new Set(
  Object.values(SERVER_MODS_ENV_KEYS).map((k) => k.toUpperCase()),
);

function isModBucketKey(key: string): boolean {
  return MOD_BUCKET_KEYS.has(key.toUpperCase());
}

// Canonical mod-list form, order-insensitive: the same mod set is the same
// server regardless of list order. Works for a selection string and for
// either provider's env-bucket value (both are token lists; the compare
// is symmetric so the bare-token provider default doesn't matter).
const canonModsEnv = (v: string) =>
  serializeServerModsSelection(parseServerModsSelection(v))
    .split(",")
    .filter(Boolean)
    .sort()
    .join(",");

// An unset container LEVEL means itzg's default world — same world as an
// explicit "world".
const normLevel = (v: string) => v.trim() || DEFAULT_LEVEL_NAME;

export function computeOutOfBandEnvDrift(
  lastApplied: Record<string, string>,
  liveContainerEnv: Record<string, string>,
): OutOfBandEnvDrift[] {
  // No baseline, no drift: before the first apply ever commits, the
  // last-applied cache is empty. A fresh install's compose-provided env is
  // not "out of band" — nothing recreated anything — so stay quiet instead
  // of reporting the entire .env as stowaways.
  if (Object.keys(lastApplied).length === 0) return [];
  const drift: OutOfBandEnvDrift[] = [];
  const compared = new Set<string>();
  for (const [key, applied] of Object.entries(lastApplied)) {
    if (applied === "") continue;
    if (!isComparableManagedKey(key)) continue;
    compared.add(key.toUpperCase());
    const live = liveContainerEnv[key] ?? "";
    if (isModBucketKey(key)) {
      if (canonModsEnv(applied) !== canonModsEnv(live)) {
        drift.push({ key, applied, live });
      }
      continue;
    }
    if (key.toUpperCase() === "LEVEL") {
      if (normLevel(applied) !== normLevel(live)) {
        drift.push({ key, applied, live });
      }
      continue;
    }
    if (applied !== live) drift.push({ key, applied, live });
  }
  // The reverse direction: live values in the managed namespace the cache
  // never applied. Only catalog-recognised keys count — image/OS env (PATH,
  // JAVA_HOME, itzg internals) is not Beacon's to police.
  for (const [key, live] of Object.entries(liveContainerEnv)) {
    if (live === "") continue;
    if (compared.has(key.toUpperCase())) continue;
    if (!isComparableManagedKey(key)) continue;
    const upper = key.toUpperCase();
    if (!isManagedNamespaceKey(upper)) continue;
    if (upper === "LEVEL" && live.trim() === DEFAULT_LEVEL_NAME) continue;
    if (isSmartSleepStampedEnv(key, liveContainerEnv)) continue;
    drift.push({ key, applied: "", live });
  }
  drift.sort((a, b) => a.key.localeCompare(b.key));
  return drift;
}

// ---- The apply plan (terraform `plan` for the active loadout) ----
//
// What `lifecycle.recreate` would change if the active loadout were applied
// right now: the same derivation the recreate runs (the loadout as a replace
// base over the cache), diffed against the live container env. One code path
// computes the plan, the apply, and therefore the drift badges — they cannot
// disagree.

export type ApplyPlanEntry = {
  key: string;
  /** What the live container runs ("" = unset). */
  from: string;
  /** What applying the loadout would set ("" = removed). */
  to: string;
  action: "set" | "change" | "remove";
};

export function computeApplyPlan(
  loadout: Pick<Loadout, "env" | "worldName" | "modsEnv" | "modConfig">,
  currentManagedEnv: Record<string, string>,
  liveContainerEnv: Record<string, string>,
  // The last-applied per-mod config snapshot. modConfig isn't in the
  // container env, so it can't be diffed against `liveContainerEnv` — when
  // supplied and it differs, the plan gains a synthetic entry so a
  // config-only edit still reads as "changes to apply" (the recreate rewrites
  // the files). Omitted ⇒ modConfig is left out of the plan.
  appliedModConfig?: LoadoutModConfig,
): ApplyPlanEntry[] {
  const patch = loadoutActivationPatch(loadout, currentManagedEnv);
  const entries: ApplyPlanEntry[] = [];
  for (const [key, to] of Object.entries(patch)) {
    if (isBeaconInternalEnvKey(key)) continue;
    const from = liveContainerEnv[key] ?? "";
    if (key.toUpperCase() === "LEVEL") {
      if (normLevel(from) === normLevel(to)) continue;
    } else if (isModBucketKey(key)) {
      if (canonModsEnv(from) === canonModsEnv(to)) continue;
    } else if (from === to) {
      continue;
    }
    if (to === "" && from === "") continue;
    entries.push({
      key,
      from,
      to,
      action: to === "" ? "remove" : from === "" ? "set" : "change",
    });
  }
  // Stowaways: live managed-namespace keys neither the cache nor the loadout
  // tracks (e.g. compose-seeded values on a container Beacon never applied).
  // The apply's `deriveContainerEnv` strips them from the inherited base, so
  // the plan must list the removal too — otherwise it shows "no changes" for
  // a recreate that does change the container.
  const planned = new Set(Object.keys(patch).map((k) => k.toUpperCase()));
  for (const [key, live] of Object.entries(liveContainerEnv)) {
    if (live === "") continue;
    const upper = key.toUpperCase();
    if (planned.has(upper)) continue;
    if (!isComparableManagedKey(key)) continue;
    if (!isManagedNamespaceKey(upper)) continue;
    if (isSmartSleepStampedEnv(key, liveContainerEnv)) continue;
    entries.push({ key, from: live, to: "", action: "remove" });
  }
  if (
    appliedModConfig !== undefined &&
    !modConfigEqual(loadout.modConfig, appliedModConfig)
  ) {
    entries.push({
      key: "mod config",
      from: "applied",
      to: "updated",
      action: "change",
    });
  }
  entries.sort((a, b) => a.key.localeCompare(b.key));
  return entries;
}

// ---- Activation ----
//
// The env patch a loadout activation applies on recreate. The merge
// follows the same rules as the rest of the managed-env stack: each key
// in the patch overrides the prior managed env on recreate; empty
// values delete keys. Returns a flat patch the recreate handler can
// hand to `lifecycle.recreate` as `envOverrides`.
//
// Inputs the patch carries:
//   - Every key in `loadout.env` (the curated managed-env subset).
//   - LEVEL = loadout.worldName (mirrors worlds.activate).
//   - The per-provider mod buckets (MODRINTH_PROJECTS, CURSEFORGE_FILES)
//     split from loadout.modsEnv (mirrors mods.apply). Every bucket is
//     always written — an empty one clears the prior loadout's value.
//
// Keys present in the *current* managed env but missing from the
// loadout's env map are explicitly cleared (empty value) so the loadout
// is a *replace*, not a merge: this matches the user-visible "swap" model.
// Protected keys (EULA, RCON_*) and LEVEL/the mod buckets (handled
// above) are filtered so the patch never tries to clear them.
export function loadoutActivationPatch(
  // Only the env + world + mods are needed to build the activation patch,
  // so a synthetic activation payload doesn't have to carry the client pack.
  loadout: Pick<Loadout, "env" | "worldName" | "modsEnv">,
  currentManagedEnv: Record<string, string>,
): Record<string, string> {
  const patch: Record<string, string> = {};

  // Clear every prior managed key that the loadout doesn't repopulate,
  // so two activations don't accumulate state from each other. World-owned
  // generation keys are cleared too: they only matter during the recreate
  // that first generates a world, and the staged-world overlay re-supplies
  // them for exactly that recreate (it is spread over this patch). Letting
  // them linger in managed env is how world A's SEED/GENERATOR_SETTINGS
  // leaked into world C's first generation.
  for (const key of Object.keys(currentManagedEnv)) {
    const upper = key.toUpperCase();
    if (MOD_BUCKET_KEYS.has(upper)) continue;
    if (isProtectedEnvKey(key)) continue;
    if (isEnforcedEnvKey(key)) continue;
    if (!(key in loadout.env)) patch[key] = "";
  }

  // Apply the loadout's curated env. Skip world-owned and enforced keys
  // defensively — `buildLoadout` strips them, but an older loadout row
  // might still carry one.
  for (const [key, value] of Object.entries(loadout.env)) {
    if (isProtectedEnvKey(key)) continue;
    if (isWorldOwnedKey(key.toUpperCase())) continue;
    if (isEnforcedEnvKey(key)) continue;
    patch[key] = value;
  }

  patch.LEVEL = loadout.worldName;
  Object.assign(
    patch,
    serializeServerModsEnv(parseServerModsSelection(loadout.modsEnv)),
  );

  return patch;
}

// ---- Recreate derivation (loadouts as the source of truth) ----
//
// The terraform inversion (see docs/LOADOUTS_SOURCE_OF_TRUTH.md): the active
// loadout is the server's *desired state*, and `lifecycle.recreate` reconciles
// the container to it. Every edit (server config / mods / world) is a partial
// env `delta`; this pure function folds that delta back into the active loadout
// (write-through) AND derives the full env patch the recreate applies (the
// loadout as a *replace* base, via `loadoutActivationPatch`). The recreate
// handler persists the returned `loadoutUpdate` only after a healthy boot, so a
// failed apply leaves the loadout, pointer, and managed-env cache untouched.

// The loadout fields recreate cares about (env + world + mods); the client
// pack rides along untouched (carried forward on save).
export type LoadoutEnvFields = Pick<Loadout, "env" | "worldName" | "modsEnv">;

export type RecreateEnvResolution = {
  // The patch the recreate applies onto the live managed env. Derived from the
  // loadout (full replace) with the world-owned overlay layered on, or the
  // delta verbatim when there's no active loadout (transitional fallback).
  effectivePatch: Record<string, string>;
  // The loadout's owned fields after folding the delta, or null when there's
  // no active loadout OR nothing the loadout owns changed (so the caller skips
  // a redundant write). Persisted by the caller AFTER a healthy boot.
  loadoutUpdate: LoadoutEnvFields | null;
};

// Order-insensitive equality of two env maps. Also the recreate handler's
// no-op gate (desired vs live container env).
export function shallowEqualEnv(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((k) => a[k] === b[k]);
}

export function resolveRecreateEnv(
  active: LoadoutEnvFields | null,
  delta: Record<string, string>,
  currentManagedEnv: Record<string, string>,
): RecreateEnvResolution {
  // Transitional fallback: with no active loadout the recreate keeps its
  // legacy behaviour — apply the delta directly against managed env.
  if (!active) {
    return { effectivePatch: { ...delta }, loadoutUpdate: null };
  }

  // Fold the delta into a copy of the loadout's owned fields. World-owned
  // generation keys (SEED/LEVEL_TYPE/…) are NOT loadout-owned: they ride the
  // container as a one-time overlay (staged-world generation) but never live in
  // the loadout. LEVEL → worldName; the mod-bucket keys fold into modsEnv
  // per provider (a MODRINTH_PROJECTS delta replaces the Modrinth bucket
  // and leaves any CurseForge entries alone, and vice versa).
  const env: Record<string, string> = { ...active.env };
  let worldName = active.worldName;
  const modBuckets = serializeServerModsEnv(
    parseServerModsSelection(active.modsEnv),
  );
  let modsChanged = false;
  const worldOverlay: Record<string, string> = {};

  for (const [rawKey, value] of Object.entries(delta)) {
    const upper = rawKey.toUpperCase();
    if (upper === "LEVEL") {
      const next = value.trim();
      if (next) worldName = next;
      continue;
    }
    if (MOD_BUCKET_KEYS.has(upper)) {
      modBuckets[upper] = value;
      modsChanged = true;
      continue;
    }
    if (isWorldOwnedKey(upper)) {
      worldOverlay[rawKey] = value;
      continue;
    }
    // Protected (EULA/RCON_*) + enforced (whitelist/online-mode) keys are
    // Beacon-owned, never stored in a loadout; applyEnforcedEnv re-pins the
    // enforced ones over the final patch at the recreate boundary.
    if (isProtectedEnvKey(rawKey) || isEnforcedEnvKey(rawKey)) continue;
    if (value === "") delete env[rawKey];
    else env[rawKey] = value;
  }

  // Reassemble the selection string from the (possibly delta-patched)
  // buckets. Untouched buckets round-trip, so a Modrinth-only delta can't
  // drop CurseForge entries or vice versa.
  const modsEnv = modsChanged
    ? serializeServerModsSelection(selectionFromEnv(modBuckets))
    : active.modsEnv;

  const loadoutChanged =
    worldName !== active.worldName ||
    modsEnv !== active.modsEnv ||
    !shallowEqualEnv(env, active.env);

  // The replace base: the loadout is the full desired managed env (clears live
  // keys it doesn't declare), with the one-time world overlay layered on top.
  const effectivePatch = {
    ...loadoutActivationPatch({ env, worldName, modsEnv }, currentManagedEnv),
    ...worldOverlay,
  };

  return {
    effectivePatch,
    loadoutUpdate: loadoutChanged ? { env, worldName, modsEnv } : null,
  };
}

// Convenience: snapshot the live state into a Loadout-shaped object the
// "save current as a new loadout" flow can serialise. The caller still
// goes through `saveLoadout` to persist + validate.
export type CaptureCurrentInput = {
  name: string;
  description: string | null;
  managedEnv: Record<string, string>;
  modsEnv: string;
  worldName: string;
};

export function captureCurrentAsLoadoutInput(
  input: CaptureCurrentInput,
  createdByUserId: string | null,
): SaveLoadoutInput {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.managedEnv)) {
    const upper = k.toUpperCase();
    if (upper === "MODRINTH_PROJECTS") continue;
    // World-owned generation keys (LEVEL, SEED, world type, …) belong to the
    // captured world, not the loadout's env bundle.
    if (isWorldOwnedKey(upper)) continue;
    // Enforced invariants (whitelist) are Beacon-owned — never bundle them.
    if (isEnforcedEnvKey(k)) continue;
    // Protected keys (EULA, RCON_*) are part of the control plane and would be
    // rejected by buildLoadout. Capturing from the *live container* env (not
    // just the managed-override layer) surfaces them, so strip here — a captured
    // loadout must mirror what buildLoadout accepts.
    if (isProtectedEnvKey(k)) continue;
    if (v === "") continue;
    env[k] = v;
  }
  const worldName = input.worldName.trim() || DEFAULT_LEVEL_NAME;
  return {
    name: input.name,
    description: input.description,
    worldName,
    env,
    modsEnv: input.modsEnv,
    createdByUserId,
  };
}

// ---- Loadout completeness (the required pins) ----
//
// Under full container-env derivation (deriveContainerEnv), an undeclared
// key is genuinely absent from the container — so a loadout that doesn't pin
// TYPE/VERSION would boot itzg's defaults instead of inheriting whatever the
// container last ran. A loadout must fully describe a bootable server: the
// editor materialises both pins on save, `loadouts.activate` refuses to
// switch to an unpinned loadout, and the recreate handler self-heals the
// active loadout by adopting the live values (logged, written through).
export const REQUIRED_LOADOUT_PINS = ["TYPE", "VERSION"] as const;
export type RequiredLoadoutPin = (typeof REQUIRED_LOADOUT_PINS)[number];

export function missingLoadoutPins(
  loadout: Pick<Loadout, "env">,
): RequiredLoadoutPin[] {
  return REQUIRED_LOADOUT_PINS.filter(
    (pin) => !(loadout.env[pin] ?? "").trim(),
  );
}

// ---- Active-loadout invariant ("always exactly one") ----
//
// The source-of-truth model (see docs/LOADOUTS_SOURCE_OF_TRUTH.md) treats the
// active loadout as the server's desired state, so a configured beacon must
// ALWAYS have exactly one active loadout. This pure decision is the foundation:
// given the saved loadouts, the current pointer, and a snapshot of live state to
// seed from, it says whether the pointer is already valid, an existing loadout
// should be adopted, or a default must be created. `ensureActiveLoadout`
// (loadouts-service) applies it against the db.
export type EnsureActiveDecision =
  | { kind: "keep"; id: string }
  | { kind: "activate"; id: string }
  | { kind: "create"; input: SaveLoadoutInput };

export function decideActiveLoadout(
  loadouts: Loadout[],
  activeId: string | null,
  seed: CaptureCurrentInput,
  createdByUserId: string | null = null,
): EnsureActiveDecision {
  // The pointer already names a real loadout — nothing to do.
  if (activeId && loadouts.some((l) => l.id === activeId)) {
    return { kind: "keep", id: activeId };
  }
  // No pointer, or it points at a deleted loadout. Adopt a saved loadout ONLY
  // when it matches the live state — the adopted loadout becomes the replace
  // base for the very next edit, so adopting by recency could silently flip
  // the server to an old experiment's loader/version/world on a MOTD edit
  // (the pointer-less case is exactly the legacy-install backfill, where
  // saved rows are unactivated snapshots from older Beacon versions).
  const current: LoadoutCurrentState = {
    managedEnv: seed.managedEnv,
    modsEnv: seed.modsEnv,
    worldName: seed.worldName,
  };
  const matching = loadouts.filter(
    (l) => computeLoadoutDrift(l, current).inSync,
  );
  if (matching.length > 0) {
    const newest = matching.reduce((a, b) =>
      b.updatedAt > a.updatedAt ? b : a,
    );
    return { kind: "activate", id: newest.id };
  }
  // Nothing matches what's running: capture the live state as the active
  // loadout instead, leaving the saved ones intact as alternates.
  return { kind: "create", input: captureCurrentAsLoadoutInput(seed, createdByUserId) };
}
