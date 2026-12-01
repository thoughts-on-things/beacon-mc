// Persistence-level tests for the table-backed loadouts store and the
// settings-data migration that feeds it from legacy JSON rows. The schema
// lives in @beacon/shared; these tests need migrations + better-sqlite3, so
// they run here rather than in the shared package's pure suite.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { settings } from "@beacon/shared/db";
import {
  deleteLoadout,
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
  getLoadouts,
  saveLoadout,
  setActiveLoadoutId,
  setAppliedLoadout,
} from "@beacon/shared/loadouts-service";
import { migrateSettingsData } from "@beacon/shared/settings-data-migration";
import {
  getStagedWorld,
  getWorldRecord,
  getWorldVersion,
  markWorldGenerated,
} from "@beacon/shared/worlds-service";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-loadouts-store-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw EPERM.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function writeSettingsRow(db: DB, key: string, value: unknown): void {
  db.insert(settings)
    .values({ key, valueJson: JSON.stringify(value) })
    .run();
}

function readSettingsRow(db: DB, key: string): unknown {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1)
    .all()[0];
  return row ? JSON.parse(row.valueJson) : undefined;
}

const VALID_ROW = {
  id: "lo_good",
  name: "Good",
  description: null,
  worldName: "world",
  env: { TYPE: "PAPER", VERSION: "1.21.4" },
  modsEnv: "",
  clientMods: [],
  clientLoader: "",
  clientLoaderVersion: "",
  shared: false,
  clientPackName: null,
  clientPackSummary: null,
  clientPackHash: "",
  createdAt: 1,
  updatedAt: 1,
  createdByUserId: null,
};

// A row an older Beacon version could have written: name over the current
// cap fails validation today.
const INVALID_ROW = { ...VALID_ROW, id: "lo_bad", name: "x".repeat(200) };

// ---- the legacy-JSON → table migration ----

test("migration salvages valid legacy rows and quarantines malformed ones", () => {
  const { db, cleanup } = withDb();
  try {
    writeSettingsRow(db, "mc.loadouts", [VALID_ROW, INVALID_ROW]);
    const result = migrateSettingsData(db);
    assert.equal(result.to, 1);

    // The old all-or-nothing parse returned [] here, hiding every loadout —
    // and the next save then permanently overwrote them all.
    const loadouts = getLoadouts(db);
    assert.equal(loadouts.length, 1);
    assert.equal(loadouts[0]?.id, "lo_good");

    // The malformed row is preserved verbatim in the quarantine key.
    const quarantine = readSettingsRow(db, "mc.loadouts.quarantine") as {
      rows: { id?: string }[];
    }[];
    assert.equal(quarantine.length, 1);
    assert.equal(quarantine[0]!.rows[0]?.id, "lo_bad");

    // The source row is tombstoned, not silently deleted.
    assert.equal(readSettingsRow(db, "mc.loadouts"), undefined);
    assert.ok(readSettingsRow(db, "mc.loadouts.legacy"));
  } finally {
    cleanup();
  }
});

test("migration sanitizes legacy env and normalizes the pointer format", () => {
  const { db, cleanup } = withDb();
  try {
    writeSettingsRow(db, "mc.loadouts", [
      {
        ...VALID_ROW,
        // Old captures bundled beacon-owned + world-owned keys; today's
        // buildLoadout rejects them, so an unsanitized row would 400 on its
        // very next save (even a rename).
        env: {
          TYPE: "PAPER",
          VERSION: "1.21.4",
          EULA: "TRUE",
          ONLINE_MODE: "FALSE",
          SEED: "123",
          DIFFICULTY: "hard",
        },
        modsEnv: " sodium:1 ,, lithium:2 ",
      },
    ]);
    // The {id} object format some versions wrote for the pointer.
    writeSettingsRow(db, "mc.activeLoadoutId", { id: "lo_good" });

    migrateSettingsData(db);

    const loadout = getLoadout(db, "lo_good");
    assert.deepEqual(loadout?.env, {
      TYPE: "PAPER",
      VERSION: "1.21.4",
      DIFFICULTY: "hard",
    });
    assert.equal(loadout?.modsEnv, "sodium:1,lithium:2");
    assert.equal(getActiveLoadoutId(db), "lo_good");

    // The migrated row is immediately editable (the old EULA-carrying rows
    // threw here forever).
    const renamed = saveLoadout(db, {
      id: "lo_good",
      name: "Renamed",
      description: null,
      worldName: loadout!.worldName,
      env: loadout!.env,
      modsEnv: loadout!.modsEnv,
      createdByUserId: null,
    });
    assert.equal(renamed.name, "Renamed");
  } finally {
    cleanup();
  }
});

