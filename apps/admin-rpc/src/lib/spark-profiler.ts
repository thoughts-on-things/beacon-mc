// The spark CPU-profiler driver, split from the verb so it can be unit-tested
// with injected deps (no live server). Starts a profile, waits the requested
// window, then stops + reads the uploaded report link. If the wait or stop
// fails it cancels the run so a profiler isn't left sampling on the server.
//
// spark uploads the report on a BACKGROUND thread, so `/spark profiler stop`'s
// synchronous command reply is usually just "Stopping … uploading, please wait" —
// the viewer URL is BROADCAST to the server console a beat later, after
// the console command has already returned. So the link rarely rides the stop
// reply. A `reportWatcher` recovers it from the live console feed (the same
// `console_log` the web console renders): mark the feed position before stop,
// then wait for spark's broadcast to land.

import { parseSparkReportUrl } from "@beacon/shared/spark";
import {
  latestConsoleSeq,
  listConsoleLog,
  type ConsoleDb,
} from "@beacon/shared/console-log-service";

export type SparkProfileResult = {
  status: "ok" | "not-installed" | "no-report";
  reportUrl: string | null;
  detail: string;
};

// Recovers spark's async upload URL from the console feed when it doesn't ride
// the synchronous stop reply. `mark` snapshots the feed position just before
// stop so the wait only considers lines spark emits for THIS run.
export type SparkReportWatcher = {
  mark: () => number;
  awaitReportUrl: (mark: number) => Promise<string | null>;
};

export async function runSparkProfile(deps: {
  exec: (command: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  durationSeconds: number;
  // Optional recovery for spark's async upload URL (see SparkReportWatcher).
  // Omitted by unit tests that drive the URL through the stop reply directly.
  reportWatcher?: SparkReportWatcher;
}): Promise<SparkProfileResult> {
  let start = await deps.exec("spark profiler start");
  if (isUnknownCommand(start)) {
    return { status: "not-installed", reportUrl: null, detail: trimReply(start) };
  }

  // spark runs a continuous *background* profiler from server start (and a
  // stale manual run may also be active), so `start` can refuse with "already
  // running". If we ignored that, the `stop` below would upload THAT profile —
  // an unknown, often hours-long window — instead of the short sample asked
  // for. Reset it and start our own so the report covers exactly our duration.
  if (isAlreadyRunning(start)) {
    await deps.exec("spark profiler cancel").catch(() => {});
    start = await deps.exec("spark profiler start");
    if (isUnknownCommand(start)) {
      return { status: "not-installed", reportUrl: null, detail: trimReply(start) };
    }
    if (isAlreadyRunning(start)) {
      // Couldn't claim a fresh profiler (lost a race, or cancel was refused).
      // Bail rather than upload someone else's sample as ours.
      await deps.exec("spark profiler cancel").catch(() => {});
      throw new Error(
        "A spark profiler was already running and couldn't be reset — try again in a moment.",
      );
    }
  }

  let stop: string;
  let reportMark: number | undefined;
  try {
    await deps.sleep(deps.durationSeconds * 1000);
    // Mark the console feed immediately before stop — AFTER the sampling sleep
    // — so the async-URL scan below considers only the broadcast this stop
    // triggers. Marking earlier would also catch a spark report from another
    // admin (or an in-game run) that uploaded during our sampling window, and
    // return that link as ours.
    reportMark = deps.reportWatcher?.mark();
    stop = await deps.exec("spark profiler stop");
  } catch (err) {
    // Don't leave a profiler running if the wait or stop failed.
    await deps.exec("spark profiler cancel").catch(() => {});
    throw err;
  }

  if (isUnknownCommand(stop)) {
    return { status: "not-installed", reportUrl: null, detail: trimReply(stop) };
  }

  let reportUrl = parseSparkReportUrl(stop);
  // The synchronous reply almost always lacks the link (async upload). Recover
  // it from the console broadcast spark logs a moment later.
  if (!reportUrl && deps.reportWatcher && reportMark !== undefined) {
    reportUrl = await deps.reportWatcher.awaitReportUrl(reportMark);
  }
  return {
    status: reportUrl ? "ok" : "no-report",
    reportUrl,
    detail: reportUrl ? "" : trimReply(stop),
  };
}

// How long to wait for spark's async upload broadcast after `stop`, and how
// often to re-check the console feed. The upload plus the ~1s console-tail poll
// usually land the URL within a few seconds; the ceiling just bounds a stuck or
// failed upload (and a deploy with no LOG_FILE, where the feed never grows).
const REPORT_GRACE_MS = 12_000;
const REPORT_POLL_MS = 400;

// Build a SparkReportWatcher over the live `console_log` feed. The console
// tailer ingests spark's async "upload complete" broadcast — including the bare
// report URL — so once it lands we can read it back even though it never
// reached the command reply. Polls from the pre-stop mark until the spark link
// appears or the grace window closes.
export function consoleReportWatcher(deps: {
  db: ConsoleDb;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  graceMs?: number;
  pollMs?: number;
}): SparkReportWatcher {
  const now = deps.now ?? Date.now;
  const graceMs = deps.graceMs ?? REPORT_GRACE_MS;
  const pollMs = deps.pollMs ?? REPORT_POLL_MS;
  return {
    mark: () => latestConsoleSeq(deps.db),
    awaitReportUrl: async (mark) => {
      const deadline = now() + graceMs;
      let cursor = mark;
      for (;;) {
        for (const row of listConsoleLog(deps.db, { since: cursor })) {
          cursor = Math.max(cursor, row.seq);
          // Scan arbitrary console lines for spark's host only — never the
          // any-URL fallback, which an unrelated plugin link could trip.
          const url = parseSparkReportUrl(row.message, { sparkHostOnly: true });
          if (url) return url;
        }
        if (now() >= deadline) return null;
        await deps.sleep(pollMs);
      }
    },
  };
}

// Probe whether spark is present on a running server by asking the server
// itself, not the loadout. This is the only honest signal on the plugin family
// (Paper/Purpur/Folia), where spark is bundled or a manual plugin rather than a
// Beacon-managed Modrinth mod. A bare `/spark` prints usage when present and
// "unknown command" when absent; it has no side effects.
export async function detectSparkInstalled(
  exec: (command: string) => Promise<string>,
): Promise<boolean> {
  const reply = await exec("spark");
  return !isUnknownCommand(reply);
}

function isUnknownCommand(reply: string): boolean {
  return /unknown or incomplete command|unknown command|incorrect argument for command/i.test(
    reply,
  );
}

// spark's reply when a profiler is already active, e.g. "The profiler is
// already running! Use '/spark profiler stop'…".
function isAlreadyRunning(reply: string): boolean {
  return /already running|already in progress|profiler is already/i.test(reply);
}

function trimReply(reply: string): string {
  return reply.replace(/§./g, "").trim().slice(0, 300);
}
