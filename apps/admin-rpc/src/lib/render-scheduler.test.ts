import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { test } from "node:test";

import { startRenderScheduler } from "./render-scheduler.js";
import { fakeServer } from "../test-support/fake-server.js";
import type { RenderPassResult } from "./render-process.js";

// The scheduler runs a real setTimeout loop; we drive it with a short
// interval and poll for the observable effect rather than fighting fake
// timers across the async awaits inside each tick.
async function waitFor(
  cond: () => boolean,
  { timeoutMs = 2000, label = "condition" } = {},
): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor timed out: ${label}`);
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

const ok: RenderPassResult = { ok: true };

function baseOpts(over: Partial<Parameters<typeof startRenderScheduler>[0]>) {
  return {
    dataDir: "/data",
    worldName: "world",
    intervalMs: 15,
    flushBeforeRender: false,
    lastModified: async () => 1_000,
    runPass: async () => ok,
    control: fakeServer(async () => "").control,
    updateBiomes: async () => {},
    ...over,
  };
}

test("first tick always renders even when mtime is unchanged", async () => {
  let passes = 0;
  const handle = startRenderScheduler(
    baseOpts({
      // Constant mtime: a naive gate would skip, but baseline starts at 0.
      lastModified: async () => 500,
      runPass: async () => {
        passes++;
        return ok;
      },
    }),
  );
  try {
    await waitFor(() => passes === 1, { label: "first render" });
    assert.equal(passes, 1);
  } finally {
    await handle.stop();
  }
});

test("an empty world (mtime 0) renders once, then skips", async () => {
  let passes = 0;
  let probes = 0;
  const handle = startRenderScheduler(
    baseOpts({
      // No region files yet → mtime 0. Baseline starts at -1 so the
      // first tick still renders, but 0 must not re-trigger every tick.
      lastModified: async () => {
        probes++;
        return 0;
      },
      runPass: async () => {
        passes++;
        return ok;
      },
    }),
  );
  try {
    await waitFor(() => probes >= 3, { label: "three probes" });
    assert.equal(passes, 1);
  } finally {
    await handle.stop();
  }
});

test("an unchanged world skips subsequent passes", async () => {
  let passes = 0;
  let probes = 0;
  const handle = startRenderScheduler(
    baseOpts({
      lastModified: async () => {
        probes++;
        return 1_000;
      },
      runPass: async () => {
        passes++;
        return ok;
      },
    }),
  );
  try {
    // Let several ticks elapse (each tick probes mtime once).
    await waitFor(() => probes >= 3, { label: "three probes" });
    // Only the very first tick rendered; the rest saw no change.
    assert.equal(passes, 1);
  } finally {
    await handle.stop();
  }
});

test("an advancing mtime renders every tick", async () => {
  let passes = 0;
  let clock = 1_000;
  const handle = startRenderScheduler(
    baseOpts({
      lastModified: async () => (clock += 1_000),
      runPass: async () => {
        passes++;
        return ok;
      },
    }),
  );
  try {
    await waitFor(() => passes >= 3, { label: "three renders" });
    assert.ok(passes >= 3);
  } finally {
    await handle.stop();
  }
});

test("passes never overlap even when a pass outlasts the interval", async () => {
  let concurrent = 0;
  let maxConcurrent = 0;
  let clock = 1_000;
  const handle = startRenderScheduler(
    baseOpts({
      intervalMs: 5,
      lastModified: async () => (clock += 1_000), // always dirty
      runPass: async () => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 40)); // longer than interval
        concurrent--;
        return ok;
      },
    }),
  );
  try {
    await waitFor(() => maxConcurrent >= 1, { label: "at least one pass" });
    // Give the loop room to overlap if it were going to.
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(maxConcurrent, 1);
  } finally {
    await handle.stop();
  }
});

test("flushBeforeRender issues a gentle save-all and swallows server errors", async () => {
  const execCalls: string[] = [];
  let passes = 0;
  const handle = startRenderScheduler(
    baseOpts({
      flushBeforeRender: true,
      lastModified: async () => 500, // constant: only the first tick renders
      control: fakeServer(async (cmd) => {
        execCalls.push(cmd);
        throw new Error("server down");
      }).control,
      runPass: async () => {
        passes++;
        return ok;
      },
    }),
  );
  try {
    await waitFor(() => passes === 1, { label: "first render" });
    // Gentle `save-all`, never the synchronous `save-all flush`.
    assert.ok(execCalls.length >= 1);
    assert.ok(execCalls.every((cmd) => cmd === "save-all"));
    // The thrown server error did not abort the render.
    assert.equal(passes, 1);
  } finally {
    await handle.stop();
  }
});

test("flushBeforeRender flushes before the change gate, even on skipped ticks", async () => {
  const execCalls: string[] = [];
  let passes = 0;
  const handle = startRenderScheduler(
    baseOpts({
      flushBeforeRender: true,
      // Constant mtime → renders once, then the gate skips. The flush must
      // still run each tick (it's what would surface live terrain on a real
      // server), so save keeps being called while passes stays at 1.
      lastModified: async () => 1_000,
      control: fakeServer(async (cmd) => {
        execCalls.push(cmd);
        return "";
      }).control,
      runPass: async () => {
        passes++;
        return ok;
      },
    }),
  );
  try {
    await waitFor(() => execCalls.length >= 3, { label: "flush on skipped ticks" });
    assert.ok(execCalls.every((cmd) => cmd === "save-all"));
    assert.equal(passes, 1);
  } finally {
    await handle.stop();
  }
});

test("a failed pass does not advance the baseline (keeps retrying)", async () => {
  let passes = 0;
  const handle = startRenderScheduler(
    baseOpts({
      lastModified: async () => 1_000, // constant: a success would then skip
      runPass: async () => {
        passes++;
        return {
          ok: false,
          state: "crashed",
          message: "boom",
          exitCode: 1,
        };
      },
    }),
  );
  try {
    // Because the baseline never advances on failure, every tick re-renders.
    await waitFor(() => passes >= 3, { label: "retries on failure" });
    assert.ok(passes >= 3);
  } finally {
    await handle.stop();
  }
});

test("stop() during the pre-render flush prevents a new render pass", async () => {
  let passes = 0;
  let flushInFlight = false;
  // Always callable (noop until the flush captures the real resolver), so the
  // test never has to non-null-assert a closure-assigned variable.
  let releaseFlush: () => void = () => {};
  const handle = startRenderScheduler(
    baseOpts({
      flushBeforeRender: true,
      lastModified: async () => 1_000,
      // Block inside the flush so stop() lands while no render child is in
      // flight — the window that used to let the resumed tick spawn a pass
      // after the supervisor had already moved on.
      control: {
        save: async () => {
          flushInFlight = true;
          await new Promise<void>((resolve) => {
            releaseFlush = resolve;
          });
        },
      },
      runPass: async () => {
        passes++;
        return ok;
      },
    }),
  );
  try {
    await waitFor(() => flushInFlight, { label: "flush in flight" });
    const stopping = handle.stop();
    releaseFlush();
    await stopping;
    // Give the resumed tick time to reach (and bail before) the pass spawn.
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(passes, 0);
  } finally {
    releaseFlush();
    await handle.stop();
  }
});

test("stop() terminates an in-flight render pass", async () => {
  const child = new FakeChild();
  let resolveRun: ((r: RenderPassResult) => void) | null = null;
  let started = false;
  // The pass resolves only once the child is killed.
  child.on("exit", () => resolveRun?.(ok));

  const handle = startRenderScheduler(
    baseOpts({
      lastModified: async () => 1_000,
      runPass: (opts) => {
        started = true;
        opts?.onChild?.(child as unknown as ChildProcess);
        return new Promise<RenderPassResult>((res) => {
          resolveRun = res;
        });
      },
    }),
  );

  await waitFor(() => started, { label: "pass started" });
  await handle.stop();
  assert.equal(child.killed, true);
});

// Minimal ChildProcess stand-in: terminateChild only touches exitCode,
// signalCode, kill(), and the "exit" event.
class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  kill(_signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    queueMicrotask(() => {
      this.signalCode = "SIGTERM";
      this.emit("exit", null, "SIGTERM");
    });
    return true;
  }
}
