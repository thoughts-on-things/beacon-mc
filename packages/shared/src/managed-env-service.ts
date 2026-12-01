// Managed env overrides: the source-of-truth for container env values
// that the admin UI controls. Lives in the `settings` table under a
// singleton key so reads and writes don't require a new schema.
//
// Mental model: `.env` (read by `docker compose up` at first boot) is
// the *seed*; this table is the *managed override layer*. When the
// admin bumps `MC_VERSION` via the UI, we don't rewrite `.env` (which
// admin-rpc can't reach anyway: only the `data/` and `backups/`
// directories are mounted). We persist the override here, then merge
// it onto the existing container's `Config.Env` at recreate time.
//
// The allowlist (`ALLOWED_ENV_KEYS` in `server-env-spec`) is the
// contract: only those env names can be managed from the UI. A key we
// don't recognise is rejected at the verb boundary by
// `validateEnvOverrides`, not silently merged: that keeps a stray UI
// bug from injecting arbitrary env into the container.

import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";
import {
  getLoaderByType,
  isKnownLoaderType,
  LOADER_VERSION_ENV_KEYS,
  loaderForVersionEnvKey,
  loaderVersionCompatibilityError,
} from "./server-loader.js";
import {
  FIELD_RANGES,
  isAllowedEnvKey,
  isEnforcedEnvKey,
  isProtectedEnvKey,
  isValidEnvKeyName,
  isWorldCreateEnvKey,
} from "./server-env-spec.js";
import { parseMinecraftReleaseVersion } from "./minecraft-version.js";
import {
  isBeaconInternalEnvKey,
  isValidJavaOverride,
  SERVER_JAVA_OVERRIDE_ENV_KEY,
} from "./java-runtime.js";
import { isValidBeaconWorldName } from "./world-name.js";

// The managed-env contract: which keys may be set, their numeric
// bounds: lives in `server-env-spec.js` (dependency-free so the web
// settings form can import it too). Re-exported here so existing
// `@beacon/shared/managed-env-service` importers keep working.
export {
  ALLOWED_ENV_KEYS,
  FIELD_RANGES,
  isAllowedEnvKey,
} from "./server-env-spec.js";
export type { ManagedEnvKey } from "./server-env-spec.js";

export type ManagedEnvDb = BetterSQLite3Database<typeof schema>;

const SETTINGS_KEY = "mc.managedEnv";

export function getManagedEnv(db: ManagedEnvDb): Record<string, string> {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, SETTINGS_KEY))
    .limit(1)
    .all()[0];
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.valueJson) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function setManagedEnv(
  db: ManagedEnvDb,
  next: Record<string, string>,
): void {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(next)) {
    if (v !== "") cleaned[k] = v;
  }
  const json = JSON.stringify(cleaned);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, SETTINGS_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, SETTINGS_KEY))
      .run();
  } else {
    db.insert(settings)
      .values({ key: SETTINGS_KEY, valueJson: json })
      .run();
  }
}

// ---- Applied-properties ledger ----
//
// The server.properties keys Beacon's declared env was managing at the last
// healthy apply (see server-properties.ts). Written by commitDesiredState
// alongside the managed-env cache; read by the next recreate to compute
// which properties need their vanilla default written back.

const APPLIED_PROPERTIES_KEY = "mc.appliedProperties";

export function getAppliedPropertiesLedger(db: ManagedEnvDb): string[] {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, APPLIED_PROPERTIES_KEY))
    .limit(1)
    .all()[0];
  if (!row) return [];
  try {
    const parsed: unknown = JSON.parse(row.valueJson);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

export function setAppliedPropertiesLedger(
  db: ManagedEnvDb,
  properties: string[],
): void {
  const json = JSON.stringify([...new Set(properties)].sort());
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, APPLIED_PROPERTIES_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, APPLIED_PROPERTIES_KEY))
      .run();
  } else {
    db.insert(settings)
      .values({ key: APPLIED_PROPERTIES_KEY, valueJson: json })
      .run();
  }
}

