import {
  envArrayToMap,
  getManagedEnv,
} from "@beacon/shared/managed-env-service";
import {
  loaderSupports,
  resolveActiveLoader,
  resolveEffectiveLoader,
} from "@beacon/shared/server-loader";
import { defineVerb } from "./registry.js";
import {
  getBackupSnapshot,
  getDirectorySize,
  getFilesystemUsage,
} from "../lib/disk-usage.js";
import { createDockerClient } from "../lib/docker.js";
import { serverHost } from "../lib/server-host/index.js";
import { getServerPerformance } from "../lib/server-performance.js";
import { queryMetrics } from "../lib/metrics-store.js";
import { getLiveLoader } from "../lib/live-container-env.js";
import { getReleaseStatus } from "../lib/releases.js";
import {
  cancelUpgrade,
  hostUpgradeHold,
  inspectSelf,
  readHelperLog,
  spawnUpgrade,
  upgradeStatusView,
} from "../lib/upgrade.js";
import { listHostBeacons } from "../lib/fleet.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";

export const ping = defineVerb("system.ping", async (_args, _ctx) => ({
  pong: true as const,
  ts: Date.now(),
}));

export const releaseStatus = defineVerb(
  "system.releaseStatus",
  async (_args, _ctx) => getReleaseStatus(),
);

export const upgradeStatus = defineVerb(
  "system.upgradeStatus",
  async (_args, _ctx) => upgradeStatusView(Date.now()),
);

// Multi-beacon visibility: sibling beacons on this host plus the host-wide
// upgrade lock. The Updates page renders this so "a web upgrade moves only
// this beacon" and "the host is busy upgrading beacon X" are explicit states
// instead of surprises.
export const hostFleet = defineVerb("system.hostFleet", async (_args, _ctx) => {
  // One beacon per container, and no Docker host to look at.
  if (!upgradesInPlace()) return { beacons: [], hostUpgrade: null };
  const docker = createDockerClient();
  const self = await inspectSelf(docker);
  const [beacons, hold] = await Promise.all([
    listHostBeacons(docker, self?.project ?? null),
    hostUpgradeHold(docker),
  ]);
  return {
    beacons,
    hostUpgrade:
      hold?.running === true
        ? { project: hold.project, target: hold.target }
        : null,
  };
});

// Emergency release of the upgrade lock (helper wedged past its deadlines,
// or an operator wants out). Ownership-checked inside cancelUpgrade.
export const cancelUpgradeVerb = defineVerb(
  "system.cancelUpgrade",
  async (_args, _ctx) => {
    const docker = createDockerClient();
    const self = await inspectSelf(docker);
    return cancelUpgrade({
      docker,
      project: self?.project ?? "beacon",
      now: Date.now(),
    });
  },
);

// Helper-log tail for the Updates UI failure view. The helper container is
// kept after failure precisely so this evidence survives.
export const upgradeLog = defineVerb("system.upgradeLog", async (_args, _ctx) => ({
  log: await readHelperLog(createDockerClient()),
}));

export const applyUpgrade = defineVerb(
  "system.applyUpgrade",
  async (args, ctx) => {
    const target = args.target.trim().replace(/^v/i, "");
    const now = Date.now();

    if (!upgradesInPlace()) {
      return {
        started: false,
        status: null,
        reason: `This beacon runs in the all-in-one image: upgrade by deploying the ${target} image tag on your platform.`,
      };
    }

    const view = upgradeStatusView(now);
    if (view.active) {
      return {
        started: false,
        status: view.status,
        reason: "An upgrade is already in progress.",
      };
    }
    if (getExecutor().isRunning()) {
      return {
        started: false,
        status: null,
        reason:
          "Another operation is running; try again once it finishes.",
      };
    }

    const releases = await getReleaseStatus();
    if (!releases.available) {
      return {
        started: false,
        status: null,
        reason: "Couldn't verify published releases right now; try again shortly.",
      };
    }
    const known = releases.releases.some((r) => r.version === target);
    if (!known) {
      return {
        started: false,
        status: null,
        reason: `${target} is not an available Beacon release to upgrade to.`,
      };
    }

    const previous =
      releases.current ?? (process.env.BEACON_VERSION?.trim() || "latest");
    const result = await spawnUpgrade({
      docker: createDockerClient(),
      target,
      previous,
      requestedByUserId: ctx.caller.userId,
      now,
    });
    if (!result.ok) {
      return {
        started: false,
        status: upgradeStatusView(Date.now()).status,
        reason: result.reason,
      };
    }
    return { started: true, status: result.status, reason: null };
  },
);

// Returns managed env overrides + a snapshot of the live container's
// resolved env. Used by the admin UI to render "current value" vs
// "managed override" so admins can see drift between `.env` and the
// running container, and what would change on a `lifecycle.recreate`.
export const managedEnv = defineVerb("system.managedEnv", async (_args, ctx) => {
  const overrides = getManagedEnv(ctx.db);
  try {
    const containerEnv = envArrayToMap((await serverHost().inspect()).env);
    return {
      overrides,
      containerEnv,
      containerAvailable: true,
      activeLoaderId: resolveEffectiveLoader(overrides, containerEnv).id,
    };
  } catch {
    return {
      overrides,
      containerEnv: {},
      containerAvailable: false,
      activeLoaderId: resolveActiveLoader(overrides).id,
    };
  }
});

