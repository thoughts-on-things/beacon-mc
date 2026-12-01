// World management verbs. Operate over `<DATA_DIR>/<level>` folders plus
// the staged-worlds settings row. The active world (the one the
// container's LEVEL points at) is protected: rename and delete refuse
// to touch it, and activation goes through the operations executor so
// the recreate phase is observable, snapshotted, and resumable.

import { getManagedEnv } from "@beacon/shared/managed-env-service";
import {
  addStagedWorld,
  deleteWorldRecord,
  emptyWorldMetadata,
  getStagedWorld,
  getStagedWorlds,
  getWorldRecords,
  renameWorldRecord,
  resolveActiveWorldName,
  setWorldMetadata,
  type WorldLevelType,
} from "@beacon/shared/worlds-service";
import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import {
  deleteWorldFromDisk,
  isValidWorldName,
  listWorldsOnDisk,
  renameWorldOnDisk,
  worldExistsOnDisk,
} from "../lib/worlds-fs.js";

function dataDir(): string | null {
  return process.env.DATA_DIR ?? null;
}

export const list = defineVerb("worlds.list", async (_args, ctx) => {
  const managed = getManagedEnv(ctx.db);
  const activeName = resolveActiveWorldName(managed);
  // Pending-generation worlds get their own "staged" rows below; the full
  // record set decorates on-disk worlds with their (kept) generation params.
  const staged = getStagedWorlds(ctx.db);
  const records = new Map(getWorldRecords(ctx.db).map((r) => [r.name, r]));
  const dir = dataDir();

  const onDisk = dir ? await listWorldsOnDisk(dir) : [];
  const onDiskByName = new Map(onDisk.map((w) => [w.name, w]));

  type Row = {
    name: string;
    active: boolean;
    status: "ondisk" | "staged";
    dimensions: ("overworld" | "nether" | "end")[];
    sizeBytes: number | null;
    lastModifiedMs: number | null;
    staged: {
      seed: string | null;
      levelType: WorldLevelType;
      hardcore: boolean;
      generateStructures: boolean;
      generatorSettings: string;
      createdAt: number;
      createdByUserId: string | null;
    } | null;
    metadata: { description: string | null; fields: { label: string; value: string }[] };
  };

  // `records` already holds every row's metadata — no per-row query.
  const metadataFor = (name: string) =>
    records.get(name)?.metadata ?? emptyWorldMetadata();

  const rows: Row[] = [];

  // On-disk worlds first, decorated with their generation record when Beacon
  // has one. The record outlives generation (markWorldGenerated keeps the
  // params), so seed/type stay visible after the world exists on disk.
  for (const disk of onDisk) {
    const record = records.get(disk.name);
    const generation = record && record.stagedAt !== null ? record : null;
    rows.push({
      name: disk.name,
      active: disk.name === activeName,
      status: "ondisk",
      dimensions: disk.dimensions,
      sizeBytes: disk.sizeBytes,
      lastModifiedMs: Math.round(disk.lastModifiedMs),
      staged: generation
        ? {
            seed: generation.seed,
            levelType: generation.levelType,
            hardcore: generation.hardcore,
            generateStructures: generation.generateStructures,
            generatorSettings: generation.generatorSettings,
            createdAt: generation.stagedAt ?? generation.createdAt ?? 0,
            createdByUserId: generation.createdByUserId,
          }
        : null,
      metadata: metadataFor(disk.name),
    });
  }

  // Staged worlds that don't (yet) have an on-disk folder.
  for (const meta of staged) {
    if (onDiskByName.has(meta.name)) continue;
    rows.push({
      name: meta.name,
      active: meta.name === activeName,
      status: "staged",
      dimensions: [],
      sizeBytes: null,
      lastModifiedMs: null,
      staged: {
        seed: meta.seed,
        levelType: meta.levelType,
        hardcore: meta.hardcore,
        generateStructures: meta.generateStructures,
        generatorSettings: meta.generatorSettings,
        createdAt: meta.createdAt,
        createdByUserId: meta.createdByUserId,
      },
      metadata: metadataFor(meta.name),
    });
  }

  // Active-but-otherwise-unknown world: the env names a level that has
  // no folder on disk yet (e.g. first boot pending) and no staged row.
  // Surface it so admins aren't confused by an empty list.
  const activeKnown = rows.some((r) => r.name === activeName);
  if (!activeKnown && activeName !== "") {
    rows.push({
      name: activeName,
      active: true,
      status: "staged",
      dimensions: [],
      sizeBytes: null,
      lastModifiedMs: null,
      staged: null,
      metadata: metadataFor(activeName),
    });
  }

  // Active first, then alphabetical.
  rows.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    activeName,
    dataDir: dir,
    worlds: rows,
  };
});

