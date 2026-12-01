// Spec for the managed container env: which keys the admin UI may set and the
// numeric bounds on the integer-valued ones.
//
// The allowlist and field ranges are now *derived from the settings catalog*
// (`server-settings-catalog.ts`, most of which is generated from upstream
// docs). This module stays the stable public entry point — managed-env-service
// and the web form import from here — and adds the protected-key rules and
// env-name validation the catalog doesn't cover.
//
// Deliberately dependency-free (no drizzle, no db, no react). Keep it that way:
// a node import here would pull better-sqlite3 into the web bundle.

export {
  ALLOWED_ENV_KEYS,
  FIELD_RANGES,
  MINECRAFT_HEAP_ENV_KEYS,
  SERVER_SETTINGS,
  SETTING_CATEGORIES,
  WORLD_CREATE_ENV_KEYS,
  isSettingAvailableFor,
  isWorldCreateEnvKey,
  settingUnavailableNote,
  settingsByCategory,
} from "./server-settings-catalog.js";
export type {
  ManagedEnvKey,
  ServerSettingDescriptor,
  SettingCategoryId,
  FieldKind,
} from "./server-settings-catalog.js";

import {
  ALLOWED_ENV_KEYS,
  isWorldCreateEnvKey,
  type ManagedEnvKey,
} from "./server-settings-catalog.js";
import { isBeaconInternalEnvKey } from "./java-runtime.js";

const ALLOWED_ENV_KEY_SET: ReadonlySet<string> = new Set(ALLOWED_ENV_KEYS);

// Same case rule as every sibling predicate (trim + uppercase): a lowercase
// curated key must route to its curated handling, not dodge it as a "raw"
// variable.
export function isAllowedEnvKey(name: string): name is ManagedEnvKey {
  return ALLOWED_ENV_KEY_SET.has(name.trim().toUpperCase());
}

// Env keys no settings path may ever set: not the curated forms, not the raw
// advanced editor, not the loader switch. `EULA` is a legal acceptance flag;
// the RCON keys are the channel admin-rpc uses to reach the server, so
// changing them from the UI would sever the control plane.
// `validateEnvOverrides` hard-rejects these.
export const PROTECTED_ENV_KEYS = [
  "EULA",
  "ENABLE_RCON",
  "RCON_PASSWORD",
  "RCON_PORT",
  // The CurseForge distribution key is a compose-owned secret (itzg needs
  // it to download CURSEFORGE_FILES); no settings path may read or write
  // it.
  "CF_API_KEY",
] as const;

export function isProtectedEnvKey(name: string): boolean {
  return (PROTECTED_ENV_KEYS as readonly string[]).includes(
    name.trim().toUpperCase(),
  );
}

// Env keys Beacon owns as fixed invariants: forced to these values on every
// container recreate (see the recreate handler), never settable from any UI
// path, and never stored in a loadout (buildLoadout/capture/activation all skip
// enforced keys). Two categories, same machinery:
//   - Identity/access (security): the whitelist is Beacon's access-control
//     backbone, and online-mode keeps verified Microsoft/Minecraft identities
//     meaningful. If either toggles off, the login model can be bypassed by
//     spoofing names.
//   - Mod hygiene: REMOVE_OLD_MODS makes itzg wipe previously-downloaded jars
//     before re-downloading the declared MODRINTH_PROJECTS set, so the live
//     mods directory always reconciles to the loadout's mod set (removing a mod
//     actually removes its jar; a loader switch drops the old loader's jars).
//     Pinned globally rather than set per-op so it's the steady state for every
//     recreate, and it stays out of loadout env (it's a directive, not config).
export const ENFORCED_ENV: Readonly<Record<string, string>> = {
  ONLINE_MODE: "TRUE",
  ENABLE_WHITELIST: "TRUE",
  ENFORCE_WHITELIST: "TRUE",
  REMOVE_OLD_MODS: "TRUE",
};

const ENFORCED_ENV_KEYS = Object.keys(ENFORCED_ENV);

export function isEnforcedEnvKey(name: string): boolean {
  return ENFORCED_ENV_KEYS.includes(name.trim().toUpperCase());
}

// Stamps the enforced invariants onto an env map, overriding whatever was
// there. Called at the recreate boundary so stale managed overrides (e.g.
// `ONLINE_MODE=FALSE` or `ENABLE_WHITELIST=FALSE`) are healed back to the
// invariant.
export function applyEnforcedEnv(
  env: Record<string, string>,
): Record<string, string> {
  return { ...env, ...ENFORCED_ENV };
}

// A syntactically valid environment variable name. The raw editor lets admins
// type arbitrary keys, so the name itself must be checked.
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isValidEnvKeyName(name: string): boolean {
  return ENV_KEY_RE.test(name);
}

// ---------------------------------------------------------------------------
// Ownership taxonomy: who owns an env key
// ---------------------------------------------------------------------------
//
// Every settings surface used to re-encode this split with its own ad-hoc
// checks (protected list here, enforced list there, world-create set in the
// UI, hidden-key sets per form). This classifier is the one answer to "who
// owns this key", derived from the same underlying lists:
//
//   beacon-protected  EULA + the RCON control plane. Compose-owned; no
//                     settings path may ever write them.
//   beacon-enforced   Invariants pinned on every recreate (whitelist,
//                     online-mode, mod hygiene). Never user-set, never stored
//                     in a loadout.
//   beacon-internal   BEACON_* pseudo-keys. Ride the managed-env machinery
//                     but are interpreted by Beacon and stripped from the
//                     container env.
//   world             World-generation keys (LEVEL, SEED, LEVEL_TYPE, …).
//                     Owned by the world record; ride recreates only as the
//                     staged-generation overlay.
//   loadout           The curated settings allowlist + the server-mod
//                     buckets (MODRINTH_PROJECTS, CURSEFORGE_FILES) —
//                     the loadout's declared server definition.
//   unknown           Not recognised. Admitted only through the raw advanced
//                     editor, tracked via the last-applied cache.
export type EnvKeyScope =
  | "beacon-protected"
  | "beacon-enforced"
  | "beacon-internal"
  | "world"
  | "loadout"
  | "unknown";

export function classifyEnvKey(name: string): EnvKeyScope {
  if (isProtectedEnvKey(name)) return "beacon-protected";
  if (isEnforcedEnvKey(name)) return "beacon-enforced";
  const upper = name.trim().toUpperCase();
  if (isWorldCreateEnvKey(upper)) return "world";
  // Server-mod buckets (SERVER_MODS_ENV_KEYS; literals to avoid a module
  // cycle). The custom bucket is BEACON_-prefixed but is loadout state.
  if (
    upper === "MODRINTH_PROJECTS" ||
    upper === "CURSEFORGE_FILES" ||
    upper === "BEACON_CUSTOM_MODS"
  ) {
    return "loadout";
  }
  // The allowlist check runs before the BEACON_ prefix: an allowlisted
  // pseudo-key (BEACON_JAVA_VERSION) is curated loadout state with a form
  // field, even though the recreate strips it from the container env.
  if (ALLOWED_ENV_KEY_SET.has(upper)) return "loadout";
  if (isBeaconInternalEnvKey(name)) return "beacon-internal";
  return "unknown";
}
