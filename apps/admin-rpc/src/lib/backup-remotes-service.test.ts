import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  deleteBackupRemote,
  getBackupRemote,
  getBackupRemotes,
  redactRemote,
  saveRemoteInputSchema,
  upsertBackupRemote,
} from "@beacon/shared/backup-remotes-service";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-remotes-"));
  const path = join(dir, "test.sqlite");
  runMigrations(path);
  const db = createDb(path);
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

const s3Input = saveRemoteInputSchema.parse({
  label: "Backblaze B2",
  provider: "Backblaze",
  bucket: "mc-backups",
  endpoint: "https://s3.us-west.backblazeb2.com",
  prefix: "world",
  accessKeyId: "keyid-123",
  secretAccessKey: "supersecret",
});

const r2Input = saveRemoteInputSchema.parse({
  label: "Cloudflare R2",
  provider: "Cloudflare",
  bucket: "mc-r2",
  endpoint: "https://acct.r2.cloudflarestorage.com",
  accessKeyId: "r2-key",
  secretAccessKey: "r2-secret",
});

test("getBackupRemotes returns an empty list when nothing is stored", () => {
  const { db, cleanup } = withDb();
  try {
    assert.deepEqual(getBackupRemotes(db), []);
  } finally {
    cleanup();
  }
});

test("upsertBackupRemote creates a remote with a generated id", () => {
  const { db, cleanup } = withDb();
  try {
    const created = upsertBackupRemote(db, s3Input);
    assert.ok(created.id, "a remote id was generated");
    const all = getBackupRemotes(db);
    assert.equal(all.length, 1);
    assert.equal(all[0]?.id, created.id);
    assert.equal(all[0]?.bucket, "mc-backups");
  } finally {
    cleanup();
  }
});

test("redactRemote strips the secret but keeps the access key id", () => {
  const { db, cleanup } = withDb();
  try {
    const created = upsertBackupRemote(db, s3Input);
    const redacted = redactRemote(created);
    assert.equal(redacted.accessKeyId, "keyid-123");
    assert.equal(redacted.hasSecretAccessKey, true);
    // The plaintext secret must not appear anywhere on the wire shape.
    assert.ok(!JSON.stringify(redacted).includes("supersecret"));
  } finally {
    cleanup();
  }
});

test("editing with an empty secret keeps the stored credential", () => {
  const { db, cleanup } = withDb();
  try {
    const created = upsertBackupRemote(db, s3Input);
    const edited = upsertBackupRemote(db, {
      ...s3Input,
      id: created.id,
      label: "Renamed",
      secretAccessKey: "",
    });
    assert.equal(edited.secretAccessKey, "supersecret");
    assert.equal(edited.label, "Renamed");
    assert.equal(getBackupRemotes(db).length, 1, "edit updates in place");
  } finally {
    cleanup();
  }
});

test("editing with a new secret replaces the stored credential", () => {
  const { db, cleanup } = withDb();
  try {
    const created = upsertBackupRemote(db, s3Input);
    const edited = upsertBackupRemote(db, {
      ...s3Input,
      id: created.id,
      secretAccessKey: "rotated",
    });
    assert.equal(edited.secretAccessKey, "rotated");
  } finally {
    cleanup();
  }
});

test("creating a remote without a secret is rejected", () => {
  const { db, cleanup } = withDb();
  try {
    assert.throws(
      () => upsertBackupRemote(db, { ...s3Input, secretAccessKey: "" }),
      /secret access key is required/,
    );
  } finally {
    cleanup();
  }
});

test("editing a remote with an unknown id is rejected", () => {
  const { db, cleanup } = withDb();
  try {
    assert.throws(
      () => upsertBackupRemote(db, { ...s3Input, id: "does-not-exist" }),
      /no backup remote with id/,
    );
  } finally {
    cleanup();
  }
});

test("deleteBackupRemote removes only the target remote", () => {
  const { db, cleanup } = withDb();
  try {
    const a = upsertBackupRemote(db, s3Input);
    const b = upsertBackupRemote(db, r2Input);
    assert.equal(deleteBackupRemote(db, a.id), true);
    assert.equal(deleteBackupRemote(db, a.id), false, "second delete is a no-op");
    const remaining = getBackupRemotes(db);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.id, b.id);
    assert.ok(getBackupRemote(db, b.id));
  } finally {
    cleanup();
  }
});
