import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { shareOwnedFiles } from "./share-files.js";

const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

test(
  "shareOwnedFiles opens private files to the group and leaves the rest alone",
  { skip: process.platform === "win32" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "share-files-"));
    try {
      const world = join(dir, "world");
      const outside = join(dir, "outside");
      mkdirSync(join(world, "players"), { recursive: true });
      for (const [path, bits] of [
        [join(world, "level.dat"), 0o600],
        [join(world, "players", "a.dat"), 0o644],
        [outside, 0o600],
      ] as const) {
        writeFileSync(path, "x");
        chmodSync(path, bits);
      }
      chmodSync(join(world, "players"), 0o700);
      symlinkSync(outside, join(world, "link"));

      const owner = { uid: process.getuid!(), gid: process.getgid!() };
      await shareOwnedFiles([world, join(dir, "missing")], owner);

      assert.equal(mode(join(world, "level.dat")), "660");
      assert.equal(mode(join(world, "players", "a.dat")), "664");
      assert.equal(mode(join(world, "players")), "770");
      assert.equal(mode(outside), "600");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
