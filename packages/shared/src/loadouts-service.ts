// Db-touching loadouts service. Pure types + validation + drift logic
// live in `./loadouts.js` so they can be imported from client code; this
// module wraps them with the `loadouts` table reads and writes (one row
// per loadout — see app-schema). The active pointer stays a settings row:
//
//   `mc.activeLoadoutId`  string id of the active loadout, or absent when
//                         none has ever been configured.
//
// Legacy installs stored the whole list as a JSON array in `settings`
// (`mc.loadouts`); `settings-data-migration.ts` moves those rows into the
// table at admin-rpc boot (per-row salvage + quarantine), so this module
// only ever sees table rows.

import { asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import { loadouts, settings } from "./db/index.js";
import * as schema from "./db/index.js";
import { computeClientPackHash, parseClientMods } from "./client-pack.js";
import { loadoutModConfigSchema } from "./mod-config.js";
import {
  buildLoadout,
  decideActiveLoadout,
  loadoutSchema,
  type CaptureCurrentInput,
  type Loadout,
  type SaveLoadoutInput,
} from "./loadouts.js";

// Re-export the pure surface so existing server callers can keep
// importing from `@beacon/shared/loadouts-service`.
export {
  buildLoadout,
  captureCurrentAsLoadoutInput,
  computeLoadoutDrift,
  decideActiveLoadout,
  loadoutActivationPatch,
  loadoutSchema,
  missingLoadoutPins,
  REQUIRED_LOADOUT_PINS,
  resolveRecreateEnv,
  shallowEqualEnv,
  type CaptureCurrentInput,
  type EnsureActiveDecision,
  type Loadout,
  type LoadoutCurrentState,
  type LoadoutDrift,
  type LoadoutEnvFields,
  type RecreateEnvResolution,
  type RequiredLoadoutPin,
  type SaveLoadoutInput,
} from "./loadouts.js";

export type LoadoutsDb = BetterSQLite3Database<typeof schema>;

const ACTIVE_LOADOUT_KEY = "mc.activeLoadoutId";

// ---- Row mapping ----

type LoadoutRow = typeof loadouts.$inferSelect;

function parseEnvJson(json: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function parseModConfigJson(json: string): Loadout["modConfig"] {
  try {
    const parsed = loadoutModConfigSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function rowToLoadout(row: LoadoutRow): Loadout {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    worldName: row.worldName,
    env: parseEnvJson(row.envJson),
    modsEnv: row.modsEnv,
    modConfig: parseModConfigJson(row.modConfigJson),
    clientMods: parseClientMods(row.clientModsJson),
    clientLoader: row.clientLoader,
    clientLoaderVersion: row.clientLoaderVersion,
    shared: row.shared,
    clientPackName: row.clientPackName,
    clientPackSummary: row.clientPackSummary,
    clientPackHash: row.clientPackHash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdByUserId: row.createdByUserId,
  };
}

function loadoutToRow(loadout: Loadout): LoadoutRow {
  return {
    id: loadout.id,
    name: loadout.name,
    description: loadout.description,
    worldName: loadout.worldName,
    envJson: JSON.stringify(loadout.env),
    modsEnv: loadout.modsEnv,
    modConfigJson: JSON.stringify(loadout.modConfig),
    clientModsJson: JSON.stringify(loadout.clientMods),
    clientLoader: loadout.clientLoader,
    clientLoaderVersion: loadout.clientLoaderVersion,
    shared: loadout.shared,
    clientPackName: loadout.clientPackName,
    clientPackSummary: loadout.clientPackSummary,
    clientPackHash: loadout.clientPackHash,
    createdAt: loadout.createdAt,
    updatedAt: loadout.updatedAt,
    createdByUserId: loadout.createdByUserId,
  };
}

// ---- Persistence ----

export function getLoadouts(db: LoadoutsDb): Loadout[] {
  return db
    .select()
    .from(loadouts)
    .orderBy(asc(loadouts.createdAt), asc(loadouts.id))
    .all()
    .map(rowToLoadout);
}

export function getLoadout(db: LoadoutsDb, id: string): Loadout | null {
  const row = db
    .select()
    .from(loadouts)
    .where(eq(loadouts.id, id))
    .limit(1)
    .all()[0];
  return row ? rowToLoadout(row) : null;
}

// Insert-or-replace a single loadout row. Internal: every caller goes
// through saveLoadout/copyLoadout so validation always runs first.
export function upsertLoadoutRow(db: LoadoutsDb, loadout: Loadout): void {
  const row = loadoutToRow(loadout);
  db.insert(loadouts)
    .values(row)
    .onConflictDoUpdate({ target: loadouts.id, set: row })
    .run();
}

export function getActiveLoadoutId(db: LoadoutsDb): string | null {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, ACTIVE_LOADOUT_KEY))
    .limit(1)
    .all()[0];
  if (!row) return null;
  try {
    const parsed: unknown = JSON.parse(row.valueJson);
    if (typeof parsed === "string" && parsed.length > 0) return parsed;
    // Pre-table installs briefly wrote `{ id }` objects; the data migration
    // normalizes them, but tolerate the shape on read too.
    if (parsed && typeof parsed === "object" && "id" in parsed) {
      const id = (parsed as { id?: unknown }).id;
      return typeof id === "string" && id.length > 0 ? id : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function setActiveLoadoutId(
  db: LoadoutsDb,
  id: string | null,
): void {
  const json = JSON.stringify(id ?? null);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, ACTIVE_LOADOUT_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, ACTIVE_LOADOUT_KEY))
      .run();
  } else {
    db
      .insert(settings)
      .values({ key: ACTIVE_LOADOUT_KEY, valueJson: json })
      .run();
  }
}

// ---- Applied-loadout snapshot ----
//
// The loadout AS IT WAS when the server last applied it (written by the
// recreate's post-boot commit). Player-facing surfaces for the ACTIVE
// loadout (home Play, /api/play, the manifest + .mrpack routes) serve this
// snapshot instead of the live row, so a saved-but-unapplied edit never
// hands a player a pack the running server can't match (wrong version →
// "outdated server" at join). Snapshot restores bypass it — the loadout
// wasn't applied, so the snapshot keeps describing what actually runs.

const APPLIED_LOADOUT_KEY = "mc.appliedLoadout";

export function getAppliedLoadout(db: LoadoutsDb): Loadout | null {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, APPLIED_LOADOUT_KEY))
    .limit(1)
    .all()[0];
  if (!row) return null;
  try {
    const parsed = loadoutSchema.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function setAppliedLoadout(db: LoadoutsDb, loadout: Loadout): void {
  const json = JSON.stringify(loadout);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, APPLIED_LOADOUT_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, APPLIED_LOADOUT_KEY))
      .run();
  } else {
    db.insert(settings)
      .values({ key: APPLIED_LOADOUT_KEY, valueJson: json })
      .run();
  }
}

