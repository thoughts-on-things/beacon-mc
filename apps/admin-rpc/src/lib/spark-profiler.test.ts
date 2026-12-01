import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendConsoleLog } from "@beacon/shared/console-log-service";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import {
  consoleReportWatcher,
  detectSparkInstalled,
  runSparkProfile,
} from "./spark-profiler.js";

const noSleep = async () => {};

function fakeExec(replies: Record<string, string>, log: string[]) {
  return async (cmd: string) => {
    log.push(cmd);
    return replies[cmd] ?? "";
  };
}

test("runSparkProfile starts, waits, stops, and returns the report link", async () => {
  const log: string[] = [];
  const exec = fakeExec(
    {
      "spark profiler start": "Profiler is now running!",
      "spark profiler stop":
        "Profiler stopped & uploaded. View: https://spark.lucko.me/abc123",
    },
    log,
  );
  const result = await runSparkProfile({ exec, sleep: noSleep, durationSeconds: 10 });
  assert.deepEqual(log, ["spark profiler start", "spark profiler stop"]);
  assert.deepEqual(result, {
    status: "ok",
    reportUrl: "https://spark.lucko.me/abc123",
    detail: "",
  });
});

test("runSparkProfile resets an already-running profiler, then captures a fresh sample", async () => {
  const log: string[] = [];
  let starts = 0;
  const exec = async (cmd: string) => {
    log.push(cmd);
    if (cmd === "spark profiler start") {
      starts += 1;
      // Background profiler is already running on the first start; our cancel
      // clears it so the second start succeeds.
      return starts === 1
        ? "The profiler is already running! Use '/spark profiler stop' to view results."
        : "Profiler is now running!";
    }
    if (cmd === "spark profiler stop") {
      return "Profiler stopped & uploaded. View: https://spark.lucko.me/fresh99";
    }
    return "";
  };
  const result = await runSparkProfile({ exec, sleep: noSleep, durationSeconds: 15 });
  assert.deepEqual(log, [
    "spark profiler start",
    "spark profiler cancel",
    "spark profiler start",
    "spark profiler stop",
  ]);
  assert.equal(result.status, "ok");
  assert.equal(result.reportUrl, "https://spark.lucko.me/fresh99");
});

test("runSparkProfile bails (and never stops) when a fresh profiler can't be claimed", async () => {
  const log: string[] = [];
  const exec = async (cmd: string) => {
    log.push(cmd);
    if (cmd === "spark profiler start") return "The profiler is already running!";
    return "";
  };
  await assert.rejects(
    () => runSparkProfile({ exec, sleep: noSleep, durationSeconds: 15 }),
    /already running and couldn't be reset/,
  );
  // Never stops — we must not upload a pre-existing sample as our own.
  assert.ok(!log.includes("spark profiler stop"), "must not stop a profiler it didn't start");
  assert.ok(log.includes("spark profiler cancel"), "leaves nothing running");
});

test("runSparkProfile reports not-installed on an unknown command (and never waits)", async () => {
  const log: string[] = [];
  const exec = fakeExec(
    { "spark profiler start": "Unknown or incomplete command, see below for error" },
    log,
  );
  const result = await runSparkProfile({ exec, sleep: noSleep, durationSeconds: 10 });
  assert.equal(result.status, "not-installed");
  assert.equal(result.reportUrl, null);
  assert.deepEqual(log, ["spark profiler start"]);
});

test("runSparkProfile reports no-report when the stop reply has no link", async () => {
  const log: string[] = [];
  const exec = fakeExec(
    {
      "spark profiler start": "Profiler is now running!",
      "spark profiler stop": "Profiler stopped, but the upload failed.",
    },
    log,
  );
  const result = await runSparkProfile({ exec, sleep: noSleep, durationSeconds: 10 });
  assert.equal(result.status, "no-report");
  assert.equal(result.reportUrl, null);
  assert.match(result.detail, /upload failed/);
});

test("runSparkProfile recovers the async URL from the report watcher when the stop reply lacks it", async () => {
  const log: string[] = [];
  const exec = fakeExec(
    {
      "spark profiler start": "Profiler is now running!",
      // spark's reply while the upload is still in flight — no link yet; the
      // viewer URL is broadcast to the console a beat later.
      "spark profiler stop": "Stopping the profiler & uploading results, please wait...",
    },
    log,
  );
  const result = await runSparkProfile({
    exec,
    sleep: noSleep,
    durationSeconds: 10,
    reportWatcher: {
      mark: () => 7,
      awaitReportUrl: async (mark) => {
        assert.equal(mark, 7, "waits from the position marked before stop");
        return "https://spark.lucko.me/async42";
      },
    },
  });
  assert.equal(result.status, "ok");
  assert.equal(result.reportUrl, "https://spark.lucko.me/async42");
});

