// Versioned data migrations for Beacon's settings-row state.
//
// Drizzle migrations (apps/admin-rpc/src/db/migrations) own the SCHEMA; this
// module owns the DATA that older Beacon versions stored in schemaless
// `settings` JSON rows. Each step is explicit, idempotent at the framework
// level (a version stamp gates re-runs), runs in a transaction, salvages
// per-row (one malformed legacy row must never take its siblings down), and
// leaves an audit-log entry + tombstones instead of silently rewriting
// history. admin-rpc runs this at boot, after the schema migrations.
//
// Step 1 — JSON blobs → tables:
//   `mc.loadouts` (one JSON array)            → the `loadouts` table
//   `mc.worlds.staged` + `mc.worlds.metadata`
//     + `mc.worldVersions` (three maps)       → the `worlds` table
//   `mc.activeLoadoutId`                      → normalized to a plain string
// Migrated source rows are renamed to `<key>.legacy` (kept one release for
// inspection); rows that fail validation land under `mc.loadouts.quarantine`
// verbatim. Loadout env is sanitized on the way in: keys Beacon now owns
// elsewhere (protected/enforced/world-generation/LEVEL/MODRINTH_PROJECTS)
// are dropped — old captures bundled them, and they'd fail today's
// validation on the next save.

import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import { auditLog, settings } from "./db/index.js";
import * as schema from "./db/index.js";
import { loadoutSchema, type Loadout } from "./loadouts.js";
import {
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
  setActiveLoadoutId,
  setAppliedLoadout,
  upsertLoadoutRow,
} from "./loadouts-service.js";
import { classifyEnvKey, isValidEnvKeyName } from "./server-env-spec.js";
import {
  parseServerModsSelection,
  serializeServerModsSelection,
} from "./server-mods-service.js";
import {
  emptyWorldMetadata,
  stagedWorldSchema,
  upsertWorldRecord,
  worldMetadataSchema,
  type WorldRecord,
} from "./worlds-service.js";
import { normalizeWorldLevelType } from "./world-level-types.js";

export type MigrationDb = BetterSQLite3Database<typeof schema>;

const VERSION_KEY = "beacon.dataMigration.version";
export const SETTINGS_DATA_MIGRATION_VERSION = 1;

const LEGACY_LOADOUTS_KEY = "mc.loadouts";
const LEGACY_ACTIVE_KEY = "mc.activeLoadoutId";
const LEGACY_STAGED_KEY = "mc.worlds.staged";
const LEGACY_METADATA_KEY = "mc.worlds.metadata";
const LEGACY_VERSIONS_KEY = "mc.worldVersions";
const QUARANTINE_KEY = "mc.loadouts.quarantine";

export type DataMigrationResult = {
  from: number;
  to: number;
  notes: string[];
};

// ---- settings-row helpers ----

function readJsonRow(db: MigrationDb, key: string): unknown {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1)
    .all()[0];
  if (!row) return undefined;
  try {
    return JSON.parse(row.valueJson);
  } catch {
    return row.valueJson; // unparseable: hand back the raw string
  }
}

function writeJsonRow(db: MigrationDb, key: string, value: unknown): void {
  const json = JSON.stringify(value ?? null);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, key))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, key))
      .run();
  } else {
    db.insert(settings).values({ key, valueJson: json }).run();
  }
}

function deleteRow(db: MigrationDb, key: string): void {
  db.delete(settings).where(eq(settings.key, key)).run();
}

// Rename `key` to `key.legacy` (the tombstone), preserving the raw value.
function tombstone(db: MigrationDb, key: string): boolean {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1)
    .all()[0];
  if (!row) return false;
  writeJsonRow(db, `${key}.legacy`, safeParseRaw(row.valueJson));
  deleteRow(db, key);
  return true;
}

