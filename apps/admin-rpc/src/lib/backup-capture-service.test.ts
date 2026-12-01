import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import {
  getBackupCaptureConfig,
  setBackupCaptureConfig,
} from "@beacon/shared/backup-capture-service";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "capture-db-"));
  runMigrations(join(dir, "db.sqlite"));
  const db = createDb(join(dir, "db.sqlite"));
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw
      // EPERM. retryDelay/maxRetries ride out any residual transient lock.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test("capture config defaults to skipping regenerable caches and round-trips", () => {
  const { db, cleanup } = withDb();
  try {
    // Default before anything is written: skip on (safe — only matches caches).
    assert.equal(getBackupCaptureConfig(db).skipRegenerableCaches, true);
    // Opt out persists…
    assert.equal(
      setBackupCaptureConfig(db, { skipRegenerableCaches: false })
        .skipRegenerableCaches,
      false,
    );
    assert.equal(getBackupCaptureConfig(db).skipRegenerableCaches, false);
    // …and back on.
    setBackupCaptureConfig(db, { skipRegenerableCaches: true });
    assert.equal(getBackupCaptureConfig(db).skipRegenerableCaches, true);
  } finally {
    cleanup();
  }
});