test("runSparkProfile marks the console feed after sampling and right before stop", async () => {
  // The mark must come AFTER the sampling sleep and immediately before stop, so
  // a spark report uploaded by someone else DURING our window isn't mistaken
  // for this run's report.
  const order: string[] = [];
  const result = await runSparkProfile({
    exec: async (cmd) => {
      order.push(cmd);
      if (cmd === "spark profiler start") return "Profiler is now running!";
      if (cmd === "spark profiler stop") {
        return "Stopping the profiler & uploading results, please wait...";
      }
      return "";
    },
    sleep: async () => {
      order.push("sleep");
    },
    durationSeconds: 10,
    reportWatcher: {
      mark: () => {
        order.push("mark");
        return 0;
      },
      awaitReportUrl: async () => "https://spark.lucko.me/ordered",
    },
  });
  assert.equal(result.reportUrl, "https://spark.lucko.me/ordered");
  assert.deepEqual(order, [
    "spark profiler start",
    "sleep",
    "mark",
    "spark profiler stop",
  ]);
});

test("runSparkProfile reports no-report when neither the stop reply nor the watcher yields a link", async () => {
  const result = await runSparkProfile({
    exec: fakeExec(
      {
        "spark profiler start": "Profiler is now running!",
        "spark profiler stop": "Stopping the profiler & uploading results, please wait...",
      },
      [],
    ),
    sleep: noSleep,
    durationSeconds: 10,
    reportWatcher: { mark: () => 0, awaitReportUrl: async () => null },
  });
  assert.equal(result.status, "no-report");
  assert.equal(result.reportUrl, null);
});

test("runSparkProfile prefers the stop reply's link and never consults the watcher", async () => {
  let consulted = false;
  const result = await runSparkProfile({
    exec: fakeExec(
      {
        "spark profiler start": "Profiler is now running!",
        "spark profiler stop": "Profiler stopped & uploaded. View: https://spark.lucko.me/sync7",
      },
      [],
    ),
    sleep: noSleep,
    durationSeconds: 10,
    reportWatcher: {
      mark: () => 0,
      awaitReportUrl: async () => {
        consulted = true;
        return "https://spark.lucko.me/should-not-be-used";
      },
    },
  });
  assert.equal(result.reportUrl, "https://spark.lucko.me/sync7");
  assert.equal(consulted, false, "the watcher must be skipped when the reply already has the link");
});

test("consoleReportWatcher recovers spark's async broadcast, ignoring links from before the mark", async () => {
  await withConsoleDb(async (db) => {
    // A link from a PRIOR profile is already in the feed.
    appendConsoleLog(db, { source: "server", message: "https://spark.lucko.me/OLD000" });
    const watcher = consoleReportWatcher({ db, sleep: noSleep });
    const mark = watcher.mark();
    // This run's async broadcast lands after the mark, the URL on its own line.
    appendConsoleLog(db, {
      source: "server",
      message: "[⚡] Profiler stopped & upload complete!",
    });
    appendConsoleLog(db, { source: "server", message: "https://spark.lucko.me/NEW999" });
    assert.equal(await watcher.awaitReportUrl(mark), "https://spark.lucko.me/NEW999");
  });
});

test("consoleReportWatcher ignores unrelated URLs and returns null past the grace window", async () => {
  await withConsoleDb(async (db) => {
    let calls = 0;
    const watcher = consoleReportWatcher({
      db,
      sleep: noSleep,
      // First read sets the deadline; the next read is already past it, so the
      // loop ends after a single scan instead of spinning on a no-op clock.
      now: () => (calls++ === 0 ? 0 : 2000),
      graceMs: 1000,
    });
    const mark = watcher.mark();
    appendConsoleLog(db, {
      source: "server",
      message: "Done. Map render at https://example.com/not-spark",
    });
    assert.equal(await watcher.awaitReportUrl(mark), null);
  });
});

test("detectSparkInstalled probes /spark and reads presence from the reply", async () => {
  // Present: a bare `/spark` prints usage/help.
  assert.equal(
    await detectSparkInstalled(async () => "spark v1.10 — use /spark help for commands"),
    true,
  );
  // Absent: the server reports an unknown command.
  assert.equal(
    await detectSparkInstalled(async () => "Unknown command. Type \"/help\" for help."),
    false,
  );
  assert.equal(
    await detectSparkInstalled(async () => "Unknown or incomplete command, see below"),
    false,
  );
});

test("detectSparkInstalled probes with a single side-effect-free command", async () => {
  const log: string[] = [];
  await detectSparkInstalled(async (cmd) => {
    log.push(cmd);
    return "spark v1.10";
  });
  assert.deepEqual(log, ["spark"]);
});

test("runSparkProfile cancels the run if the stop call fails", async () => {
  const log: string[] = [];
  const exec = async (cmd: string) => {
    log.push(cmd);
    if (cmd === "spark profiler start") return "Profiler is now running!";
    if (cmd === "spark profiler stop") throw new Error("rcon dropped");
    return "";
  };
  await assert.rejects(
    () => runSparkProfile({ exec, sleep: noSleep, durationSeconds: 10 }),
    /rcon dropped/,
  );
  assert.ok(
    log.includes("spark profiler cancel"),
    "a failed stop should cancel the profiler",
  );
});

async function withConsoleDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-spark-console-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  try {
    await fn(db);
  } finally {
    // Close the SQLite handle before removing the dir: on Windows an open
    // file can't be unlinked, so a lingering connection makes rmSync throw
    // EPERM. retryDelay/maxRetries ride out any residual transient lock.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