// Client-pack and publish fields describe what players install, not what
// the server runs — no recreate is needed for them to take effect. Write
// them through to the applied snapshot on save so sharing/un-sharing the
// active loadout (and curated client-mod edits) reach player surfaces
// immediately. The snapshot's server config (env/world/mods) still changes
// only when an apply commits it, so the pack hash is recomputed against the
// snapshot's own pins rather than copied from the declared row.
function syncAppliedLoadoutPackFields(db: LoadoutsDb, saved: Loadout): void {
  const applied = getAppliedLoadout(db);
  if (!applied || applied.id !== saved.id) return;
  setAppliedLoadout(db, {
    ...applied,
    name: saved.name,
    description: saved.description,
    clientMods: saved.clientMods,
    clientLoader: saved.clientLoader,
    clientLoaderVersion: saved.clientLoaderVersion,
    shared: saved.shared,
    clientPackName: saved.clientPackName,
    clientPackSummary: saved.clientPackSummary,
    clientPackHash: computeClientPackHash({
      type: applied.env.TYPE ?? "",
      mcVersion: applied.env.VERSION ?? "",
      loader: saved.clientLoader,
      loaderVersion: saved.clientLoaderVersion,
      mods: saved.clientMods,
    }),
    updatedAt: saved.updatedAt,
  });
}

// ---- Mutation helpers ----