function safeParseRaw(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function quarantineRows(db: MigrationDb, rows: unknown[], now: number): void {
  if (rows.length === 0) return;
  const existing = readJsonRow(db, QUARANTINE_KEY);
  // A corrupt (non-array) quarantine row is itself evidence — keep it as
  // the first batch instead of overwriting it.
  const list = Array.isArray(existing)
    ? existing
    : existing === undefined || existing === null
      ? []
      : [{ corrupt: existing }];
  writeJsonRow(db, QUARANTINE_KEY, [...list, { quarantinedAt: now, rows }]);
}

// ---- Step 1: loadouts ----

// Drop env keys a loadout may no longer carry. Old captures bundled
// protected (EULA/RCON_*), enforced (whitelist/online-mode), and
// world-generation keys; today's `buildLoadout` rejects or strips them, so a
// legacy row would 400 on its very next save (even a rename). Cleaning here
// makes every migrated row immediately editable.
function sanitizeLoadoutEnv(
  env: Record<string, string>,
  notes: string[],
  loadoutName: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    // A key that isn't a valid env-var name would make `buildLoadout` throw
    // on every subsequent save (even a rename) — the exact condition this
    // sanitizer exists to eliminate.
    if (!isValidEnvKeyName(key)) {
      notes.push(`loadout '${loadoutName}': dropped invalid env key ${key}`);
      continue;
    }
    const scope = classifyEnvKey(key);
    const upper = key.toUpperCase();
    if (upper === "MODRINTH_PROJECTS") {
      // Salvaged into modsEnv by the caller when that field is empty;
      // either way it may not stay in env.
      continue;
    }
    if (
      scope === "beacon-protected" ||
      scope === "beacon-enforced" ||
      scope === "world"
    ) {
      notes.push(
        `loadout '${loadoutName}': dropped ${scope === "world" ? "world-owned" : "beacon-owned"} env key ${key}`,
      );
      continue;
    }
    if (value === "") continue;
    out[key] = value;
  }
  return out;
}

// Pre-repo captures bundled the mod list as `env.MODRINTH_PROJECTS` instead
// of the dedicated `modsEnv` field. When the field is empty, salvage the env
// value into it so the loadout doesn't silently lose its mods.
function salvageModsEnv(
  row: Pick<Loadout, "env" | "modsEnv" | "name">,
  notes: string[],
): string {
  if (row.modsEnv.trim()) return row.modsEnv;
  const legacy = Object.entries(row.env).find(
    ([k]) => k.toUpperCase() === "MODRINTH_PROJECTS",
  )?.[1];
  if (!legacy?.trim()) return row.modsEnv;
  notes.push(
    `loadout '${row.name}': moved env MODRINTH_PROJECTS into the mod list`,
  );
  return legacy;
}

function migrateLoadouts(db: MigrationDb, now: number, notes: string[]): void {
  const raw = readJsonRow(db, LEGACY_LOADOUTS_KEY);
  if (raw === undefined) return;

  const invalid: unknown[] = [];
  const elements = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  let migrated = 0;
  for (const element of elements) {
    const parsed = loadoutSchema.safeParse(element);
    if (!parsed.success) {
      invalid.push(element);
      continue;
    }
    const row = parsed.data;
    const loadout: Loadout = {
      ...row,
      env: sanitizeLoadoutEnv(row.env, notes, row.name),
      modsEnv: serializeServerModsSelection(
        parseServerModsSelection(salvageModsEnv(row, notes)),
      ),
    };
    upsertLoadoutRow(db, loadout);
    migrated += 1;
  }

  quarantineRows(db, invalid, now);
  tombstone(db, LEGACY_LOADOUTS_KEY);
  notes.push(
    `loadouts: migrated ${migrated} row(s) to the loadouts table` +
      (invalid.length > 0 ? `; quarantined ${invalid.length} malformed` : ""),
  );

  // Normalize the active pointer to a plain string (older versions briefly
  // wrote `{ id }`). A dangling pointer is left for ensureActiveLoadout —
  // it re-anchors against live state with full context at the next recreate.
  const pointer = readJsonRow(db, LEGACY_ACTIVE_KEY);
  if (pointer && typeof pointer === "object" && "id" in pointer) {
    const id = (pointer as { id?: unknown }).id;
    setActiveLoadoutId(db, typeof id === "string" && id ? id : null);
    notes.push("loadouts: normalized active pointer format");
  }

  // Seed the applied snapshot for installs that predate it. Under the old
  // model the active loadout WAS the last-applied state, so the migrated row
  // is the best available description of what the server runs; without a
  // snapshot, player surfaces would serve later edits before they're applied.
  // The first real apply overwrites this with the authoritative snapshot.
  const activeId = getActiveLoadoutId(db);
  if (activeId && getAppliedLoadout(db) === null) {
    const active = getLoadout(db, activeId);
    if (active) {
      setAppliedLoadout(db, active);
      notes.push(
        "loadouts: seeded the applied snapshot from the active loadout",
      );
    }
  }
}

// ---- Step 1: worlds ----