test("migration merges the three legacy world maps into one record", () => {
  const { db, cleanup } = withDb();
  try {
    writeSettingsRow(db, "mc.worlds.staged", [
      {
        name: "frontier",
        seed: "42",
        levelType: "FLAT", // legacy spelling normalizes
        hardcore: true,
        generateStructures: false,
        generatorSettings: "",
        createdAt: 7,
        createdByUserId: "user_1",
      },
    ]);
    writeSettingsRow(db, "mc.worlds.metadata", {
      frontier: { description: "The flat one", fields: [] },
      oldworld: {
        description: "Retired",
        fields: [{ label: "Theme", value: "Classic" }],
      },
    });
    writeSettingsRow(db, "mc.worldVersions", { oldworld: "1.20.4" });

    migrateSettingsData(db);

    const frontier = getWorldRecord(db, "frontier");
    assert.equal(frontier?.seed, "42");
    assert.equal(frontier?.levelType, "minecraft:flat");
    assert.equal(frontier?.hardcore, true);
    assert.equal(frontier?.metadata.description, "The flat one");
    // Legacy staged rows only existed while pending, so it stays staged.
    assert.ok(getStagedWorld(db, "frontier"));

    const oldworld = getWorldRecord(db, "oldworld");
    assert.equal(oldworld?.lastVersion, "1.20.4");
    assert.equal(getWorldVersion(db, "oldworld"), "1.20.4");
    assert.equal(oldworld?.metadata.fields.length, 1);
    assert.equal(getStagedWorld(db, "oldworld"), null);

    // Consuming generation keeps the record but stops the overlay.
    markWorldGenerated(db, "frontier");
    assert.equal(getStagedWorld(db, "frontier"), null);
    assert.equal(getWorldRecord(db, "frontier")?.seed, "42");
  } finally {
    cleanup();
  }
});

test("migration is idempotent and stamps its version", () => {
  const { db, cleanup } = withDb();
  try {
    writeSettingsRow(db, "mc.loadouts", [VALID_ROW]);
    const first = migrateSettingsData(db);
    assert.equal(first.from, 0);
    assert.ok(first.notes.length > 0);

    const second = migrateSettingsData(db);
    assert.equal(second.from, 1);
    assert.deepEqual(second.notes, []);
    assert.equal(getLoadouts(db).length, 1);
  } finally {
    cleanup();
  }
});

// ---- table-backed CRUD ----

test("saveLoadout round-trips through the loadouts table", () => {
  const { db, cleanup } = withDb();
  try {
    const fresh = saveLoadout(
      db,
      {
        name: "Fresh",
        description: null,
        worldName: "world",
        env: { TYPE: "FABRIC", VERSION: "1.21.4" },
        modsEnv: "",
        createdByUserId: null,
      },
      { id: () => "lo_fresh", now: () => 2 },
    );
    assert.equal(getLoadout(db, "lo_fresh")?.name, "Fresh");
    assert.deepEqual(getLoadouts(db).map((l) => l.id), ["lo_fresh"]);

    setActiveLoadoutId(db, fresh.id);
    assert.equal(getActiveLoadoutId(db), "lo_fresh");

    // Deleting the active loadout clears the pointer.
    assert.equal(deleteLoadout(db, "lo_fresh"), true);
    assert.equal(getActiveLoadoutId(db), null);
    assert.equal(deleteLoadout(db, "lo_fresh"), false);
  } finally {
    cleanup();
  }
});

