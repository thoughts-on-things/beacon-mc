// World records and the active-world resolver.
//
// One durable `worlds` table row per world Beacon knows about (see
// app-schema), carrying its generation params, admin-curated metadata, and
// the last Minecraft release it booted with. This replaces three parallel
// JSON maps in `settings` (`mc.worlds.staged`, `mc.worlds.metadata`,
// `mc.worldVersions`) that were keyed by the same mutable name and drifted
// independently; `settings-data-migration.ts` folds legacy rows in at boot.
//
// A "staged" world is one whose generation params have been declared but not
// yet consumed by a boot (`stagedAt` set, `generatedAt` null): activating it
// threads the params to itzg's first-boot generator as a one-time overlay.
// Unlike the old model — which deleted the staged row after activation — the
// params are kept and `generatedAt` records the consumption, so a world's
// seed/type stay visible in the library after it exists on disk.
//
// A world record owns only world-*generation* params and per-world facts.
// Live server rules that apply to whatever world is loaded (difficulty,
// gamemode, pvp, …) are NOT per-world: they live in the loadout as a single
// server-wide value, so switching worlds never silently changes them. See
// server-settings-catalog.
//
// "Active world" is whichever name itzg's `LEVEL` env resolves to. We
// don't read the live container; the resolver takes the merged managed
// env so callers can compute "what would be active after this patch"
// without round-tripping through docker.

import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";

import { settings, worlds } from "./db/index.js";
import * as schema from "./db/index.js";
import { parseMinecraftReleaseVersion } from "./minecraft-version.js";
import { isValidBeaconWorldName } from "./world-name.js";
import {
  normalizeWorldLevelType,
  type WorldLevelType,
} from "./world-level-types.js";

// The LEVEL_TYPE vocabulary lives in `world-level-types.js` (dependency-free
// so the worlds create dialog can import it client-side). Re-exported here so
// existing `@beacon/shared/worlds-service` importers keep working.
export {
  WORLD_LEVEL_TYPES,
  WORLD_LEVEL_TYPE_LABELS,
  normalizeWorldLevelType,
} from "./world-level-types.js";
export type { WorldLevelType } from "./world-level-types.js";

export type WorldsDb = BetterSQLite3Database<typeof schema>;

// The default itzg `LEVEL` when no managed override exists. Same string
// the rest of the codebase falls back to in backup.ts.
export const DEFAULT_LEVEL_NAME = "world";

export const STAGED_WORLD_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

// Mirrors `isValidWorldName` in admin-rpc/worlds-fs; shared callers use the
// dependency-free helper so UI-adjacent validation does not import drizzle.
export function isValidStagedWorldName(name: string): boolean {
  return isValidBeaconWorldName(name);
}

// The legacy `mc.worlds.staged` row shape. Still exported: the data
// migration parses legacy rows with it, and it documents the StagedWorld
// wire shape (z.input tolerates old levelType spellings via the transform).
export const stagedWorldSchema = z.object({
  name: z.string(),
  seed: z.string().nullable(),
  // Accept legacy spellings from older rows and normalize to the modern form.
  levelType: z.string().transform(normalizeWorldLevelType),
  // World-generation flags baked in at first boot. Defaulted so staged rows
  // written before these fields existed (which carried gamemode/difficulty
  // instead) round-trip cleanly — Zod strips the now-unknown keys and fills
  // these in.
  hardcore: z.boolean().default(false),
  generateStructures: z.boolean().default(true),
  // Optional custom generator JSON (only meaningful for FLAT / single-biome).
  // Empty string means "no override".
  generatorSettings: z.string().default(""),
  createdAt: z.number().int(),
  createdByUserId: z.string().nullable(),
});

export type StagedWorld = z.infer<typeof stagedWorldSchema>;

// ---- World records ----

type WorldRow = typeof worlds.$inferSelect;

// The full per-world record: generation params + lifecycle stamps +
// metadata + the last-booted version.
export type WorldRecord = {
  name: string;
  seed: string | null;
  levelType: WorldLevelType;
  hardcore: boolean;
  generateStructures: boolean;
  generatorSettings: string;
  /** Set when generation params were declared (the staged-world flow). */
  stagedAt: number | null;
  /** Set when a boot consumed the params (the world exists on disk). */
  generatedAt: number | null;
  lastVersion: string | null;
  metadata: WorldMetadata;
  createdAt: number | null;
  createdByUserId: string | null;
};