export const create = defineVerb("worlds.create", async (args, ctx) => {
  const name = args.name.trim();
  if (!isValidWorldName(name)) {
    throw new Error(`invalid world name: '${name}'`);
  }
  // Reject collisions with on-disk worlds we already know about.
  const dir = dataDir();
  if (dir && (await worldExistsOnDisk(dir, name))) {
    throw new Error(
      `world '${name}' already exists on disk; pick a different name`,
    );
  }
  if (getStagedWorld(ctx.db, name)) {
    throw new Error(`world '${name}' is already staged`);
  }
  addStagedWorld(ctx.db, {
    name,
    seed: args.seed ?? null,
    levelType: args.levelType,
    hardcore: args.hardcore ?? false,
    generateStructures: args.generateStructures ?? true,
    generatorSettings: args.generatorSettings ?? "",
    createdByUserId: ctx.caller.userId,
  });
  // Persist optional details in the same step so admins can describe a
  // world up front instead of having to re-open it from the row menu.
  const description = args.description ?? null;
  const fields = args.fields ?? [];
  if (description !== null || fields.length > 0) {
    setWorldMetadata(ctx.db, { name, description, fields });
  }
  return { name };
});

export const activate = defineVerb("worlds.activate", async (args, ctx) => {
  const name = args.name.trim();
  if (!isValidWorldName(name)) {
    throw new Error(`invalid world name: '${name}'`);
  }
  const managed = getManagedEnv(ctx.db);
  const activeName = resolveActiveWorldName(managed);
  if (activeName === name) {
    throw new Error(`'${name}' is already the active world`);
  }
  const dir = dataDir();
  const onDisk = dir ? await worldExistsOnDisk(dir, name) : false;
  const staged = getStagedWorld(ctx.db, name);
  if (!onDisk && !staged) {
    throw new Error(`unknown world: '${name}'`);
  }

  const executor = getExecutor();
  const result = executor.enqueue(
    "worlds.activate",
    {
      name,
      reason: args.reason ?? null,
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
    },
    {
      requestedByUserId: ctx.caller.userId,
      requestId: ctx.requestId,
    },
  );
  return {
    operationId: result.id,
    alreadyRunning: result.alreadyRunning,
  };
});

export const rename = defineVerb("worlds.rename", async (args, ctx) => {
  const from = args.from.trim();
  const to = args.to.trim();
  if (!isValidWorldName(from)) {
    throw new Error(`invalid source world name: '${from}'`);
  }
  if (!isValidWorldName(to)) {
    throw new Error(`invalid target world name: '${to}'`);
  }
  if (from === to) return { renamed: false };

  const managed = getManagedEnv(ctx.db);
  const activeName = resolveActiveWorldName(managed);
  if (from === activeName) {
    throw new Error(
      `cannot rename the active world '${from}': activate a different world first`,
    );
  }

  const dir = dataDir();
  const fromOnDisk = dir ? await worldExistsOnDisk(dir, from) : false;
  const staged = getStagedWorld(ctx.db, from);
  if (!fromOnDisk && !staged) {
    throw new Error(`unknown world: '${from}'`);
  }
  const toOnDisk = dir ? await worldExistsOnDisk(dir, to) : false;
  if (toOnDisk) {
    throw new Error(`world '${to}' already exists on disk`);
  }
  if (getStagedWorld(ctx.db, to)) {
    throw new Error(`world '${to}' is already staged under that name`);
  }

  if (fromOnDisk && dir) {
    await renameWorldOnDisk(dir, from, to);
  }
  // One record carries generation params + metadata + the version history;
  // a single rename keeps them all attached. No-op when Beacon has no record
  // for an on-disk-only world.
  renameWorldRecord(ctx.db, from, to);
  return { renamed: true };
});

export const remove = defineVerb("worlds.delete", async (args, ctx) => {
  const name = args.name.trim();
  if (!isValidWorldName(name)) {
    throw new Error(`invalid world name: '${name}'`);
  }
  const managed = getManagedEnv(ctx.db);
  const activeName = resolveActiveWorldName(managed);
  if (name === activeName) {
    throw new Error(
      `cannot delete the active world '${name}': activate a different world first`,
    );
  }
  const dir = dataDir();
  const onDisk = dir ? await worldExistsOnDisk(dir, name) : false;
  const staged = getStagedWorld(ctx.db, name);
  if (!onDisk && !staged) {
    throw new Error(`unknown world: '${name}'`);
  }
  if (onDisk && dir) {
    await deleteWorldFromDisk(dir, name);
  }
  // Drop the whole record: generation params, metadata, AND the last-booted
  // version. (The old per-map cleanup left the version entry behind, where a
  // future world reusing the name would inherit a stale downgrade record.)
  deleteWorldRecord(ctx.db, name);
  return { deleted: true };
});

export const setMetadata = defineVerb("worlds.metadata.set", async (args, ctx) => {
  const name = args.name.trim();
  if (!isValidWorldName(name)) {
    throw new Error(`invalid world name: '${name}'`);
  }
  const result = setWorldMetadata(ctx.db, {
    name,
    description: args.description,
    fields: args.fields,
  });
  return { metadata: result };
});