test("migration salvages env MODRINTH_PROJECTS into modsEnv and drops invalid key names", () => {
  const { db, cleanup } = withDb();
  try {
    writeSettingsRow(db, "mc.loadouts", [
      {
        ...VALID_ROW,
        // Pre-repo captures bundled the mod list in env and could carry
        // keys that aren't valid env-var names (saves would throw forever).
        env: {
          TYPE: "PAPER",
          VERSION: "1.21.4",
          MODRINTH_PROJECTS: "sodium:abc,lithium:def",
          "BAD KEY": "x",
        },
        modsEnv: "",
      },
    ]);

    migrateSettingsData(db);

    const loadout = getLoadout(db, "lo_good");
    assert.equal(loadout?.modsEnv, "sodium:abc,lithium:def");
    assert.deepEqual(loadout?.env, { TYPE: "PAPER", VERSION: "1.21.4" });

    // Still immediately editable despite the legacy junk.
    const renamed = saveLoadout(db, {
      id: "lo_good",
      name: "Renamed",
      description: null,
      worldName: loadout!.worldName,
      env: loadout!.env,
      modsEnv: loadout!.modsEnv,
      createdByUserId: null,
    });
    assert.equal(renamed.name, "Renamed");
  } finally {
    cleanup();
  }
});

test("migration seeds the applied snapshot from the active loadout", () => {
  const { db, cleanup } = withDb();
  try {
    writeSettingsRow(db, "mc.loadouts", [VALID_ROW]);
    writeSettingsRow(db, "mc.activeLoadoutId", "lo_good");

    migrateSettingsData(db);

    // Under the old model the active loadout WAS the last-applied state, so
    // player surfaces keep serving it until a real apply overwrites it.
    const applied = getAppliedLoadout(db);
    assert.equal(applied?.id, "lo_good");
  } finally {
    cleanup();
  }
});

test("saveLoadout writes pack/publish fields through to the applied snapshot", () => {
  const { db, cleanup } = withDb();
  try {
    const created = saveLoadout(db, {
      name: "Active",
      description: null,
      worldName: "world",
      env: { TYPE: "FABRIC", VERSION: "1.21.1" },
      modsEnv: "",
      createdByUserId: null,
      shared: false,
    });
    setActiveLoadoutId(db, created.id);
    setAppliedLoadout(db, created);

    // Editing only publish/pack fields must reach player surfaces without a
    // recreate: un-sharing closes /i/<id> immediately, sharing opens it.
    saveLoadout(db, {
      id: created.id,
      name: created.name,
      description: null,
      worldName: created.worldName,
      env: created.env,
      modsEnv: created.modsEnv,
      createdByUserId: null,
      shared: true,
      clientPackName: "Friends pack",
    });
    const applied = getAppliedLoadout(db);
    assert.equal(applied?.shared, true);
    assert.equal(applied?.clientPackName, "Friends pack");
    // Server config still changes only on apply: the snapshot keeps its env.
    assert.deepEqual(applied?.env, { TYPE: "FABRIC", VERSION: "1.21.1" });

    // A non-active loadout's save never touches the snapshot.
    const other = saveLoadout(db, {
      name: "Other",
      description: null,
      worldName: "world",
      env: { TYPE: "PAPER", VERSION: "1.21.4" },
      modsEnv: "",
      createdByUserId: null,
      shared: true,
    });
    saveLoadout(db, {
      id: other.id,
      name: "Other 2",
      description: null,
      worldName: other.worldName,
      env: other.env,
      modsEnv: other.modsEnv,
      createdByUserId: null,
    });
    assert.equal(getAppliedLoadout(db)?.id, created.id);
    assert.equal(getAppliedLoadout(db)?.name, "Active");
  } finally {
    cleanup();
  }
});
