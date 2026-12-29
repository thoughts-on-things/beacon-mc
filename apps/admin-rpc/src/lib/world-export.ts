// Build a downloadable `.tar.gz` of one world for "take my world home" —
// archive it, or load it into single-player. The bytes only ever live on the
// privileged side (admin-rpc mounts the world data + the backup repo; `web`
// does not), so the public tier streams this endpoint through rather than
// reading the world directly.
//
// Consistency is the crux. The *active* world is being written by the running
// server, so it is exported from an immutable snapshot (a clean point-in-time
// the backup save-flush already captured). An *inactive* on-disk world is not
// loaded by the server, so nothing is writing it and it streams straight off
// disk. Either way the producer streams immediately — no staging dir, no held
// autosave — so even a 20 GB world starts downloading at once instead of
// stalling a proxy while a copy is materialized.
//
// Engines: a restic snapshot is dumped as a tar and gzipped on the way out
// (world-only); a legacy tar-engine snapshot already sits on disk as a gzipped
// tar and is streamed byte-for-byte (carries the captured `config/` too).

import { createReadStream } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createGzip } from "node:zlib";
import type { Readable } from "node:stream";

import { resolveActiveWorldName } from "@beacon/shared/worlds-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { getBackupEngineConfig } from "@beacon/shared/backup-engine-service";

import type { DB } from "../db/client.js";
import {
  isValidWorldName,
  worldDirNames,
  worldExistsOnDisk,
} from "./worlds-fs.js";
import { listSnapshots, type SnapshotListing } from "./backup.js";
import { resolveRepoById } from "./backup-engine.js";
import type { Restic } from "./restic.js";
import { serverHost } from "./server-host/index.js";

// A failure with the HTTP status the public route should surface. 404 (no such
// world / snapshot), 409 (active world with no snapshot yet — guidance to take
// one), 400 (bad name), 500 (corrupt manifest references).
export class WorldExportError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "WorldExportError";
  }
}

export type WorldExport = {
  // `attachment` filename: `<world>.tar.gz` for a live export, or
  // `<world>-<snapshotId>.tar.gz` when it came from a snapshot.
  filename: string;
  // gzipped tarball, rooted at the world directory. Pipe straight to the
  // response. Errors (producer exited non-zero) surface as a stream `error`.
  stream: Readable;
  // Stops the producer + frees the stream. The route calls this when the
  // client disconnects so a killed download doesn't leave an orphan `tar` /
  // `restic` process running against the world.
  dispose: () => void;
};

export type WorldExportDeps = {
  db: DB;
  dataDir: string;
  backupsDir: string;
  restic: Restic;
};