function migrateWorlds(db: MigrationDb, now: number, notes: string[]): void {
  const stagedRaw = readJsonRow(db, LEGACY_STAGED_KEY);
  const metadataRaw = readJsonRow(db, LEGACY_METADATA_KEY);
  const versionsRaw = readJsonRow(db, LEGACY_VERSIONS_KEY);
  if (
    stagedRaw === undefined &&
    metadataRaw === undefined &&
    versionsRaw === undefined
  ) {
    return;
  }

  const records = new Map<string, WorldRecord>();
  const ensure = (name: string): WorldRecord => {
    let record = records.get(name);
    if (!record) {
      record = {
        name,
        seed: null,
        levelType: "minecraft:normal",
        hardcore: false,
        generateStructures: true,
        generatorSettings: "",
        stagedAt: null,
        generatedAt: null,
        lastVersion: null,
        metadata: emptyWorldMetadata(),
        createdAt: null,
        createdByUserId: null,
      };
      records.set(name, record);
    }
    return record;
  };

  let dropped = 0;
  if (Array.isArray(stagedRaw)) {
    for (const element of stagedRaw) {
      const parsed = stagedWorldSchema.safeParse(element);
      if (!parsed.success) {
        dropped += 1;
        continue;
      }
      const s = parsed.data;
      const record = ensure(s.name);
      record.seed = s.seed;
      record.levelType = normalizeWorldLevelType(s.levelType);
      record.hardcore = s.hardcore;
      record.generateStructures = s.generateStructures;
      record.generatorSettings = s.generatorSettings;
      // Legacy staged rows only existed while generation was pending
      // (activation deleted them), so a surviving row IS pending.
      record.stagedAt = s.createdAt;
      record.createdAt = s.createdAt;
      record.createdByUserId = s.createdByUserId;
    }
  }
  if (metadataRaw && typeof metadataRaw === "object" && !Array.isArray(metadataRaw)) {
    for (const [name, value] of Object.entries(metadataRaw)) {
      const parsed = worldMetadataSchema.safeParse(value);
      if (!parsed.success) {
        dropped += 1;
        continue;
      }
      ensure(name).metadata = parsed.data;
    }
  }
  if (versionsRaw && typeof versionsRaw === "object" && !Array.isArray(versionsRaw)) {
    for (const [name, version] of Object.entries(versionsRaw)) {
      if (typeof version !== "string" || !version) continue;
      ensure(name).lastVersion = version;
    }
  }

  for (const record of records.values()) {
    upsertWorldRecord(db, record);
  }
  tombstone(db, LEGACY_STAGED_KEY);
  tombstone(db, LEGACY_METADATA_KEY);
  tombstone(db, LEGACY_VERSIONS_KEY);
  notes.push(
    `worlds: merged ${records.size} record(s) from the staged/metadata/version maps` +
      (dropped > 0
        ? `; dropped ${dropped} malformed ${dropped === 1 ? "entry" : "entries"}`
        : ""),
  );
}

// ---- Framework ----

function readVersion(db: MigrationDb): number {
  const raw = readJsonRow(db, VERSION_KEY);
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
}

// Run every pending data-migration step. Returns the notes so the caller can
// log them; also records the run in the audit log (actor null = system).
export function migrateSettingsData(
  db: MigrationDb,
  options: { now?: () => number } = {},
): DataMigrationResult {
  const now = options.now ?? (() => Date.now());
  const observed = readVersion(db);
  if (observed >= SETTINGS_DATA_MIGRATION_VERSION) {
    return { from: observed, to: observed, notes: [] };
  }

  const notes: string[] = [];
  let from = observed;
  // IMMEDIATE: take the write lock up front so a second process racing this
  // boot blocks at BEGIN instead of failing a deferred snapshot upgrade. The
  // version is re-read inside the lock — the loser then sees the winner's
  // stamp and no-ops instead of replaying against tombstoned rows.
  db.transaction(
    (tx) => {
      from = readVersion(tx);
      let version = from;
      if (version >= SETTINGS_DATA_MIGRATION_VERSION) return;
      if (version < 1) {
        const ts = now();
        migrateLoadouts(tx, ts, notes);
        migrateWorlds(tx, ts, notes);
        version = 1;
      }
      writeJsonRow(tx, VERSION_KEY, version);
      if (notes.length > 0) {
        tx.insert(auditLog)
          .values({
            id:
              typeof globalThis.crypto?.randomUUID === "function"
                ? globalThis.crypto.randomUUID()
                : `migration-${now()}`,
            actorUserId: null,
            verb: "data.migrate",
            argsJson: JSON.stringify({ from, to: version }),
            resultStatus: "ok",
            resultSummary: notes.join(" · ").slice(0, 2000),
            requestId: null,
          })
          .run();
      }
    },
    { behavior: "immediate" },
  );

  return {
    from,
    to: Math.max(from, SETTINGS_DATA_MIGRATION_VERSION),
    notes,
  };
}