export function saveLoadout(
  db: LoadoutsDb,
  input: SaveLoadoutInput,
  options: { id: () => string; now: () => number } = {
    id: () =>
      typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : `loadout-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    now: () => Date.now(),
  },
): Loadout {
  if (input.id) {
    const existing = getLoadout(db, input.id);
    if (!existing) {
      throw new Error(`loadout not found: ${input.id}`);
    }
    // Carry forward client-pack fields the caller omitted. Saves from
    // non-client surfaces (rename, env, world, saveCurrent) don't send
    // these — without this, buildLoadout (an explicit literal, not a
    // spread) would persist an empty pack and silently wipe it.
    const merged: SaveLoadoutInput = {
      ...input,
      modConfig: input.modConfig ?? existing.modConfig,
      clientMods: input.clientMods ?? existing.clientMods,
      clientLoader: input.clientLoader ?? existing.clientLoader,
      clientLoaderVersion:
        input.clientLoaderVersion ?? existing.clientLoaderVersion,
      shared: input.shared ?? existing.shared,
      clientPackName:
        input.clientPackName !== undefined
          ? input.clientPackName
          : existing.clientPackName,
      clientPackSummary:
        input.clientPackSummary !== undefined
          ? input.clientPackSummary
          : existing.clientPackSummary,
    };
    const updated = buildLoadout(merged, {
      id: existing.id,
      createdAt: existing.createdAt,
      now: options.now(),
    });
    upsertLoadoutRow(db, updated);
    syncAppliedLoadoutPackFields(db, updated);
    return updated;
  }
  const now = options.now();
  const fresh = buildLoadout(input, {
    id: options.id(),
    createdAt: now,
    now,
  });
  upsertLoadoutRow(db, fresh);
  return fresh;
}

export function deleteLoadout(db: LoadoutsDb, id: string): boolean {
  const deleted = db.delete(loadouts).where(eq(loadouts.id, id)).run();
  if (deleted.changes === 0) return false;
  if (getActiveLoadoutId(db) === id) {
    setActiveLoadoutId(db, null);
  }
  return true;
}

// Enforce the "exactly one active loadout" invariant (see
// docs/LOADOUTS_SOURCE_OF_TRUTH.md): return the active loadout, adopting an
// existing one or creating a default from `seed` (the current live state) when
// the pointer is missing or stale. Idempotent — a no-op once a valid active
// loadout exists. The seam the dev seed, first-boot, and backfill call so a
// configured beacon always has a current loadout to drive + Play.
export function ensureActiveLoadout(
  db: LoadoutsDb,
  seed: CaptureCurrentInput,
  createdByUserId: string | null = null,
  options?: { id: () => string; now: () => number },
): Loadout {
  const decision = decideActiveLoadout(
    getLoadouts(db),
    getActiveLoadoutId(db),
    seed,
    createdByUserId,
  );
  if (decision.kind === "create") {
    const created = saveLoadout(db, decision.input, options);
    setActiveLoadoutId(db, created.id);
    return created;
  }
  if (decision.kind === "activate") {
    setActiveLoadoutId(db, decision.id);
  }
  const loadout = getLoadout(db, decision.id);
  if (!loadout) throw new Error(`active loadout vanished: ${decision.id}`);
  return loadout;
}

export function copyLoadout(
  db: LoadoutsDb,
  sourceId: string,
  newName: string,
  createdByUserId: string | null,
  options: { id?: () => string; now?: () => number } = {},
): Loadout {
  const source = getLoadout(db, sourceId);
  if (!source) {
    throw new Error(`loadout not found: ${sourceId}`);
  }
  return saveLoadout(
    db,
    {
      name: newName,
      description: source.description,
      worldName: source.worldName,
      env: source.env,
      modsEnv: source.modsEnv,
      modConfig: source.modConfig,
      createdByUserId,
      // Carry the pack into the copy, but never the public-link flag — a
      // duplicate gets its own id and shouldn't auto-expose a `/i/<id>`.
      clientMods: source.clientMods,
      clientLoader: source.clientLoader,
      clientLoaderVersion: source.clientLoaderVersion,
      shared: false,
      clientPackName: source.clientPackName,
      clientPackSummary: source.clientPackSummary,
    },
    {
      id:
        options.id ??
        (() =>
          typeof globalThis.crypto?.randomUUID === "function"
            ? globalThis.crypto.randomUUID()
            : `loadout-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`),
      now: options.now ?? (() => Date.now()),
    },
  );
}
