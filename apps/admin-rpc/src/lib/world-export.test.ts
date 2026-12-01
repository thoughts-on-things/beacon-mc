import assert from "node:assert/strict";
import { test } from "node:test";

import { hasRetrievableWorld } from "./world-export.js";
import type { SnapshotListing } from "./backup.js";

// `hasRetrievableWorld` reads only `manifest.world` + `archivePresent`, so a
// focused listing stub is enough to pin the "can this snapshot actually be
// streamed" gate that keeps a missing-archive snapshot from sending a 200.
function listing(
  world: Record<string, unknown> | null,
  archivePresent: boolean,
): SnapshotListing {
  return {
    manifest: { world },
    archivePresent,
    archiveBytes: 0,
  } as unknown as SnapshotListing;
}

test("hasRetrievableWorld requires a present file for a tar-engine snapshot", () => {
  assert.equal(
    hasRetrievableWorld(listing({ engine: "tar" }, true)),
    true,
  );
  // Manifest exists but the `.data.tar.gz` was deleted off disk.
  assert.equal(
    hasRetrievableWorld(listing({ engine: "tar" }, false)),
    false,
  );
});

test("hasRetrievableWorld requires repo + snapshot refs for a restic snapshot", () => {
  // restic snapshots have no sibling file (archivePresent is false) but are
  // retrievable via the repo.
  assert.equal(
    hasRetrievableWorld(
      listing(
        { engine: "restic", resticSnapshotId: "abc", repoId: "local" },
        false,
      ),
    ),
    true,
  );
  assert.equal(
    hasRetrievableWorld(
      listing({ engine: "restic", resticSnapshotId: null, repoId: "local" }, false),
    ),
    false,
  );
});

test("hasRetrievableWorld is false for a config-only snapshot", () => {
  assert.equal(hasRetrievableWorld(listing(null, false)), false);
});
