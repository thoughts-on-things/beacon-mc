import { join } from "node:path";

import { getMapConfig, type MapConfigDb } from "@beacon/shared/map-config-service";
import {
  servedMapDimensions,
  type MapDimensionDescriptor,
  type MapDimensionMode,
} from "@beacon/shared/map-dimensions";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";

import { readWorldVersionForLevel } from "./level-dat.js";
import { liveLoaderSupports } from "./live-container-env.js";
import { collectFocusPoints, writeFocusFile } from "./map-focus.js";
import {
  collectRoster,
  createRosterPublisher,
  type RosterPlayer,
  type RosterPublisher,
} from "./map-players.js";
import {
  setMapMapIds,
  setMapMode,
  setMapState,
  setMapVersion,
} from "./map-status.js";
import { gameServer } from "./server/index.js";
import { startRenderScheduler, type RenderSchedulerHandle } from "./render-scheduler.js";
import { ensureVantageAssets } from "./vantage-assets.js";
import { ensureVantageInstalled } from "./vantage-installer.js";
import {
  ensureVantageDimensionCacheFresh,
  ensureVantageOutputFresh,
  ensureVantageServerCacheFresh,
} from "./vantage-output.js";
import {
  DATA_DIR,
  resolveVantageVersion,
  vantageFocusFile,
  vantageOutputDir,
  vantagePlayersFile,
  vantageServerCacheDir,
  vantageServerPortFor,
} from "./vantage-paths.js";
import { runVantageRenderPass } from "./vantage-process.js";
import {
  resolveVantageCapabilities,
  startVantageServer,
  supportsLiveServer,
  type VantageMapCapabilities,
  type VantageServerHandle,
} from "./vantage-server-process.js";
import { dimensionsWithRegionData, listWorldsOnDisk } from "./worlds-fs.js";

const NO_WORLD_RETRY_MS = 30_000;

// How often the live sidecar is told where the online players are when the
// roster is off. Prebake spends seconds per tile, so a player's warm ring
// survives well past one tick — this only has to keep up with someone
// crossing a tile (128 blocks at the default 8-chunk tiles), not with every
// step they take.
const FOCUS_INTERVAL_MS = 20_000;

// How often the online roster is republished. The viewer interpolates
// between snapshots, so this sets how far behind a walking player's model
// runs — not how smoothly it moves. Two seconds keeps a sprinting player
// within about a block of themselves while costing five console commands per
// tick regardless of how many people are online (see map-players.ts).
const ROSTER_INTERVAL_MS = 2_000;

// How often live mode re-checks which dimensions have chunk data. A world
// gains one exactly once — the first trip through a portal — and the check is
// a readdir of at most three directories, so this only has to be faster than
// an operator noticing the map hasn't caught up.
const DIMENSION_WATCH_MS = 60_000;

// What web's live-map proxy needs to reach the sidecars: one entry per
// dimension currently streaming, each with its port on this container and its
// own per-boot internal bearer. Protocol v1 serves one dimension per process,
// so this list *is* the set of dimensions the map can show. Empty in
// scheduled mode, or while nothing has come up healthy yet.
export type LiveMapDimension = {
  slug: string;
  id: string;
  label: string;
  kind: "overworld" | "nether" | "end";
  port: number;
  token: string;
};

export type LiveMapAccess = {
  enabled: boolean;
  worldId: string;
  dimensions: LiveMapDimension[];
};

type LiveSidecar = {
  dimension: MapDimensionDescriptor;
  handle: VantageServerHandle;
};

class MapSupervisor {
  private scheduler: RenderSchedulerHandle | null = null;
  private live: LiveSidecar[] = [];
  // Which sidecars have answered their health check, keyed by dimension slug.
  // Only healthy ones are published to web, so a dimension that can't start
  // is absent from the viewer's switcher rather than present and broken.
  // Kept beside the list rather than inside it because a runner reports its
  // first state before `startVantageServer` has even returned a handle.
  private healthy = new Set<string>();
  // The live roster feed, which owns the "has this actually changed" state
  // that keeps an idle server from rewriting the file (see map-players.ts).
  // Dropped on teardown: a re-apply may point it at different paths.
  private roster: RosterPublisher | null = null;
  // Where the roster is written. One file in live mode; one per dimension in
  // the render tree in scheduled mode, where the set can grow between
  // re-applies (see `startScheduledRosterWatch`).
  private rosterPaths: readonly string[] = [];
  // Invalidates in-flight cadence ticks across a config re-apply so an old
  // tick that was awaiting the server can't re-arm beside the new chain.
  private cadenceEpoch = 0;
  // The one pending timer per cadence, so `stopEngines` can cancel them and
  // a chain that re-arms every two seconds doesn't accumulate handles.
  private timers = new Map<string, NodeJS.Timeout>();
  // The last failure reported per cadence, so a persistent one is logged once
  // rather than every tick. Cleared by a successful pass.
  private complaints = new Map<string, string>();
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  async start(db: MapConfigDb): Promise<void> {
    if (this.stopped || this.scheduler || this.live.length > 0) return;
    await this.applyLayout(db);
  }