// Pure patch merge: applies a partial override patch to a managed-env
// map without touching the DB. Empty-string value deletes the key (so
// the UI can "revert to .env default" by submitting an empty value).
// Split out from `patchManagedEnv` so a caller can compute the
// post-patch env, act on it, and only persist later: the recreate
// handler builds the new container's env from this, then commits it
// with `setManagedEnv` once the container has booted healthy.
export function mergeManagedEnvPatch(
  current: Record<string, string>,
  patch: Record<string, string>,
): Record<string, string> {
  const merged = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === "") {
      delete merged[k];
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

// Apply a partial override patch and persist it. Empty-string value
// deletes the key (so the UI can "revert to .env default" by submitting
// an empty value).
export function patchManagedEnv(
  db: ManagedEnvDb,
  patch: Record<string, string>,
): Record<string, string> {
  const merged = mergeManagedEnvPatch(getManagedEnv(db), patch);
  setManagedEnv(db, merged);
  return merged;
}

// ---- Container env derivation (loadouts as the single source of truth) ----
//
// The recreate's container env is DERIVED from declared state, never merged
// onto the previous container's env:
//
//   base    = old container env MINUS every key in Beacon's managed namespace
//             (settings allowlist, world-generation keys, LEVEL /
//             MODRINTH_PROJECTS, enforced invariants, BEACON_* pseudo-keys)
//             and minus anything the last-applied cache still tracks (so a
//             raw-editor key removed from the loadout is dropped too)
//   derived = base + the resolved managed env
//
// Protected keys (EULA, RCON_*) are exempt from the strip: compose owns them
// and no settings path may write them, so they always carry forward — even if
// stale data ever lands them in the cache.
//
// This is what makes "clear a setting" and "switch to a loadout that doesn't
// declare a key" actually remove the env var. The old merge-onto-inherited-env
// approach (`mergeEnv(oldEnv, …)`) could never delete a key: cleared settings
// kept running their old values forever while the cache — and therefore every
// drift badge — reported them gone.
export function deriveContainerEnv(
  existing: string[],
  managed: Record<string, string>,
  previouslyManagedKeys: Iterable<string> = [],
): string[] {
  const previously = new Set<string>();
  for (const key of previouslyManagedKeys) previously.add(key.toUpperCase());

  const stripFromBase = (key: string): boolean => {
    if (isProtectedEnvKey(key)) return false;
    const upper = key.trim().toUpperCase();
    if (upper === "LEVEL" || upper === "MODRINTH_PROJECTS") return true;
    if (isEnforcedEnvKey(key)) return true;
    if (isWorldCreateEnvKey(upper)) return true;
    if (isAllowedEnvKey(upper)) return true;
    if (isBeaconInternalEnvKey(key)) return true;
    return previously.has(upper);
  };

  const map = new Map<string, string>();
  for (const entry of existing) {
    const idx = entry.indexOf("=");
    const key = idx < 0 ? entry : entry.slice(0, idx);
    const value = idx < 0 ? "" : entry.slice(idx + 1);
    if (stripFromBase(key)) continue;
    map.set(key, value);
  }
  for (const [key, value] of Object.entries(managed)) {
    // Protected keys are compose's, in both directions: exempt from the
    // strip above AND never written from the managed map. Without this,
    // stale data that ever landed a protected key in the cache (no write
    // path allows it today) would override compose's RCON config on every
    // recreate — and nothing evicts cache entries, so it would be forever.
    if (isProtectedEnvKey(key)) continue;
    map.set(key, value);
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`);
}

// The KEY of a `KEY=value` (or bare `KEY`) container env entry.
export function envEntryKey(entry: string): string {
  const eq = entry.indexOf("=");
  return eq < 0 ? entry : entry.slice(0, eq);
}

// Parses a container's `Config.Env` array into a plain object so callers
// can read individual values. Last-write-wins on duplicate keys.
export function envArrayToMap(
  env: readonly string[] | undefined,
): Record<string, string> {
  if (!env) return {};
  const out: Record<string, string> = {};
  for (const entry of env) {
    const idx = entry.indexOf("=");
    if (idx < 0) {
      out[entry] = "";
      continue;
    }
    out[entry.slice(0, idx)] = entry.slice(idx + 1);
  }
  return out;
}

// Computes the itzg `TYPE` a container will run *after* a managed-env
// patch applies: the input to loader-version validation. Resolution
// order: the patch wins (an empty value clears the override and reverts
// to the live container), then the current managed override, then the
// live container env. Returns undefined when no layer names a type.
export function resolveEffectiveType(
  patch: Record<string, string>,
  currentManaged: Record<string, string>,
  liveEnv: Record<string, string>,
): string | undefined {
  if (Object.prototype.hasOwnProperty.call(patch, "TYPE")) {
    // A non-empty patch value sets the type; an empty value clears the
    // override, so the live container's type is what the recreate runs.
    return patch.TYPE || liveEnv.TYPE || undefined;
  }
  return currentManaged.TYPE || liveEnv.TYPE || undefined;
}

export function resolveEffectiveVersion(
  patch: Record<string, string>,
  currentManaged: Record<string, string>,
  liveEnv: Record<string, string>,
): string | undefined {
  if (Object.prototype.hasOwnProperty.call(patch, "VERSION")) {
    return patch.VERSION || liveEnv.VERSION || undefined;
  }
  return currentManaged.VERSION || liveEnv.VERSION || undefined;
}

export type EnvValidationContext = {
  // The itzg `TYPE` the container will run *after* this patch applies.
  // Lets loader-version keys (FORGE_VERSION, …) be gated to their owning
  // loader even when the patch itself doesn't touch `TYPE`. The caller
  // derives it from patch ∪ managed env ∪ live container env.
  effectiveType?: string;
  // The Minecraft VERSION the container will run after this patch applies.
  // Used for loader builds whose version line is Minecraft-versioned
  // (NeoForge, and Forge values that explicitly include the MC release).
  effectiveVersion?: string;
};

export type EnvValidationResult =
  | { ok: true }
  | { ok: false; rejected: string[]; reason: string };

export function validateEnvOverrides(
  overrides: Record<string, string>,
  context: EnvValidationContext = {},
): EnvValidationResult {
  // 1. Keys must be syntactically valid env var names. The raw advanced
  //    editor lets admins type arbitrary keys, so a malformed name
  //    (spaces, leading digit) is caught here rather than reaching the
  //    container as junk env.
  const malformed = Object.keys(overrides).filter(
    (k) => !isValidEnvKeyName(k),
  );
  if (malformed.length > 0) {
    return {
      ok: false,
      rejected: malformed,
      reason: `invalid env var name(s): ${malformed.join(", ")}`,
    };
  }

  // 2. Protected keys may never be set from any settings path: they
  //    are the EULA flag and the RCON control plane admin-rpc depends
  //    on. Arbitrary non-protected keys are allowed: the raw editor is
  //    the escape hatch, so the allowlist is no longer a closed gate.
  const protectedKeys = Object.keys(overrides).filter(isProtectedEnvKey);
  if (protectedKeys.length > 0) {
    return {
      ok: false,
      rejected: protectedKeys,
      reason: `protected keys cannot be set from the settings UI: ${protectedKeys.join(
        ", ",
      )}`,
    };
  }

  // Enforced invariants are owned by Beacon and pinned at recreate time, not
  // user-set. Reject any attempt to override them so raw env can't quietly
  // disable access control or Minecraft identity verification.
  const enforcedKeys = Object.keys(overrides).filter(isEnforcedEnvKey);
  if (enforcedKeys.length > 0) {
    return {
      ok: false,
      rejected: enforcedKeys,
      reason: `Beacon-managed identity and access settings can't be changed here: ${enforcedKeys.join(
        ", ",
      )}`,
    };
  }

  // 3. `TYPE` must name a loader Beacon knows how to run. An empty value
  //    clears the override (reverts to the .env default) and is fine.
  const typeOverride = overrides.TYPE;
  if (
    typeOverride !== undefined &&
    typeOverride !== "" &&
    !isKnownLoaderType(typeOverride)
  ) {
    return {
      ok: false,
      rejected: ["TYPE"],
      reason: `unknown server type: ${typeOverride}`,
    };
  }

  // itzg env keys are upper-case by convention but the raw editor admits
  // any valid name, so the typed gates below resolve keys case-insensitively
  //: a lower-case `forge_version` must not dodge the loader-version check.
  const byUpperKey = new Map<string, string>(
    Object.entries(overrides).map(([k, v]) => [k.toUpperCase(), v]),
  );

  const versionOverride = byUpperKey.get("VERSION");
  if (
    versionOverride !== undefined &&
    versionOverride !== "" &&
    parseMinecraftReleaseVersion(versionOverride) === null
  ) {
    return {
      ok: false,
      rejected: ["VERSION"],
      reason: "VERSION must be an explicit Minecraft release like 1.21.4",
    };
  }

  const levelOverride = byUpperKey.get("LEVEL");
  if (
    levelOverride !== undefined &&
    levelOverride.trim() !== "" &&
    !isValidBeaconWorldName(levelOverride)
  ) {
    return {
      ok: false,
      rejected: ["LEVEL"],
      reason:
        "LEVEL must be a world name using lowercase letters, digits, _, or -",
    };
  }

  // The Java/image override (a Beacon-internal pseudo-key) must be a bare Java
  // major or a full image reference. itzg ignores unknown env, but a malformed
  // value here would silently fail to swap the runtime, so reject it early.
  const javaOverride = byUpperKey.get(SERVER_JAVA_OVERRIDE_ENV_KEY);
  if (
    javaOverride !== undefined &&
    javaOverride !== "" &&
    !isValidJavaOverride(javaOverride)
  ) {
    return {
      ok: false,
      rejected: [SERVER_JAVA_OVERRIDE_ENV_KEY],
      reason: `${SERVER_JAVA_OVERRIDE_ENV_KEY} must be a Java major version (e.g. 21) or a full image reference`,
    };
  }

  // 4. A loader-version key (FORGE_VERSION, …) may only be set when the
  //    effective loader is the one that owns it. The patch's own `TYPE`
  //    wins; otherwise fall back to the caller-supplied effective type.
  const effectiveType =
    typeOverride && typeOverride !== "" ? typeOverride : context.effectiveType;
  const effectiveVersion =
    versionOverride && versionOverride !== ""
      ? versionOverride
      : context.effectiveVersion;
  const effectiveLoader = effectiveType
    ? getLoaderByType(effectiveType)
    : undefined;
  for (const key of LOADER_VERSION_ENV_KEYS) {
    const value = byUpperKey.get(key);
    if (value === undefined || value === "") continue; // unset / cleared
    if (!effectiveLoader || effectiveLoader.versionEnvKey !== key) {
      const owner = loaderForVersionEnvKey(key);
      return {
        ok: false,
        rejected: [key],
        reason: `${key} can only be set when the server type is ${
          owner?.label ?? key
        }`,
      };
    }
    const compatibilityError = loaderVersionCompatibilityError({
      loader: effectiveLoader,
      mcVersion: effectiveVersion,
      loaderVersion: value,
    });
    if (compatibilityError) {
      return {
        ok: false,
        rejected: [key],
        reason: compatibilityError,
      };
    }
  }

  // 5. Integer-valued keys must parse and sit within their declared range.
  for (const [key, range] of Object.entries(FIELD_RANGES)) {
    const value = byUpperKey.get(key);
    if (value === undefined || value === "") continue; // unset / cleared
    const n = Number(value.trim());
    if (!Number.isInteger(n)) {
      return {
        ok: false,
        rejected: [key],
        reason: `${key} must be a whole number`,
      };
    }
    if (range.min !== undefined && n < range.min) {
      return {
        ok: false,
        rejected: [key],
        reason: `${key} must be at least ${range.min}`,
      };
    }
    if (range.max !== undefined && n > range.max) {
      return {
        ok: false,
        rejected: [key],
        reason: `${key} must be at most ${range.max}`,
      };
    }
  }

  return { ok: true };
}