export async function openWorldExport(
  deps: WorldExportDeps,
  input: { name: string; snapshotId?: string },
): Promise<WorldExport> {
  const { db, dataDir, backupsDir, restic } = deps;
  const { name } = input;
  if (!isValidWorldName(name)) {
    throw new WorldExportError(400, `invalid world name: ${name}`);
  }

  const activeName = resolveActiveWorldName(getManagedEnv(db));
  const isActive = name === activeName;
  // The active world must come from a snapshot (it is being written); a
  // specific snapshot can be requested for any world; everything else is a
  // dormant on-disk world we can read directly.
  const fromSnapshot = isActive || input.snapshotId != null;

  if (!fromSnapshot) {
    if (!(await worldExistsOnDisk(dataDir, name))) {
      throw new WorldExportError(404, `world '${name}' is not on disk`);
    }
    const dirs = await worldDirNames(dataDir, name);
    if (dirs.length === 0) {
      throw new WorldExportError(404, `world '${name}' has no data on disk`);
    }
    await serverHost().shareFiles(dirs.map((dir) => join(dataDir, dir)));
    return liveExport(dataDir, name, dirs);
  }

  // Full snapshots whose captured level dir is this world (the backup captures
  // the active level as `data/<levelName>`, and the active level name is the
  // world name).
  const listings = await listSnapshots(backupsDir);
  const fullForWorld = listings.filter(
    (l) =>
      l.manifest.kind === "full" &&
      l.manifest.world != null &&
      l.manifest.world.levelName === name,
  );

  const listing = input.snapshotId
    ? fullForWorld.find((l) => l.manifest.id === input.snapshotId)
    : fullForWorld
        .filter(hasRetrievableWorld)
        .sort((a, b) => b.manifest.createdAt - a.manifest.createdAt)[0];

  if (!listing) {
    if (input.snapshotId) {
      throw new WorldExportError(
        404,
        `no full snapshot '${input.snapshotId}' for world '${name}'`,
      );
    }
    throw new WorldExportError(
      409,
      isActive
        ? `'${name}' is the active world, so it can only be downloaded from a snapshot — ` +
          `take a full snapshot first, then download.`
        : `no full snapshot exists for world '${name}'`,
    );
  }
  // An explicitly-requested snapshot may exist as a manifest but have lost its
  // world bytes (a tar-engine archive deleted off disk — the snapshot listing
  // flags this as `archivePresent: false`). Refuse here, before any 200 is
  // sent, instead of streaming an empty/broken `.tar.gz`.
  if (!hasRetrievableWorld(listing)) {
    throw new WorldExportError(
      409,
      `snapshot '${listing.manifest.id}' has no retrievable world bytes ` +
        `(its archive is missing on disk)`,
    );
  }

  const world = listing.manifest.world!;
  const filenameBase = `${name}-${listing.manifest.id}`;

  if (world.engine === "tar") {
    // Legacy engine: the world (plus the captured `config/`) is already a
    // gzipped tar sibling. Stream it byte-for-byte — no work, fully consistent.
    return fileExport(
      join(backupsDir, world.archiveName),
      `${filenameBase}.tar.gz`,
    );
  }

  if (!world.resticSnapshotId || !world.repoId) {
    throw new WorldExportError(
      500,
      `snapshot '${listing.manifest.id}' is missing its restic references`,
    );
  }
  const config = getBackupEngineConfig(db);
  const repo = resolveRepoById(world.repoId, backupsDir, config);
  if (!repo) {
    throw new WorldExportError(
      500,
      `snapshot '${listing.manifest.id}' lives in an unknown backup repo '${world.repoId}'`,
    );
  }
  // restic recreated the world under its captured absolute path: `<dataDir>/<levelName>`.
  const absWorldDir = join(dataDir, world.levelName);
  const proc = restic.dumpTarStreamProcess(repo, {
    snapshotId: world.resticSnapshotId,
    dir: absWorldDir,
  });
  const gzip = createGzip();
  let stderr = "";
  proc.stderr.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 4096) stderr = stderr.slice(-4096);
  });
  proc.on("error", (err) => gzip.destroy(err));
  proc.on("close", (code) => {
    if (code != null && code !== 0) {
      gzip.destroy(
        new Error(`restic dump exited ${code}: ${stderr.trim() || "no detail"}`),
      );
    }
  });
  proc.stdout.pipe(gzip);
  return {
    filename: `${filenameBase}.tar.gz`,
    stream: gzip,
    dispose: () => {
      proc.kill("SIGKILL");
      gzip.destroy();
    },
  };
}

// Inactive on-disk world: `tar -czf -` the world's dimension folders. `-C
// dataDir` roots the archive at the world dir (e.g. `world/level.dat`), so it
// drops cleanly into another server or `.minecraft/saves`.
function liveExport(
  dataDir: string,
  name: string,
  dirs: string[],
): WorldExport {
  const proc = spawn("tar", ["-czf", "-", "-C", dataDir, ...dirs], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 4096) stderr = stderr.slice(-4096);
  });
  const stream = proc.stdout;
  proc.on("error", (err) => stream.destroy(err));
  proc.on("close", (code) => {
    if (code != null && code !== 0) {
      stream.destroy(
        new Error(`tar exited ${code}: ${stderr.trim() || "no detail"}`),
      );
    }
  });
  return {
    filename: `${name}.tar.gz`,
    stream,
    dispose: () => {
      proc.kill("SIGKILL");
      stream.destroy();
    },
  };
}

function fileExport(archivePath: string, filename: string): WorldExport {
  const stream = createReadStream(archivePath);
  return { filename, stream, dispose: () => stream.destroy() };
}

// Whether a full snapshot's world facet can actually be streamed: a tar-engine
// snapshot needs its sibling `.data.tar.gz` present on disk; a restic snapshot
// needs its repo + snapshot references. Mirrors what the snapshot listing
// surfaces as "Archive missing", so the download affordance and this endpoint
// agree on which snapshots are usable.
export function hasRetrievableWorld(listing: SnapshotListing): boolean {
  const world = listing.manifest.world;
  if (!world) return false;
  return world.engine === "tar"
    ? listing.archivePresent
    : world.resticSnapshotId != null && world.repoId != null;
}
