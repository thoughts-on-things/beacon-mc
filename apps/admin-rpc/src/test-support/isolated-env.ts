// Preloaded into every admin-rpc test process (`--import` in the `test`
// script). Production code falls back to the container's absolute mount points
// (`/mc-data`, `/map-output`, `/var/lib/beacon/vantage`) when their env var is
// unset, so a test that forgets to pass a root writes into the host's real
// directories — silently on a root dev box, where the write succeeds and later
// tests observe it, and invisibly on CI, where it fails with EACCES. Pointing
// the defaults at a per-process temp tree keeps the suite hermetic whichever
// host runs it, and whatever the developer's shell exports.
//
// DATA_DIR names a directory that does not exist yet, which is what a test
// that never set one used to see on CI. Tests that depend on the data dir's
// contents still create and point at their own.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "beacon-admin-rpc-test-"));

process.env.DATA_DIR = join(root, "mc-data");
process.env.MAP_OUTPUT_DIR = join(root, "map-output");
process.env.VANTAGE_HOME = join(root, "vantage");

process.on("exit", () => {
  rmSync(root, { recursive: true, force: true });
});
