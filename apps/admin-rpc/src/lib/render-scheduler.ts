// Timer and change gate for one-shot Vantage render passes.
//
// Shape mirrors `startPlayerPoller` (map-players.ts): a
// self-rescheduling `setTimeout` with an `inflight` guard and a `stop()`
// handle. Three deliberate differences:
//   - the first tick fires immediately (preserve render-on-boot),
//   - each tick is gated on a cheap region-mtime scan so an idle world
//     spawns zero JVMs,
//   - `stop()` is async: it aborts an in-flight pass before resolving so
//     a config bounce never overlaps two render passes (two `-r` JVMs on
//     the same render-state dir would corrupt it).

import type { ChildProcess } from "node:child_process";

import { terminateChild, type RenderPass, type RenderPassResult } from "./render-process.js";
import {
  setMapLastRendered,
  setMapRenderProgress,
  setMapRenderStarted,
  setMapState,
} from "./map-status.js";
import { rconExecOrUnavailable } from "./rcon.js";
import { worldLastModifiedMs } from "./worlds-fs.js";

export type RenderSchedulerHandle = { stop: () => Promise<void> };

export function startRenderScheduler(opts: {
  dataDir: string;
  worldName: string;
  intervalMs: number;
  flushBeforeRender: boolean;
  // Injection points for tests.
  exec?: (cmd: string) => Promise<string>;
  runPass: RenderPass;
  lastModified?: (dataDir: string, name: string) => Promise<number>;
}): RenderSchedulerHandle {
  const exec = opts.exec ?? rconExecOrUnavailable;
  const runPass = opts.runPass;
  const lastModified = opts.lastModified ?? worldLastModifiedMs;

  let stopped = false;
  let inflight = false;
  let timer: NodeJS.Timeout | null = null;
  let currentChild: ChildProcess | null = null;
  // -1 (not 0) means "never rendered": the first tick always renders
  // since any real mtime — including 0 for a world with no region files
  // yet — is > -1. On a successful pass this advances to the mtime
  // sampled *before* the pass, so an edit made mid-render re-triggers
  // next tick. Using 0 here would re-render an empty world every
  // interval forever (0 is a legitimate "no regions" mtime).
  let lastRenderedMtime = -1;

  const tick = async () => {
    if (stopped || inflight) return;
    inflight = true;
    try {
      // Surface actively-loaded terrain to disk *before* the change gate, so a
      // pass can see chunks players are exploring right now instead of waiting
      // for the server's autosave (minutes). This is what makes new chunks
      // appear in ~a render interval rather than 10+ min. It must run ahead of
      // the mtime read — a flush is precisely what makes the mtime rise — which
      // is why it's here and not inside runOnePass (where the gate had already
      // skipped). Gentle `save-all` (not `save-all flush`): it schedules
      // Paper's async chunk writes without the synchronous main-thread stall a
      // full flush imposes, which matters on small hosts. Best-effort: if the
      // server is offline there's nothing loaded to save.
      if (opts.flushBeforeRender) {
        try {
          await exec("save-all");
        } catch {
          // MC unreachable / no chunks loaded: render what's on disk.
        }
      }

      // stop() can land during the awaited flush (or the mtime probe below)
      // while no render child is in flight — at which point stop() returns and
      // the supervisor may start a fresh scheduler. Re-check before spawning a
      // pass so two `-r` JVMs never race the same render-state dir.
      if (stopped) return;
      const mtime = await lastModified(opts.dataDir, opts.worldName);
      if (stopped) return;
      const shouldRender = mtime > lastRenderedMtime;
      if (!shouldRender) {
        console.log(
          "[render-scheduler] no world changes since last render; skipping pass",
        );
      } else {
        await runOnePass(mtime);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[render-scheduler] tick failed: ${msg}`);
    } finally {
      inflight = false;
    }
    if (!stopped) timer = setTimeout(tick, opts.intervalMs);
  };

  async function runOnePass(mtime: number): Promise<void> {
    // The flush (when enabled) already ran in `tick`, ahead of the change
    // gate — see the note there. By here the dirty chunks are on their way to
    // disk and the mtime has risen, so this just renders what changed.
    const startedAt = Date.now();
    setMapRenderStarted(startedAt, "Rendering map updates...");
    let result: RenderPassResult;
    try {
      result = await runPass({
        onChild: (child) => {
          currentChild = child;
        },
        onProgress: setMapRenderProgress,
      });
    } finally {
      currentChild = null;
    }

    // A stop() that landed mid-pass killed the child; don't clobber the
    // status with the resulting failure — the supervisor owns what comes
    // next (a fresh scheduler, or shutdown).
    if (stopped) return;

    if (result.ok) {
      const finishedAt = Date.now();
      lastRenderedMtime = mtime;
      setMapState("ready", "Map is up to date.", null);
      setMapLastRendered(finishedAt, finishedAt - startedAt);

    } else {
      // Leave lastRenderedMtime untouched so the next tick retries the
      // same dirty content.
      setMapState(result.state, result.message, result.exitCode);
    }
  }

  // Immediate first tick (don't wait a whole interval). Scheduled rather
  // than called inline so the handle is returned before any work runs.
  timer = setTimeout(tick, 0);

  return {
    stop: async () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (currentChild) {
        await terminateChild(currentChild);
        currentChild = null;
      }
    },
  };
}
