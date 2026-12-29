// Snapshot restore: "switch to this snapshot".
//
// A restore is scoped: the admin chooses to bring back the World facet,
// the Config facet, or both. Because the two facets are independent:
//
//   - World + Config: a full swap to that saved server.
//   - Config only    : apply that loader/mods/settings recipe while
//                        the current map keeps playing.
//   - World only     : roll the map back, leave config untouched.
//
// Snapshots are immutable. A restore never edits a snapshot; instead it
// first takes a fresh `pre-restore` safety snapshot of the *current*
// state (on by default, skippable) so the switch is reversible.
//
// World swap mechanics are O(1) and reversible: the live `world/` (and
// `config/`) directories are renamed aside to `<name>.bak-<stamp>`, the
// snapshot archive is extracted in their place, and the aside copies are
// removed only once the whole operation succeeds. Any failure renames
// them back.

import { spawn } from "node:child_process";
import { access, mkdir, rename, rm } from "node:fs/promises";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import {
  isEnforcedEnvKey,
  isProtectedEnvKey,
} from "@beacon/shared/server-env-spec";
import { captureCurrentAsLoadoutInput } from "@beacon/shared/loadouts";
import {
  selectionFromEnv,
  serializeServerModsSelection,
} from "@beacon/shared/server-mods-service";
import {
  getActiveLoadoutId,
  getLoadout,
  saveLoadout,
} from "@beacon/shared/loadouts-service";
import { compareMinecraftReleaseVersions } from "@beacon/shared/minecraft-version";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";
import type { SnapshotManifest } from "@beacon/shared/snapshot-manifest";
import { backupStamp } from "./backup.js";
import { getLiveContainerEnv } from "./live-container-env.js";
import {
  compareWorldToRequestedVersion,
  readWorldVersionForLevel,
} from "./level-dat.js";
import {
  lifecycleRecreateHandler,
  lifecycleStartHandler,
  lifecycleStopHandler,
  runWarningPhase,
} from "./operations-executor.js";
import { resetVantageOutput } from "./vantage-output.js";
import { sanitizeWorldForBoot } from "./world-symlinks.js";
import type {
  OperationContext,
  OperationHandler,
} from "./operations-executor.js";
import { getSnapshot } from "./snapshot-store.js";

const EXTRACT_TIMEOUT_MS = 30 * 60 * 1000;

// Extracts a snapshot archive into `destDir`. Injected so the handler
// stays unit-testable without a real `tar`.
export type SnapshotExtractor = (input: {
  archivePath: string;
  destDir: string;
  log: (message: string) => void;
}) => Promise<void>;

const defaultSnapshotExtractor: SnapshotExtractor = ({
  archivePath,
  destDir,
}) =>
  new Promise<void>((resolve, reject) => {
    const proc = spawn("tar", ["-xzf", archivePath, "-C", destDir], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`tar extract timed out after ${EXTRACT_TIMEOUT_MS}ms`));
    }, EXTRACT_TIMEOUT_MS);
    proc.stderr.on("data", (c) => {
      stderr += c.toString("utf8");
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`tar extract exited ${code}: ${stderr.trim()}`));
    });
  });

// Restores a restic snapshot's files beneath `stagingDir` (same filesystem as
// the data dir) and returns the directory whose children are the captured rel
// paths. The handler then renames those into place over the live world.
//
// `sourceRemoteId` selects which repo holds the bytes: absent ⇒ the local repo
// (the snapshot's `resticSnapshotId`); present ⇒ a saved remote repo, where the
// snapshot is resolved by its `beaconId` tag because `restic copy` re-IDs
// snapshots, so the local id is meaningless there.
export type ResticMaterialize = (input: {
  beaconId: string;
  resticSnapshotId: string;
  repoId: string;
  sourceRemoteId?: string;
  stagingDir: string;
  log: (message: string) => void;
}) => Promise<string>;

