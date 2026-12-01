import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  insertActivityEvent,
  isRecipeAdvancementKey,
  listActivityEvents,
} from "@beacon/shared/activity-service";
import { getLeaderboards } from "@beacon/shared/leaderboard-service";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";

test("isRecipeAdvancementKey only matches `*:recipes/*` keys", () => {
  assert.equal(isRecipeAdvancementKey("minecraft:recipes/decorations/scaffolding"), true);
  assert.equal(isRecipeAdvancementKey("custom_mod:recipes/foo"), true);
  assert.equal(isRecipeAdvancementKey("minecraft:story/mine_diamond"), false);
  assert.equal(isRecipeAdvancementKey("minecraft:end/kill_dragon"), false);
  assert.equal(isRecipeAdvancementKey(null), false);
  assert.equal(isRecipeAdvancementKey(undefined), false);
});

test("listActivityEvents drops recipe advancements only when excludeRecipes is set", async () => {
  await withTempDb(async (db) => {
    insertAdvancement(db, "minecraft:story/mine_diamond", "adv:real");
    insertAdvancement(db, "minecraft:recipes/building_blocks/jungle_planks", "adv:recipe");
    // An advancement with no payload key must pass the filter (COALESCE guard).
    insertActivityEvent(db, {
      kind: "advancement",
      ts: new Date(),
      dedupeKey: "adv:keyless",
      mcUsername: "Alpha",
    });

    const filtered = listActivityEvents(db, { excludeRecipes: true });
    const keys = filtered.events.map(payloadKey);
    assert.deepEqual(
      keys.sort(),
      [null, "minecraft:story/mine_diamond"].sort(),
      "recipe advancement is excluded; real + keyless advancements remain",
    );

    const literal = listActivityEvents(db, { excludeRecipes: false });
    assert.equal(literal.events.length, 3, "default behaviour keeps recipe rows");
  });
});

test("advancements leaderboard ignores recipe unlocks", async () => {
  await withTempDb(async (db) => {
    insertAdvancement(db, "minecraft:story/mine_diamond", "adv:1");
    insertAdvancement(db, "minecraft:nether/obtain_ancient_debris", "adv:2");
    insertAdvancement(db, "minecraft:recipes/misc/brown_dye", "adv:3");
    insertAdvancement(db, "minecraft:recipes/food/cookie", "adv:4");

    const boards = getLeaderboards(db);
    const top = boards.advancements.entries[0];
    assert.equal(top?.mcUsername, "Alpha");
    assert.equal(top?.value, 2, "only the two non-recipe advancements count");
  });
});

function insertAdvancement(db: DB, key: string, dedupeKey: string): void {
  insertActivityEvent(db, {
    kind: "advancement",
    ts: new Date(),
    dedupeKey,
    mcUsername: "Alpha",
    payload: { key },
  });
}

function payloadKey(event: { payload: unknown }): string | null {
  const key = (event.payload as { key?: unknown } | null)?.key;
  return typeof key === "string" ? key : null;
}

async function withTempDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-recipe-filter-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  try {
    await fn(db);
  } finally {
    // Close the SQLite handle before removing the dir: on Windows an open
    // file can't be unlinked, so a lingering connection makes rmSync throw
    // EPERM. retryDelay/maxRetries ride out any residual transient lock.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
