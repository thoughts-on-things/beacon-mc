import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  compareWorldToRequestedVersion,
  parseLevelDat,
  readWorldVersion,
} from "./level-dat.js";
import { buildLevelDat } from "./level-dat-fixture.js";

test("parseLevelDat reads version name + data version from gzipped NBT", () => {
  const raw = gzipSync(
    buildLevelDat({ dataVersion: 4189, versionName: "26.2", versionId: 4189, extraNoise: true }),
  );
  const info = parseLevelDat(raw);
  assert.ok(info);
  assert.equal(info.versionName, "26.2");
  assert.equal(info.dataVersion, 4189);
});

test("parseLevelDat reads uncompressed NBT too", () => {
  const raw = buildLevelDat({ dataVersion: 3953, versionName: "1.21.1" });
  const info = parseLevelDat(raw);
  assert.ok(info);
  assert.equal(info.versionName, "1.21.1");
  assert.equal(info.dataVersion, 3953);
});

test("parseLevelDat falls back to Version.Id when DataVersion is absent", () => {
  const raw = gzipSync(buildLevelDat({ versionName: "1.20.4", versionId: 3700 }));
  const info = parseLevelDat(raw);
  assert.ok(info);
  assert.equal(info.versionName, "1.20.4");
  assert.equal(info.dataVersion, 3700);
});

test("parseLevelDat returns null on garbage", () => {
  assert.equal(parseLevelDat(Buffer.from("not nbt at all")), null);
  assert.equal(parseLevelDat(Buffer.alloc(0)), null);
  assert.equal(parseLevelDat(gzipSync(Buffer.from([1, 2, 3, 4, 5]))), null);
});

test("parseLevelDat refuses a decompression bomb instead of buffering it", () => {
  // ~9 MB of zeros gzips to a few KB but expands past the reader's cap; the
  // output-length limit must reject it (→ null), not allocate gigabytes.
  const bomb = gzipSync(Buffer.alloc(9 * 1024 * 1024));
  assert.ok(bomb.length < 64 * 1024, "fixture really is a small gzip");
  assert.equal(parseLevelDat(bomb), null);
});

test("readWorldVersion reads a file, and returns null when missing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "leveldat-test-"));
  try {
    const p = join(dir, "level.dat");
    writeFileSync(p, gzipSync(buildLevelDat({ dataVersion: 4189, versionName: "26.2" })));
    const info = await readWorldVersion(p);
    assert.ok(info);
    assert.equal(info.versionName, "26.2");

    assert.equal(await readWorldVersion(join(dir, "nope.dat")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compareWorldToRequestedVersion classifies newer / older / equal / unknown", () => {
  assert.equal(
    compareWorldToRequestedVersion({ dataVersion: 4189, versionName: "26.2" }, "26.1.2"),
    "newer",
  );
  assert.equal(
    compareWorldToRequestedVersion({ dataVersion: 4180, versionName: "26.1.2" }, "26.2"),
    "older-or-equal",
  );
  assert.equal(
    compareWorldToRequestedVersion({ dataVersion: 4189, versionName: "26.2" }, "26.2"),
    "older-or-equal",
  );
  // Snapshot / unparseable world version → unknown (caller uses legacy guard).
  assert.equal(
    compareWorldToRequestedVersion({ dataVersion: 4190, versionName: "24w14a" }, "26.2"),
    "unknown",
  );
  assert.equal(
    compareWorldToRequestedVersion({ dataVersion: 4190, versionName: null }, "26.2"),
    "unknown",
  );
});