export type SnapshotRestoreArgs = {
  snapshotId: string;
  restoreWorld: boolean;
  restoreConfig: boolean;
  // Take a `pre-restore` safety snapshot of current state first.
  safetySnapshot: boolean;
  // After a config restore, sync the active loadout to the restored state.
  reconcileLoadout?: boolean;
  // Disaster recovery: the manifest is carried inline (it isn't on local disk
  // yet) and `sourceRemoteId` names the saved remote repo to pull the world
  // from. When absent, the snapshot is read from the local sidecar + repo.
  manifest?: SnapshotManifest;
  sourceRemoteId?: string;
  // Operator override for the version-downgrade guard. Only the string-based
  // heuristics are overridable: a restore whose world is physically newer than
  // the version it would boot is refused regardless (it cannot load).
  allowUnsafeVersionDowngrade?: boolean;
  reason?: string | null;
  delaySeconds?: number;
  warningMessage?: string;
};

export type SnapshotRestoreHandlerOptions = {
  dataDir: string;
  backupsDir: string;
  // The `snapshot.create` handler: reused for the safety snapshot.
  backupCreateHandler: OperationHandler;
  extractor?: SnapshotExtractor;
  // Materializes a restic-engine snapshot's captured paths under `stagingDir`
  // and returns the directory whose immediate children are the captured rel
  // paths (`world`, `config`). Injected so the restore flow is unit-testable
  // without a real restic; only called for `engine === "restic"`.
  resticMaterialize?: ResticMaterialize;
  // Clears stale Vantage tiles after a world swap so `/map` does not
  // render the previous world. Best-effort. Injected for tests.
  clearMapOutput?: (dataDir: string) => Promise<void>;
  // Lifecycle handlers: injected so the restore flow is unit-testable
  // without a real Docker socket. Default to the real ones.
  stopHandler?: OperationHandler;
  recreateHandler?: OperationHandler;
  startHandler?: OperationHandler;
  now?: () => Date;
};