function parseFieldsJson(json: string): WorldField[] {
  try {
    const parsed = z.array(worldFieldSchema).safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function rowToRecord(row: WorldRow): WorldRecord {
  return {
    name: row.name,
    seed: row.seed,
    levelType: normalizeWorldLevelType(row.levelType),
    hardcore: row.hardcore,
    generateStructures: row.generateStructures,
    generatorSettings: row.generatorSettings,
    stagedAt: row.stagedAt,
    generatedAt: row.generatedAt,
    lastVersion: row.lastVersion,
    metadata: { description: row.description, fields: parseFieldsJson(row.fieldsJson) },
    createdAt: row.createdAt,
    createdByUserId: row.createdByUserId,
  };
}

function getRow(db: WorldsDb, name: string): WorldRow | null {
  return (
    db.select().from(worlds).where(eq(worlds.name, name)).limit(1).all()[0] ??
    null
  );
}

export function getWorldRecord(db: WorldsDb, name: string): WorldRecord | null {
  const row = getRow(db, name);
  return row ? rowToRecord(row) : null;
}

export function getWorldRecords(db: WorldsDb): WorldRecord[] {
  return db.select().from(worlds).all().map(rowToRecord);
}

// Insert-or-replace a full record row. Internal seam shared by the mutation
// helpers below and the data migration.
export function upsertWorldRecord(db: WorldsDb, record: WorldRecord): void {
  const row: WorldRow = {
    name: record.name,
    seed: record.seed,
    levelType: record.levelType,
    hardcore: record.hardcore,
    generateStructures: record.generateStructures,
    generatorSettings: record.generatorSettings,
    stagedAt: record.stagedAt,
    generatedAt: record.generatedAt,
    lastVersion: record.lastVersion,
    description: record.metadata.description,
    fieldsJson: JSON.stringify(record.metadata.fields),
    createdAt: record.createdAt,
    createdByUserId: record.createdByUserId,
  };
  db.insert(worlds)
    .values(row)
    .onConflictDoUpdate({ target: worlds.name, set: row })
    .run();
}

function emptyRecord(name: string): WorldRecord {
  return {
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
}

// Remove the whole record (the worlds.delete flow). Returns whether a row
// existed.
export function deleteWorldRecord(db: WorldsDb, name: string): boolean {
  return db.delete(worlds).where(eq(worlds.name, name)).run().changes > 0;
}

// Keep every per-world fact attached through a rename. Idempotent: a no-op
// when `from` has no record (so legacy callers that invoke the old
// rename trio in sequence stay correct — the first call renames, the rest
// see nothing left to do).
export function renameWorldRecord(db: WorldsDb, from: string, to: string): void {
  if (!isValidStagedWorldName(to)) {
    throw new Error(`invalid world name: ${to}`);
  }
  // One transaction: a crash between the delete and the re-insert must not
  // lose the record (its metadata and downgrade-guard version with it).
  db.transaction((tx) => {
    const row = getRow(tx, from);
    if (!row) return;
    tx.delete(worlds).where(eq(worlds.name, from)).run();
    upsertWorldRecord(tx, { ...rowToRecord(row), name: to });
  });
}

// ---- Staged-generation lifecycle (compat surface) ----

function recordToStaged(record: WorldRecord): StagedWorld {
  return {
    name: record.name,
    seed: record.seed,
    levelType: record.levelType,
    hardcore: record.hardcore,
    generateStructures: record.generateStructures,
    generatorSettings: record.generatorSettings,
    createdAt: record.stagedAt ?? record.createdAt ?? 0,
    createdByUserId: record.createdByUserId,
  };
}

function isPendingGeneration(record: WorldRecord): boolean {
  return record.stagedAt !== null && record.generatedAt === null;
}

/** Worlds whose declared generation params haven't been consumed by a boot. */
export function getStagedWorlds(db: WorldsDb): StagedWorld[] {
  return getWorldRecords(db).filter(isPendingGeneration).map(recordToStaged);
}

export function getStagedWorld(
  db: WorldsDb,
  name: string,
): StagedWorld | null {
  const record = getWorldRecord(db, name);
  return record && isPendingGeneration(record)
    ? recordToStaged(record)
    : null;
}

export type AddStagedWorldInput = {
  name: string;
  seed: string | null;
  levelType: WorldLevelType;
  hardcore: boolean;
  generateStructures: boolean;
  generatorSettings: string;
  createdByUserId: string | null;
};

export function addStagedWorld(
  db: WorldsDb,
  input: AddStagedWorldInput,
): StagedWorld {
  if (!isValidStagedWorldName(input.name)) {
    throw new Error(`invalid world name: ${input.name}`);
  }
  const existing = getWorldRecord(db, input.name);
  if (existing && isPendingGeneration(existing)) {
    throw new Error(`world '${input.name}' is already staged`);
  }
  const now = Date.now();
  const record: WorldRecord = {
    ...(existing ?? emptyRecord(input.name)),
    name: input.name,
    seed: input.seed?.trim() ? input.seed.trim() : null,
    levelType: input.levelType,
    hardcore: input.hardcore,
    generateStructures: input.generateStructures,
    generatorSettings: input.generatorSettings.trim(),
    stagedAt: now,
    generatedAt: null,
    createdAt: existing?.createdAt ?? now,
    createdByUserId: input.createdByUserId,
  };
  upsertWorldRecord(db, record);
  return recordToStaged(record);
}

/** Mark a staged world's generation params as consumed by a healthy boot.
 *  The params are kept (they're durable facts about the world); only the
 *  pending flag flips, so a re-activate won't re-thread the overlay. */
export function markWorldGenerated(db: WorldsDb, name: string): void {
  const record = getWorldRecord(db, name);
  if (!record || !isPendingGeneration(record)) return;
  upsertWorldRecord(db, { ...record, generatedAt: Date.now() });
}

/** Clear a world's pending-generation state without touching the rest of the
 *  record. Drops the row entirely when nothing else is stored on it. */
export function removeStagedWorld(db: WorldsDb, name: string): boolean {
  const record = getWorldRecord(db, name);
  if (!record || !isPendingGeneration(record)) return false;
  const husk =
    record.lastVersion === null &&
    record.metadata.description === null &&
    record.metadata.fields.length === 0 &&
    record.generatedAt === null;
  if (husk) {
    deleteWorldRecord(db, name);
  } else {
    upsertWorldRecord(db, { ...record, stagedAt: null });
  }
  return true;
}

export function renameStagedWorld(
  db: WorldsDb,
  from: string,
  to: string,
): void {
  renameWorldRecord(db, from, to);
}

// Effective level name from a managed-env map. itzg falls back to
// "world" when LEVEL is unset, so we mirror that. Trim guards against a
// stray whitespace override making it through the form layer.
export function resolveActiveWorldName(
  managedEnv: Record<string, string>,
): string {
  const value = managedEnv["LEVEL"]?.trim();
  return value && value.length > 0 ? value : DEFAULT_LEVEL_NAME;
}

// --- Per-world metadata (description + custom fields) -----------------
//
// Columns on the world record. Metadata persists when an admin activates a
// staged world (which then becomes on-disk) and is dropped only when the
// admin explicitly deletes the world.
//
// `fields` is an ordered list so admins can lay out a custom info panel
// (Theme, Started, Discord link, Rules summary, …) without us baking the
// taxonomy into the schema.

export const WORLD_FIELD_LABEL_MAX = 40;
export const WORLD_FIELD_VALUE_MAX = 240;
export const WORLD_DESCRIPTION_MAX = 1200;
export const WORLD_FIELDS_MAX = 12;

export const worldFieldSchema = z.object({
  // Short label rendered as the row's `dt`.
  label: z.string().min(1).max(WORLD_FIELD_LABEL_MAX),
  // The value can be a URL, free text, or a number — we treat it as
  // text and auto-link http(s):// in the UI. Newlines are preserved so
  // a value can hold a short list.
  value: z.string().min(1).max(WORLD_FIELD_VALUE_MAX),
});
export type WorldField = z.infer<typeof worldFieldSchema>;

export const worldMetadataSchema = z.object({
  description: z.string().max(WORLD_DESCRIPTION_MAX).nullable(),
  fields: z.array(worldFieldSchema).max(WORLD_FIELDS_MAX),
});
export type WorldMetadata = z.infer<typeof worldMetadataSchema>;

export function getWorldMetadata(
  db: WorldsDb,
  name: string,
): WorldMetadata | null {
  const record = getWorldRecord(db, name);
  if (!record) return null;
  const { description, fields } = record.metadata;
  // Match the legacy map semantics: "no metadata" reads as null, not an
  // empty object, so callers can fall back to emptyWorldMetadata().
  if (description === null && fields.length === 0) return null;
  return record.metadata;
}

// Default for the UI when no admin has filled anything in yet. Always
// safe to render — fields[] is empty, description is null.
export function emptyWorldMetadata(): WorldMetadata {
  return { description: null, fields: [] };
}

export type SetWorldMetadataInput = {
  name: string;
  description: string | null;
  fields: WorldField[];
};

// Writes (or clears) metadata for a single world. Empty input — null
// description + empty fields — clears the columns (dropping a husk row so
// the table doesn't accrete blank entries).
export function setWorldMetadata(
  db: WorldsDb,
  input: SetWorldMetadataInput,
): WorldMetadata {
  const description = input.description?.trim() ? input.description.trim() : null;
  const fields = input.fields
    .map((f) => ({ label: f.label.trim(), value: f.value.trim() }))
    .filter((f) => f.label.length > 0 && f.value.length > 0);

  const existing = getWorldRecord(db, input.name);
  if (description === null && fields.length === 0) {
    if (existing) {
      const husk =
        existing.stagedAt === null &&
        existing.generatedAt === null &&
        existing.lastVersion === null;
      if (husk) deleteWorldRecord(db, input.name);
      else
        upsertWorldRecord(db, {
          ...existing,
          metadata: emptyWorldMetadata(),
        });
    }
    return { description, fields };
  }
  upsertWorldRecord(db, {
    ...(existing ?? emptyRecord(input.name)),
    name: input.name,
    metadata: { description, fields },
  });
  return { description, fields };
}

export function renameWorldMetadata(
  db: WorldsDb,
  from: string,
  to: string,
): void {
  renameWorldRecord(db, from, to);
}

export function removeWorldMetadata(db: WorldsDb, name: string): void {
  setWorldMetadata(db, { name, description: null, fields: [] });
}

// Public-facing view of the active world: name plus any admin-curated
// description and custom fields. Read directly by the home dashboard
// (no RPC) so approved players can see "this is the world you're in"
// without admin privilege. Staged details (seed/type/flags) are also
// returned when present, so the home card can render a single coherent
// block of "what is this world".
export type ActiveWorldInfo = {
  name: string;
  metadata: WorldMetadata;
  staged: StagedWorld | null;
};

export function getActiveWorldInfo(db: WorldsDb): ActiveWorldInfo {
  const managedRow = db
    .select()
    .from(settings)
    .where(eq(settings.key, "mc.managedEnv"))
    .limit(1)
    .all()[0];
  let managed: Record<string, string> = {};
  if (managedRow) {
    try {
      const parsed = JSON.parse(managedRow.valueJson) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string") managed[k] = v;
      }
    } catch {
      // Ignore: defaults stand in.
    }
  }
  const name = resolveActiveWorldName(managed);
  const metadata = getWorldMetadata(db, name) ?? emptyWorldMetadata();
  const staged = getStagedWorld(db, name);
  return { name, metadata, staged };
}

// The first-boot env overrides for a staged world: only world-*generation*
// params, the keys baked in when itzg generates the world. Live server rules
// (MODE/DIFFICULTY/…) are deliberately absent — they're a single server-wide
// value owned by the loadout, so activating a world never silently changes
// them. Booleans map to TRUE/FALSE. Empty values tell our managed-env merge
// to drop the override (random seed, or no generator-settings override).
export function envOverridesForStagedWorld(staged: StagedWorld): Record<string, string> {
  return {
    LEVEL: staged.name,
    LEVEL_TYPE: staged.levelType,
    HARDCORE: staged.hardcore ? "TRUE" : "FALSE",
    GENERATE_STRUCTURES: staged.generateStructures ? "TRUE" : "FALSE",
    SEED: staged.seed?.trim() ? staged.seed.trim() : "",
    GENERATOR_SETTINGS: staged.generatorSettings.trim(),
  };
}

// --- Per-world last-applied Minecraft version --------------------------
//
// The downgrade safety guard protects a world's data from being opened by an
// older server. Version safety is a property of the WORLD, not of whatever
// container happens to be live: switching to a loadout whose own world only
// ever ran 1.21.1 is safe even when the running server is newer. We record
// the VERSION each world was last booted with (written by the recreate's
// post-healthy commit, alongside the managed-env cache) so the guard can
// allow per-world-safe "downgrades" instead of comparing container versions.

export function getWorldVersions(db: WorldsDb): Record<string, string> {
  const out: Record<string, string> = {};
  for (const record of getWorldRecords(db)) {
    if (record.lastVersion) out[record.name] = record.lastVersion;
  }
  return out;
}

/** The release this world was last booted with by Beacon, or null. */
export function getWorldVersion(db: WorldsDb, name: string): string | null {
  return getWorldRecord(db, name)?.lastVersion ?? null;
}

/** Record the release a world booted with. Non-release strings (LATEST,
 *  SNAPSHOT, …) are ignored — the record must stay comparable. */
export function recordWorldVersion(
  db: WorldsDb,
  name: string,
  version: string,
): void {
  const trimmedName = name.trim();
  const trimmedVersion = version.trim();
  if (!trimmedName || !isValidBeaconWorldName(trimmedName)) return;
  if (parseMinecraftReleaseVersion(trimmedVersion) === null) return;

  const existing = getWorldRecord(db, trimmedName);
  if (existing?.lastVersion === trimmedVersion) return;
  upsertWorldRecord(db, {
    ...(existing ?? emptyRecord(trimmedName)),
    name: trimmedName,
    lastVersion: trimmedVersion,
  });
}

/** Keep the version record attached through a world rename. */
export function renameWorldVersion(
  db: WorldsDb,
  from: string,
  to: string,
): void {
  renameWorldRecord(db, from, to);
}
