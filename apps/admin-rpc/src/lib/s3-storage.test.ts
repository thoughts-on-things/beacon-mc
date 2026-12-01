import assert from "node:assert/strict";
import { test } from "node:test";

import type { BackupRemote } from "@beacon/shared/backup-remotes-service";

import { s3ObjectKey } from "./s3-storage.js";

const remote: BackupRemote = {
  id: "r1",
  label: "R2",
  enabled: true,
  provider: "Cloudflare",
  bucket: "mc-backups",
  endpoint: "https://acct.r2.cloudflarestorage.com",
  region: "",
  prefix: "world/nightly",
  accessKeyId: "AK",
  secretAccessKey: "SK",
};

test("s3ObjectKey joins the prefix and file name", () => {
  assert.equal(
    s3ObjectKey(remote, "world-20260517.tar.gz"),
    "world/nightly/world-20260517.tar.gz",
  );
});

test("s3ObjectKey is just the file name when no prefix is set", () => {
  assert.equal(
    s3ObjectKey({ ...remote, prefix: "" }, "world.tar.gz"),
    "world.tar.gz",
  );
});

test("s3ObjectKey collapses stray slashes in the prefix", () => {
  assert.equal(
    s3ObjectKey({ ...remote, prefix: "/world//nightly/" }, "w.tar.gz"),
    "world/nightly/w.tar.gz",
  );
});