// Best-effort removal of Vantage's rendered tile cache. The embedded CLI writes
// to MAP_OUTPUT_DIR, not the Minecraft data dir; clearing settings + maps
// prevents `/map` from showing the previous world while the restored world
// re-renders.
const defaultClearMapOutput = async (_dataDir: string): Promise<void> => {
  await resetVantageOutput();
};

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export function makeSnapshotRestoreHandler(
  opts: SnapshotRestoreHandlerOptions,
): OperationHandler {
  const extractor = opts.extractor ?? defaultSnapshotExtractor;
  const resticMaterialize: ResticMaterialize =
    opts.resticMaterialize ??
    (async () => {
      throw new Error(
        "this snapshot uses the restic engine, but the restic restore path is not wired",
      );
    });
  const clearMapOutput = opts.clearMapOutput ?? defaultClearMapOutput;
  const stopHandler = opts.stopHandler ?? lifecycleStopHandler;
  const recreateHandler = opts.recreateHandler ?? lifecycleRecreateHandler;
  const startHandler = opts.startHandler ?? lifecycleStartHandler;
  const now = opts.now ?? (() => new Date());

  return async (ctx): Promise<unknown> => {
    const args = (ctx.args ?? {}) as Partial<SnapshotRestoreArgs>;
    const snapshotId = args.snapshotId;
    if (!snapshotId) throw new Error("restore requires a snapshotId");

    const restoreWorld = args.restoreWorld !== false;
    const restoreConfig = args.restoreConfig !== false;
    if (!restoreWorld && !restoreConfig) {
      throw new Error(
        "restore scope is empty: choose World, Config, or both",
      );
    }

    // For a remote (disaster-recovery) restore the manifest is carried inline
    // and the world bytes live in the remote repo; otherwise read the local
    // sidecar + repo.
    const fromRemote = Boolean(args.sourceRemoteId && args.manifest);
    let manifest: SnapshotManifest;
    let localArchivePresent = true;
    if (fromRemote) {
      manifest = args.manifest as SnapshotManifest;
    } else {
      const listing = await getSnapshot(opts.backupsDir, snapshotId);
      if (!listing) {
        throw new Error(`snapshot '${snapshotId}' no longer exists`);
      }
      manifest = listing.manifest;
      localArchivePresent = listing.archivePresent;
    }

    // Validate the scope against what the snapshot actually carries. Config-only
    // first (clearest message), then local-archive presence (skipped for a
    // remote restore — presence is the remote repo's concern).
    if (restoreWorld) {
      if (!manifest.world) {
        throw new Error(
          "this snapshot is config-only: it has no world to restore",
        );
      }
      if (!fromRemote && !localArchivePresent) {
        throw new Error(
          "this snapshot's world archive is missing from disk: it cannot be restored",
        );
      }
    }

    // Pre-flight the downgrade guard from the manifest BEFORE the expensive
    // world pull/swap, for a WORLD+CONFIG restore that records its world's real
    // version (v3+): the snapshot boots its own world on its own configured
    // VERSION, so a world newer than that can never load — fail fast with an
    // actionable message instead of swapping gigabytes and rolling back after a
    // crash-loop. Not gated on the operator override (no override makes an older
    // server load a newer world). Excluded here:
    //  - world-only: it boots on the LIVE container's version, which can differ
    //    from any env row (the very drift this PR fights), so it's judged by the
    //    post-swap on-disk backstop below against the live world's real version;
    //  - a snapshot whose managedEnv has no VERSION: the recreate keeps the
    //    current pin, so we can't pre-judge it — the recreate's on-disk guard does.
    if (restoreWorld && restoreConfig && manifest.world?.versionName) {
      const bootVersion = (manifest.server.managedEnv.VERSION ?? "").trim();
      const rel =
        bootVersion.length > 0
          ? compareWorldToRequestedVersion(
              {
                dataVersion: manifest.world.dataVersion,
                versionName: manifest.world.versionName,
              },
              bootVersion,
            )
          : "unknown";
      if (rel === "newer") {
        throw new Error(
          `This snapshot can't be restored as-is: its world is Minecraft ${manifest.world.versionName}, ` +
            `newer than the ${bootVersion} server it would boot on (the snapshot's own configured VERSION). ` +
            "Minecraft can't load a world on a server older than the one that last wrote it. " +
            `Restore the World only onto a server running ${manifest.world.versionName} or newer, or pick a snapshot whose world matches its configured version.`,
        );
      }
    }
    ctx.log(
      "info",
      `restoring snapshot ${snapshotId}` +
        ` (${[restoreWorld && "world", restoreConfig && "config"]
          .filter(Boolean)
          .join(" + ")})`,
    );

    // 1. Warn players.
    await runWarningPhase(
      ctx,
      args.delaySeconds
        ? { delaySeconds: args.delaySeconds, warningMessage: args.warningMessage }
        : null,
      "restore",
    );

    // 2. Safety snapshot of current state: the undo point. Its scope
    //    mirrors the restore scope: a config-only restore only needs a
    //    config-only safety snapshot to be reversible.
    if (args.safetySnapshot !== false) {
      ctx.phase("safety-snapshot", 0.08);
      ctx.log("info", "capturing a pre-restore safety snapshot of the current server");
      await opts.backupCreateHandler({
        ...ctx,
        args: {
          kind: restoreWorld ? "full" : "config",
          trigger: "pre-restore",
          name: `Before restore: ${manifest.name ?? snapshotId}`,
        },
      });
    } else {
      ctx.log("warn", "safety snapshot skipped at the admin's request");
    }

    // 3. Stop the container before touching world files on disk. Only
    //    needed when the world is being swapped; a config-only restore
    //    lets the recreate handler do its own stop/start.
    if (restoreWorld) {
      ctx.phase("stopping", 0.25);
      await stopHandler({ ...ctx, args: {} });
    }

    // A world-only restore keeps the current jar and never runs the recreate's
    // on-disk downgrade guard (it just starts the container). Capture the active
    // world's real version now, before the swap, as a floor: the running server
    // can load at least the world it currently runs, so a swapped-in world newer
    // than that floor cannot boot. Authoritative and env-independent (read from
    // level.dat), so it also covers pre-v3 snapshots the manifest pre-flight
    // can't. (World+config restores are covered by the recreate guard instead.)
    //
    // Resolve the active level the way capture does — from the effective env
    // (live container ∪ managed), not the managed cache alone. When LEVEL is set
    // via compose/.env rather than Beacon-managed state the managed cache lacks
    // it and would wrongly default to "world", checking the wrong level.dat while
    // the container restarts on its real custom level.
    const isWorldOnlyRestore = restoreWorld && !restoreConfig;
    const activeLevel = isWorldOnlyRestore
      ? resolveActiveWorldName({
          ...(await getLiveContainerEnv()),
          ...getManagedEnv(ctx.db),
        })
      : "world"; // unused unless world-only
    const preSwapActiveVersion = isWorldOnlyRestore
      ? await readWorldVersionForLevel(opts.dataDir, activeLevel)
      : null;

    // 4. Swap the world. Rename the live directories aside (O(1)), put the
    //    snapshot's bytes in their place, clear the map cache. The "put
    //    in place" step is engine-specific:
    //      - tar   : extract the archive straight into dataDir.
    //      - restic: restore into a staging dir on the same filesystem, then
    //                rename each captured path into place (still O(1) swaps).
    //    Both share the rename-aside + rollback so a failure leaves the server
    //    able to boot on its old world.
    const swapped: { live: string; aside: string }[] = [];
    let resticStagingDir: string | null = null;
    if (restoreWorld && manifest.world) {
      ctx.phase("restoring-world", 0.4);
      const stamp = backupStamp(now());
      const world = manifest.world;
      try {
        if (world.engine === "restic") {
          if (!world.resticSnapshotId || !world.repoId) {
            throw new Error("restic snapshot is missing its repo reference");
          }
          const staging = `${opts.dataDir}/.restore-staging-${stamp}`;
          await mkdir(staging, { recursive: true });
          resticStagingDir = staging;
          ctx.log(
            "info",
            fromRemote
              ? "pulling the world from the remote repository"
              : `restoring restic snapshot ${world.resticSnapshotId.slice(0, 8)}`,
          );
          const materializedRoot = await resticMaterialize({
            beaconId: manifest.id,
            resticSnapshotId: world.resticSnapshotId,
            repoId: world.repoId,
            sourceRemoteId: args.sourceRemoteId,
            stagingDir: staging,
            log: (m) => ctx.log("warn", m),
          });
          for (const rel of world.archivePaths) {
            const live = `${opts.dataDir}/${rel}`;
            if (await pathExists(live)) {
              const aside = `${live}.bak-${stamp}`;
              await rename(live, aside);
              swapped.push({ live, aside });
              ctx.log("info", `moved ${rel}/ aside to ${rel}.bak-${stamp}`);
            }
            await rename(`${materializedRoot}/${rel}`, live);
          }
        } else {
          for (const rel of world.archivePaths) {
            const live = `${opts.dataDir}/${rel}`;
            if (await pathExists(live)) {
              const aside = `${live}.bak-${stamp}`;
              await rename(live, aside);
              swapped.push({ live, aside });
              ctx.log("info", `moved ${rel}/ aside to ${rel}.bak-${stamp}`);
            }
          }
          ctx.log("info", `extracting ${world.archiveName}`);
          await extractor({
            archivePath: `${opts.backupsDir}/${world.archiveName}`,
            destDir: opts.dataDir,
            log: (m) => ctx.log("warn", m),
          });
        }
        await ctx.host.shareFiles(world.archivePaths.map((rel) => `${opts.dataDir}/${rel}`));
        await clearMapOutput(opts.dataDir).catch((err) => {
          ctx.log(
            "warn",
            `could not clear the map tile cache: ${
              err instanceof Error ? err.message : String(err)
            }: /map may show stale terrain until it re-renders`,
          );
        });
      } catch (err) {
        // Roll the swap back so the server can boot on its old world.
        ctx.log("error", "world restore failed: rolling back the swap");
        await rollbackSwap(ctx, swapped);
        if (resticStagingDir) {
          await rm(resticStagingDir, { recursive: true, force: true }).catch(() => {});
        }
        throw err instanceof Error
          ? err
          : new Error(`world restore failed: ${String(err)}`);
      }
      // Success: drop the restic staging dir (its contents were renamed out).
      if (resticStagingDir) {
        await rm(resticStagingDir, { recursive: true, force: true }).catch(() => {});
      }

      // Strip the restored world's in-world symlinks (MC 26.x won't load a world
      // with symlinks). A world+config restore re-sanitises in the recreate
      // below; a world-only restore boots via the start handler — its only
      // coverage is here.
      const restoredLevel = isWorldOnlyRestore
        ? activeLevel
        : resolveActiveWorldName(manifest.server.managedEnv);
      await sanitizeWorldForBoot(opts.dataDir, restoredLevel, ctx.log);
    }

    // 5. Apply the config: recreate the container with the snapshot's
    //    managed env (loader, version, memory, server.properties, mods).
    //    For a world-only restore there is no env change, so the
    //    container just needs to come back up.
    try {
      if (restoreConfig) {
        ctx.phase("applying-config", 0.6);
        const envOverrides = buildConfigPatch(ctx, manifest);
        await recreateHandler({
          ...ctx,
          args: {
            reason: args.reason ?? `restore snapshot ${snapshotId}`,
            envOverrides,
            // The snapshot's captured config is authoritative — a full
            // managed-env replace — so it bypasses the active-loadout derive +
            // write-through rather than being folded into the loadout (which
            // would leave the loadout diverged from the restored state).
            // bypassLoadout also forces the recreate: the world bytes were
            // swapped, so the container must reload even on an identical env.
            bypassLoadout: true,
            // The snapshot's OWN world is swapped in before this recreate, so the
            // guard's legacy "live VERSION vs snapshot VERSION" heuristic asks the
            // wrong question (the live world is being discarded) — and it falsely
            // blocks an older snapshot whose world version can't be read/ordered
            // (snapshot/non-vanilla worlds, missing level.dat). Bypass that
            // string heuristic, as the restore always did. The on-disk guard
            // still reads the swapped-in world's real level.dat and refuses —
            // un-bypassably — a world physically newer than the jar, so the only
            // dangerous case stays caught. (Config-only restores keep the guard:
            // they boot the existing live world, so live-vs-requested is right.)
            allowUnsafeVersionDowngrade:
              restoreWorld || (args.allowUnsafeVersionDowngrade ?? false),
          },
        });
      } else if (restoreWorld) {
        // World-only: the same jar must load the swapped-in world. Refuse (→
        // rolled back by the catch below) when the restored active world is
        // newer than the floor captured before the swap — the running server
        // can't load it. Worlds with an unorderable (snapshot) version are left
        // to the start attempt, mirroring the recreate guard's fallthrough.
        if (preSwapActiveVersion?.versionName) {
          const postSwap = await readWorldVersionForLevel(opts.dataDir, activeLevel);
          if (
            postSwap?.versionName &&
            (compareMinecraftReleaseVersions(
              postSwap.versionName,
              preSwapActiveVersion.versionName,
            ) ?? 0) > 0
          ) {
            throw new Error(
              `Restored world '${activeLevel}' is Minecraft ${postSwap.versionName}, newer than the ` +
                `${preSwapActiveVersion.versionName} this server last ran — it can't load on the current ` +
                "version. Restore a world that matches, or upgrade the server first.",
            );
          }
        }
        ctx.phase("starting", 0.6);
        await startHandler({ ...ctx, args: {} });
      }
    } catch (err) {
      // The server failed to come back. Roll the world swap back so a
      // retry / the safety snapshot starts from a known state.
      if (swapped.length > 0) {
        ctx.log(
          "error",
          "server did not come back after the config change: rolling back the world swap",
        );
        await rollbackSwap(ctx, swapped);
      }
      throw err;
    }

    // 5.5. Reconcile the active loadout to the restored config so it isn't left
    //      showing as drifted ("not applied"). The restore applied the
    //      snapshot's env authoritatively (bypassLoadout), so without this the
    //      active loadout would lie until the admin clicked "Import live
    //      changes" — the central post-restore confusion. Best-effort: the
    //      restore already succeeded, so a loadout-sync hiccup only warns.
    if (restoreConfig && args.reconcileLoadout !== false) {
      try {
        const activeId = getActiveLoadoutId(ctx.db);
        const active = activeId ? getLoadout(ctx.db, activeId) : null;
        if (active) {
          const env = manifest.server.managedEnv;
          const input = captureCurrentAsLoadoutInput(
            {
              name: active.name,
              description: active.description ?? null,
              managedEnv: env,
              worldName: env.LEVEL ?? active.worldName,
              // Reassemble the selection from EVERY provider bucket the
              // snapshot captured; reading only MODRINTH_PROJECTS would
              // drop restored CurseForge mods from the loadout, and the
              // next activation would then uninstall them.
              modsEnv: serializeServerModsSelection(selectionFromEnv(env)),
            },
            active.createdByUserId ?? null,
          );
          // saveLoadout merges client-pack/modConfig forward when omitted, so
          // only the config facet (loader/version/env/world/mods) is updated.
          saveLoadout(ctx.db, { ...input, id: active.id });
          ctx.log(
            "info",
            `active loadout '${active.name}' updated to match the restored config`,
          );
        }
      } catch (err) {
        ctx.log(
          "warn",
          `could not reconcile the active loadout (restore still succeeded): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // 6. Success: drop the aside copies. The safety snapshot is the
    //    durable undo; the bulky `.bak-` directories are not needed.
    for (const { aside } of swapped) {
      await rm(aside, { recursive: true, force: true }).catch(() => {});
    }

    ctx.phase("done", 1);
    ctx.log("info", `restore of snapshot ${snapshotId} complete`);
    return {
      snapshotId,
      restoredWorld: restoreWorld,
      restoredConfig: restoreConfig,
      safetySnapshot: args.safetySnapshot !== false,
    };
  };
}

// Restores the live directories from their `.bak-` copies. Best-effort:
// a failed rollback is logged, not thrown, so the original error from
// the caller is what surfaces.
async function rollbackSwap(
  ctx: OperationContext,
  swapped: { live: string; aside: string }[],
): Promise<void> {
  for (const { live, aside } of swapped) {
    try {
      await rm(live, { recursive: true, force: true });
      await rename(aside, live);
      ctx.log("info", `rolled back ${live}`);
    } catch (err) {
      ctx.log(
        "error",
        `could not roll back ${live}: ${
          err instanceof Error ? err.message : String(err)
        }: restore the .bak- directory by hand`,
      );
    }
  }
}

// Builds the env patch that re-applies a snapshot's config. The patch
// fully *replaces* the managed-env layer: the snapshot's keys are set,
// and any key the current server manages but the snapshot does not is
// cleared (empty value ⇒ `patchManagedEnv` deletes it). The snapshot's mod
// list becomes authoritative because the global `REMOVE_OLD_MODS` invariant
// (ENFORCED_ENV) wipes the previous jars on every recreate — no per-op flag
// needed.
function buildConfigPatch(
  ctx: OperationContext,
  manifest: SnapshotManifest,
): Record<string, string> {
  const snapEnv = manifest.server.managedEnv;
  const currentManaged = getManagedEnv(ctx.db);
  // Enforced invariants (whitelist / online-mode / mod hygiene) are force-applied
  // on every recreate by applyEnforcedEnv and hard-rejected by
  // validateEnvOverrides; protected keys (EULA, RCON_*) are compose-owned and
  // likewise rejected. Neither belongs in a managed-env override. Snapshots
  // captured by older builds — whose allowlist still carried these keys — folded
  // them into managedEnv, so a restore from the remote repo (DR / new server)
  // would spread them into the patch and bounce off the recreate guard. Skip
  // them on both sides, mirroring buildLoadout / captureCurrentAsLoadoutInput.
  const isOwnedKey = (key: string): boolean =>
    isEnforcedEnvKey(key) || isProtectedEnvKey(key);
  const patch: Record<string, string> = {};
  for (const [key, value] of Object.entries(snapEnv)) {
    if (isOwnedKey(key)) continue;
    patch[key] = value;
  }
  for (const key of Object.keys(currentManaged)) {
    if (key in patch) continue;
    if (isOwnedKey(key)) continue;
    // Snapshots taken before TYPE/VERSION always rode the managed layer may
    // not carry the pins. Under full env derivation a cleared pin would boot
    // itzg's defaults (vanilla LATEST) instead of what the snapshot ran, so a
    // silent snapshot means "keep the pins the server currently runs".
    if (key === "TYPE" || key === "VERSION") continue;
    patch[key] = "";
  }
  return patch;
}