// Performance + health sample for /admin/performance. The orchestrator
// caches + in-flight-dedupes server-side, so concurrent dashboard polls
// share one RCON + Docker round-trip.
export const performance = defineVerb(
  "system.performance",
  async (_args, _ctx) => getServerPerformance(),
);

// Persisted performance time series for one range. A pure DB read of the
// sampler's tables, so it's cheap enough to poll for the Live range. The
// loader fact (does it have the `tickMetrics` capability?) is resolved here,
// cheaply and cached, so the UI can gate the tick panels without a second
// round-trip.
export const metrics = defineVerb("system.metrics", async (args, ctx) => {
  let tpsSupported = false;
  let loaderLabel = "Unknown";
  try {
    const loader = await getLiveLoader();
    tpsSupported = loaderSupports(loader, "tickMetrics");
    loaderLabel = loader.label;
  } catch {
    /* loader unknown: fall back to "no tick telemetry" */
  }
  return queryMetrics(ctx.db, args.range, { tpsSupported, loaderLabel });
});

export const diskUsage = defineVerb("system.diskUsage", async (_args, _ctx) => {
  const dataPath = process.env.DATA_DIR ?? null;
  const backupsPath = process.env.BACKUPS_DIR ?? null;

  const [data, backups, dataFilesystem, backupsFilesystem] = await Promise.all([
    readDataSnapshot(dataPath),
    readBackupsSnapshot(backupsPath),
    readFilesystemSnapshot(dataPath),
    readFilesystemSnapshot(backupsPath),
  ]);
  const host = constrainedFilesystem(dataFilesystem, backupsFilesystem);

  return {
    data,
    backups,
    host,
    filesystems: {
      data: dataFilesystem,
      backups: backupsFilesystem,
    },
  };
});

type FilesystemUsageResult = Awaited<ReturnType<typeof readFilesystemSnapshot>>;

function constrainedFilesystem(
  dataFilesystem: FilesystemUsageResult,
  backupsFilesystem: FilesystemUsageResult,
): FilesystemUsageResult {
  const candidates = [dataFilesystem, backupsFilesystem].filter(
    (snap) => snap.available && snap.usedFraction != null,
  );
  if (candidates.length === 0) return dataFilesystem.available ? dataFilesystem : backupsFilesystem;
  return candidates.reduce((best, snap) => {
    if (snap.usedFraction == null || best.usedFraction == null) return best;
    if (snap.usedFraction > best.usedFraction) return snap;
    if (snap.usedFraction < best.usedFraction) return best;
    return (snap.availableBytes ?? Number.POSITIVE_INFINITY) <
      (best.availableBytes ?? Number.POSITIVE_INFINITY)
      ? snap
      : best;
  });
}

async function readDataSnapshot(path: string | null) {
  if (!path) {
    return {
      path: null,
      sizeBytes: null,
      available: false,
      computedAt: Date.now(),
    };
  }
  try {
    const snap = await getDirectorySize(path);
    return {
      path,
      sizeBytes: snap.sizeBytes,
      available: true,
      computedAt: snap.computedAt,
    };
  } catch {
    return {
      path,
      sizeBytes: null,
      available: false,
      computedAt: Date.now(),
    };
  }
}

async function readBackupsSnapshot(path: string | null) {
  if (!path) {
    return {
      path: null,
      sizeBytes: null,
      fileCount: null,
      latestAt: null,
      available: false,
      computedAt: Date.now(),
    };
  }
  try {
    const snap = await getBackupSnapshot(path);
    return {
      path,
      sizeBytes: snap.sizeBytes,
      fileCount: snap.fileCount,
      latestAt: snap.latestAt,
      available: true,
      computedAt: snap.computedAt,
    };
  } catch {
    return {
      path,
      sizeBytes: null,
      fileCount: null,
      latestAt: null,
      available: false,
      computedAt: Date.now(),
    };
  }
}

async function readFilesystemSnapshot(path: string | null) {
  if (!path) {
    return {
      path: null,
      totalBytes: null,
      usedBytes: null,
      freeBytes: null,
      availableBytes: null,
      usedFraction: null,
      available: false,
      computedAt: Date.now(),
    };
  }
  try {
    const snap = await getFilesystemUsage(path);
    return {
      path: snap.path,
      totalBytes: snap.totalBytes,
      usedBytes: snap.usedBytes,
      freeBytes: snap.freeBytes,
      availableBytes: snap.availableBytes,
      usedFraction: snap.usedFraction,
      available: true,
      computedAt: snap.computedAt,
    };
  } catch {
    return {
      path,
      totalBytes: null,
      usedBytes: null,
      freeBytes: null,
      availableBytes: null,
      usedFraction: null,
      available: false,
      computedAt: Date.now(),
    };
  }
}

// The Docker install upgrades itself (a helper container re-runs compose). In
// the all-in-one image the platform owns the container, so a new version is a
// new deploy of the image.
function upgradesInPlace(): boolean {
  return serverHost().kind === "docker";
}