  async applyConfig(db: MapConfigDb): Promise<{ reloaded: boolean }> {
    if (this.stopped) return { reloaded: false };
    try {
      await this.applyLayout(db);
      return { reloaded: this.scheduler !== null || this.live.length > 0 };
    } catch (error) {
      console.warn(`[map-supervisor] applyConfig failed: ${error instanceof Error ? error.message : error}`);
      return { reloaded: false };
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    await this.stopEngines();
  }

  liveAccess(): LiveMapAccess {
    const dimensions = this.live
      .filter((sidecar) => this.healthy.has(sidecar.dimension.slug))
      .map((sidecar) => ({
        slug: sidecar.dimension.slug,
        id: sidecar.dimension.id,
        label: sidecar.dimension.label,
        kind: sidecar.dimension.kind,
        port: sidecar.handle.port,
        token: sidecar.handle.token,
      }));
    return { enabled: dimensions.length > 0, worldId: "default", dimensions };
  }

  private async applyLayout(db: MapConfigDb): Promise<void> {
    if (this.stopped) return;
    const worldName = resolveActiveWorldName(getManagedEnv(db));
    const config = getMapConfig(db);
    const world = (await listWorldsOnDisk(DATA_DIR)).find((entry) => entry.name === worldName);
    setMapMapIds(world ? [worldName] : []);
    if (!world) {
      await this.stopEngines();
      setMapState("disabled", `No world found on disk for LEVEL='${worldName}'. Map will start after the world generates.`);
      this.scheduleRetry(db);
      return;
    }
    let install;
    try {
      setMapState("initializing", "Preparing Vantage renderer…");
      install = await ensureVantageInstalled(
        resolveVantageVersion(config.vantageVersion),
      );
      setMapVersion(install.version);
    } catch (error) {
      await this.stopEngines();
      const message = error instanceof Error ? error.message : String(error);
      setMapState("binary-missing", message);
      return;
    }

    await this.stopEngines();
    if (this.stopped) return;

    const capabilities = await resolveVantageCapabilities(install);

    // The live data plane needs `vantage server` (0.7.0+). Older pinned
    // binaries degrade to the batch loop rather than crash-looping a
    // subcommand that doesn't exist.
    const liveCapable = supportsLiveServer(install.version);
    const mode =
      config.mapMode === "live" && liveCapable ? "live" : "scheduled";
    setMapMode(mode);
    if (config.mapMode === "live" && !liveCapable) {
      console.warn(
        `[map-supervisor] Vantage ${install.version} predates the live server data plane; running scheduled passes instead`,
      );
    }

    // The dimensions the operator asked for, narrowed to the ones that have
    // chunk data (Vantage exits rather than stream an empty dimension) and to
    // what this Vantage can render. A binary older than 0.11.0 only ever knew
    // the overworld, and does not accept the flag that would ask for more.
    const onDisk = await dimensionsWithRegionData(DATA_DIR, worldName);
    const dimensionMode: MapDimensionMode = capabilities.dimensions
      ? config.mapDimensions
      : "overworld";
    const dimensions = servedMapDimensions(dimensionMode, onDisk);

    // Live players need `--players-file` (0.13.0). Without it the roster has
    // nowhere to go, and Beacon falls back to publishing focus points.
    const publishRoster =
      config.mapLivePlayers && (mode === "scheduled" || capabilities.livePlayers);

    setMapState("initializing", "Preparing Vantage renderer…");
    // What decides whether a baked tile is still valid. Split for live mode,
    // whose cache is partitioned per dimension: the world/generator half
    // clears everything (and reclaims a world no longer served), the bake-knob
    // half clears only the dimension it applies to. A batch render has one
    // undivided tree, so it keys on all of it at once.
    const bakeKnobs = {
      netherCeiling: config.netherCeiling,
      tileChunks: config.vantageTileChunks,
      radiusChunks: config.vantageRadiusChunks,
      lightQuality: config.vantageLightQuality,
      biomeBlend: config.vantageBiomeBlend,
      caveY: config.vantageCaveY,
      gzipLevel: config.vantageGzipLevel,
    };
    try {
      const output =
        mode === "live"
          ? await ensureVantageServerCacheFresh({
              generatorVersion: install.version,
              worldName,
            })
          : await ensureVantageOutputFresh({
              generatorVersion: install.version,
              worldName,
              dimensions: dimensions.map((dimension) => dimension.slug).join(","),
              ...bakeKnobs,
              // Only counts when there is a nether in the tree to cut.
              netherCeiling: dimensions.some(
                (dimension) => dimension.kind === "nether",
              )
                ? config.netherCeiling
                : null,
            });
      if (output.cleared) console.log("[map-supervisor] cleared stale Vantage output for active world/config");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setMapState("missing-resources", `Couldn't prepare the map output directory: ${message} Re-apply the map settings (or restart admin-rpc) to retry.`);
      return;
    }

    let assetsDir: string;
    try {
      const version = (await readWorldVersionForLevel(DATA_DIR, worldName))?.versionName;
      if (!version) throw new Error("couldn't read the world's Minecraft version from level.dat");
      setMapState("initializing", `Downloading Minecraft ${version} assets for Vantage…`);
      assetsDir = await ensureVantageAssets(version);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setMapState("missing-resources", `Vantage assets unavailable: ${message} Re-apply the map settings (or restart admin-rpc) to retry.`);
      return;
    }
    if (this.stopped) return;

    const saveDir = join(DATA_DIR, worldName);
    const outDir = vantageOutputDir(worldName);

    if (mode === "live") {
      setMapState(
        "initializing",
        dimensions.length > 1
          ? `Starting the live map sidecars (${dimensions.map((d) => d.label).join(", ")})…`
          : "Starting the live map sidecar…",
      );
      const playersFile = publishRoster ? vantagePlayersFile(worldName) : undefined;
      const focusFile =
        !publishRoster && capabilities.focusFile
          ? vantageFocusFile(worldName)
          : undefined;

      // Each dimension's cache is checked against the knobs that bake *its*
      // tiles, so a nether-only change (the roof cut) costs the nether's cache
      // and leaves everyone else's warm. Sequential rather than parallel: the
      // clearing is rm-and-mkdir on a handful of directories, and doing it
      // before any sidecar starts keeps a half-cleared tree from being served.
      for (const dimension of dimensions) {
        const cleared = await ensureVantageDimensionCacheFresh(
          vantageServerCacheDir(worldName, dimension.slug),
          {
            ...bakeKnobs,
            // The cut only exists in the nether; carrying the operator's value
            // into the others would invalidate them whenever it moved.
            netherCeiling:
              dimension.kind === "nether" ? config.netherCeiling : null,
          },
        );
        if (cleared.cleared) {
          console.log(
            `[map-supervisor] cleared ${dimension.label}'s tile cache for the new render settings`,
          );
        }
      }

      this.live = dimensions.map((dimension) => {
        const primary = dimension.kind === "overworld";
        const sidecar: LiveSidecar = {
          dimension,
          handle: startVantageServer({
            saveDir,
            assetsDir,
            cacheDir: vantageServerCacheDir(worldName, dimension.slug),
            port: vantageServerPortFor(dimension.slug),
            label: dimension.slug,
            ...(capabilities.dimensions ? { dimension: dimension.cli } : {}),
            // Only the nether has a lid to cut, and a single-dimension
            // session takes a numeric `--ceiling` literally.
            ...(capabilities.dimensions && dimension.kind === "nether"
              ? { ceiling: config.netherCeiling }
              : {}),
            // Background warm-up is an explicit operator budget on the
            // overworld. Secondary dimensions stay on-demand regardless: a
            // dimension nobody opens should cost only its metadata scan.
            ...(capabilities.prebake
              ? { prebake: primary ? config.vantagePrebake : false }
              : {}),
            // Vantage 0.14 advertises `.vlr` LOD tiles its own authenticated
            // server then refuses, so the pyramid is pure waste in live mode.
            // Gated separately from prebake: `--lod` is three releases newer.
            ...(capabilities.lodToggle ? { lod: false } : {}),
            ...(playersFile ? { playersFile } : {}),
            // Focus points are overworld block coordinates, which mean
            // something else in a dimension at 1/8 scale — and the other
            // sidecars have no background bake to steer anyway.
            ...(focusFile && primary ? { focusFile } : {}),
            scanIntervalSeconds: config.vantageScanIntervalSeconds,
            renderThreadCount: config.renderThreadCount,
            ...(capabilities.memoryBudget
              ? { memoryMiB: config.vantageMemoryMiB }
              : {}),
            tileChunks: config.vantageTileChunks,
            radiusChunks: config.vantageRadiusChunks,
            lightQuality: config.vantageLightQuality,
            biomeBlend: config.vantageBiomeBlend,
            caveY: config.vantageCaveY,
            gzipLevel: config.vantageGzipLevel,
            binary: install.binary,
            onStatus: (state, message, exitCode) => {
              if (state === "ready") this.healthy.add(dimension.slug);
              else this.healthy.delete(dimension.slug);
              // The overworld is the map's health: it owns the banner, and
              // "ready" there is what the /map page waits for. A secondary
              // dimension that can't start drops out of `liveAccess` — the
              // viewer simply doesn't offer the tab — rather than reporting
              // the whole map broken while the overworld streams fine.
              if (primary) setMapState(state, message, exitCode);
              else if (state !== "ready") {
                // A sidecar that keeps failing restarts on a backoff, so this
                // is deduplicated like the cadences: one line per distinct
                // reason, not one per attempt.
                const key = `sidecar:${dimension.slug}`;
                if (this.complaints.get(key) !== message) {
                  this.complaints.set(key, message);
                  console.warn(
                    `[map-supervisor] ${dimension.label} sidecar unavailable: ${message}`,
                  );
                }
              } else this.complaints.delete(`sidecar:${dimension.slug}`);
            },
          }),
        };
        return sidecar;
      });

      // In live mode the sidecar observes whatever Minecraft has persisted.
      // The gentle periodic `save-all` is what turns "on autosave cadence"
      // (minutes) into "within a scan interval" for terrain players are
      // exploring right now — same rationale as the batch loop's pre-pass
      // flush, on the same operator setting and cadence.
      if (config.flushBeforeRender) {
        this.startCadence("save", config.renderIntervalSeconds * 1000, false, () =>
          // Gentle `save-all` (not `flush`): schedules Paper's async chunk
          // writes without a main-thread stall. Best-effort — a paused or
          // offline server has nothing loaded to save.
          gameServer().control.save(),
        );
      }
      if (playersFile) this.startRosterCadence(() => [playersFile]);
      else if (focusFile) this.startFocusCadence(focusFile, config.vantageTileChunks);
      // The sidecar set is fixed at layout time, but a world's dimensions
      // aren't: the first player through a nether portal writes that
      // dimension's first region file long after this ran. Without a watch,
      // their map stays overworld-only until admin-rpc restarts or an
      // operator re-applies settings — on a fresh world, that is every world.
      this.startDimensionWatch(db, dimensionMode, dimensions);
      return;
    }

    setMapState("initializing", "Starting Vantage renderer…");
    this.scheduler = startRenderScheduler({
      dataDir: DATA_DIR,
      worldName,
      intervalMs: config.renderIntervalSeconds * 1000,
      flushBeforeRender: config.flushBeforeRender,
      runPass: (options) => runVantageRenderPass({
        saveDir,
        assetsDir,
        outDir,
        renderThreadCount: config.renderThreadCount,
        ...(capabilities.memoryBudget
          ? { memoryMiB: config.vantageMemoryMiB }
          : {}),
        tileChunks: config.vantageTileChunks,
        radiusChunks: config.vantageRadiusChunks,
        lightQuality: config.vantageLightQuality,
        biomeBlend: config.vantageBiomeBlend,
        caveY: config.vantageCaveY,
        gzipLevel: config.vantageGzipLevel,
        // A whole-save pass is 0.11.0's default, so the flag is only needed
        // to hold the map to one dimension.
        ...(capabilities.dimensions && config.mapDimensions === "overworld"
          ? { dimension: "overworld" as const }
          : {}),
        ...(capabilities.dimensions ? { ceiling: config.netherCeiling } : {}),
        // Beacon publishes the live roster itself; a batch snapshot of the
        // save's last-known positions is a different disclosure.
        ...(capabilities.livePlayers ? { savePlayers: false } : {}),
        binary: install.binary,
        onChild: options?.onChild,
        onProgress: options?.onProgress,
      }),
    });

    // Scheduled output is served as static files, so the roster is simply a
    // file in the render tree — one per dimension, beside each manifest,
    // which is where the viewer looks for it.
    //
    // Read through a getter rather than captured, because this list grows
    // without a re-apply: a whole-save pass picks up a dimension the moment it
    // has chunks, and the viewer gets a tab for it off `world.json`. A fixed
    // list would leave that tab's roster missing until admin-rpc restarted.
    if (publishRoster) {
      this.rosterPaths = rosterPathsFor(outDir, dimensions);
      this.startRosterCadence(() => this.rosterPaths);
      this.startScheduledRosterWatch(db, dimensionMode, outDir);
    }
  }

  // Keeps the scheduled roster's destinations level with the dimensions the
  // render tree actually has. Cheap (a readdir of at most three directories)
  // and rare — a world grows a dimension once — so it rides the same slow
  // cadence as live mode's watch rather than re-resolving every publish.
  private startScheduledRosterWatch(
    db: MapConfigDb,
    mode: MapDimensionMode,
    outDir: string,
  ): void {
    this.startCadence("roster-paths", DIMENSION_WATCH_MS, false, async () => {
      const worldName = resolveActiveWorldName(getManagedEnv(db));
      const onDisk = await dimensionsWithRegionData(DATA_DIR, worldName);
      const next = rosterPathsFor(outDir, servedMapDimensions(mode, onDisk));
      if (samePaths(next, this.rosterPaths)) return;
      // The publisher keys its dedupe on the destinations too, so the new
      // dimension's file lands on the next tick without anybody moving.
      this.rosterPaths = next;
      console.log(
        `[map-supervisor] roster now published to ${next.length} dimension${next.length === 1 ? "" : "s"}`,
      );
    });
  }

  // Republishes the online roster for the map to draw. Same self-rearming
  // shape as the other cadences: the next tick is only scheduled once this
  // one has finished, so a slow server round can never stack ticks.
  private startRosterCadence(paths: () => readonly string[]): void {
    this.roster = createRosterPublisher();
    const publish = (players: readonly RosterPlayer[]) =>
      // Re-read through the supervisor each time: a scheduled map's
      // destinations change under it, and the publisher may have been
      // replaced to force the first write to a new one.
      (this.roster ?? createRosterPublisher()).publish(paths(), players);
    this.startCadence("roster", ROSTER_INTERVAL_MS, true, async () => {
      // Positions are `data get` replies. A server that can't answer a
      // command (Pumpkin) has no live roster to offer, only an empty one.
      if (!(await liveLoaderSupports("commandReplies"))) {
        await publish([]);
        return;
      }
      let players: readonly RosterPlayer[];
      try {
        players = await collectRoster();
      } catch (error) {
        // A roster Beacon can no longer refresh must not be left standing.
        // The document says `source: "host"`, so every viewer draws it as
        // live positions — a stopped server would otherwise leave the map
        // showing exactly where each player was when it went down, for as
        // long as it stays down. Publishing the empty roster is what keeps
        // this an online-now feed rather than persisted location data, and
        // the publisher's own dedupe means it is written once, not per tick.
        //
        // Best-effort, and then the collection failure is re-raised: it is
        // the reason worth logging, and the cadence dedupes it to one line.
        await publish([]).catch(() => {});
        throw error;
      }
      await publish(players);
    });
  }

  // Re-applies the layout when the set of dimensions worth serving changes.
  //
  // Scheduled mode needs no equivalent: a whole-save pass picks up a new
  // dimension by itself on the next run. Live mode can't, because each
  // dimension is a separate process chosen when the layout was built.
  //
  // Only a *change* re-applies, and re-applying tears this watch down and
  // starts a new one from the new layout — so a portal trip costs one restart,
  // not a loop. The check is a readdir of at most three directories, which is
  // why a minute is a fine cadence for something that happens once per world.
  private startDimensionWatch(
    db: MapConfigDb,
    mode: MapDimensionMode,
    serving: readonly MapDimensionDescriptor[],
  ): void {
    const current = serving.map((dimension) => dimension.slug).join(",");
    this.startCadence("dimensions", DIMENSION_WATCH_MS, false, async () => {
      const worldName = resolveActiveWorldName(getManagedEnv(db));
      const onDisk = await dimensionsWithRegionData(DATA_DIR, worldName);
      // The *effective* mode the running layout was built with, not the
      // operator's raw setting: on a binary that predates `--dimension` the
      // layout is pinned to the overworld, and re-deriving from config here
      // would disagree with it forever — a restart every tick. An actual
      // config change arrives through `applyConfig`, which rebuilds this
      // watch along with the layout.
      const next = servedMapDimensions(mode, onDisk)
        .map((dimension) => dimension.slug)
        .join(",");
      if (next === current) return;
      console.log(
        `[map-supervisor] dimensions changed on disk (${current || "none"} -> ${next}); restarting the live map`,
      );
      await this.applyLayout(db);
    });
  }

  private startFocusCadence(focusFile: string, tileChunks: number): void {
    this.startCadence("focus", FOCUS_INTERVAL_MS, true, async () => {
      if (!(await liveLoaderSupports("commandReplies"))) return;
      await writeFocusFile(focusFile, await collectFocusPoints({ tileChunks }));
    });
  }

  // One self-rearming timer chain. `immediate` publishes on the first tick
  // rather than after a full interval — the sidecar reads these files at
  // startup, so a boot with players already online is warm (and populated)
  // right away.
  //
  // Every cadence here is best-effort: server down, a paused server, an
  // unwritable path all degrade to "the map keeps what it had". But they must
  // not fail *invisibly* — an unwritable path would otherwise retry silently
  // forever and the only symptom would be a map that mysteriously never
  // updates. One line per distinct failure, repeated only when the failure
  // changes or recurs after a success, keeps a stopped server from turning
  // into a log line every tick.
  private startCadence(
    name: string,
    intervalMs: number,
    immediate: boolean,
    work: () => Promise<void>,
  ): void {
    const epoch = this.cadenceEpoch;
    const tick = async () => {
      try {
        await work();
        this.complaints.delete(name);
      } catch (error) {
        const reason =
          error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        if (this.complaints.get(name) !== reason) {
          this.complaints.set(name, reason);
          console.warn(`[map-supervisor] ${name} cadence failed (${reason})`);
        }
      }
      if (this.stopped || epoch !== this.cadenceEpoch) return;
      this.timers.set(name, setTimeout(tick, intervalMs));
    };
    this.timers.set(name, setTimeout(tick, immediate ? 0 : intervalMs));
  }

  private async stopEngines(): Promise<void> {
    this.cadenceEpoch++;
    // A re-apply may change the paths or the sidecars entirely, so a failure
    // that survives it is worth hearing about again — and the next roster
    // must be written even if it happens to match, because the files it
    // lands in may not be the ones the last one did.
    this.complaints.clear();
    this.roster = null;
    this.rosterPaths = [];
    this.healthy.clear();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    const scheduler = this.scheduler;
    this.scheduler = null;
    await scheduler?.stop();
    const live = this.live;
    this.live = [];
    await Promise.all(live.map((sidecar) => sidecar.handle.stop()));
  }

  private scheduleRetry(db: MapConfigDb): void {
    if (this.retryTimer || this.stopped) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.start(db);
    }, NO_WORLD_RETRY_MS);
  }
}

function rosterPathsFor(
  outDir: string,
  dimensions: readonly MapDimensionDescriptor[],
): string[] {
  return dimensions.map((dimension) =>
    join(outDir, dimension.prefix, "players.json"),
  );
}

// Both lists come from `servedMapDimensions`, so order is already canonical
// and position-wise comparison is enough.
function samePaths(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((path, index) => path === b[index]);
}

const supervisor = new MapSupervisor();

export function startMapSupervisor(db: MapConfigDb): { stop: () => Promise<void> } {
  void supervisor.start(db);
  return { stop: () => supervisor.stop() };
}

export function applyMapConfig(db: MapConfigDb): Promise<{ reloaded: boolean }> {
  return supervisor.applyConfig(db);
}

export function getLiveMapAccess(): LiveMapAccess {
  return supervisor.liveAccess();
}
