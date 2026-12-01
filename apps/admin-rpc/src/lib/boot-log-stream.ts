// Surfaces a booting container's own stdout/stderr into the operation log
// while the lifecycle handler is parked in `waitForHealthy`. Without this the
// UI shows a frozen `→ waiting-healthcheck` for up to the whole healthcheck
// timeout (Paper is 30-90s on a warm world; a fresh modded world is minutes)
// with no sign of what the server is doing. We poll the Docker logs endpoint
// with timestamps, emit only lines newer than the last one we forwarded, and
// let the existing sqlite → SSE pipeline carry them to the activity page.
//
// Best-effort by design: a transient Docker read error never disturbs the
// boot wait, and we never throw out of the pump. The handler's own failure
// path still dumps a consolidated tail on its own.
import type { DockerClient } from "./docker.js";

export type BootLogLine = { tsMs: number; text: string };

// Docker prefixes every line with an RFC3339 timestamp when we request
// `timestamps=1`. Split the window into newline-terminated lines, strip the
// timestamp prefix, and parse it to ms so the caller can dedupe across polls.
// A trailing partial line (no newline yet) is dropped: the next poll re-fetches
// the same wall-clock second and captures it complete, deduped by timestamp.
export function parseTimestampedLogLines(text: string): BootLogLine[] {
  if (!text) return [];
  const rawLines = text.split("\n");
  // Drop the final element unconditionally: a clean-ended buffer leaves a
  // trailing "" there, and a partial-ended buffer leaves an incomplete line
  // we want to skip until the next poll re-fetches it whole.
  rawLines.pop();
  const out: BootLogLine[] = [];
  for (const raw of rawLines) {
    if (!raw) continue;
    const sp = raw.indexOf(" ");
    if (sp <= 0) continue;
    const tsMs = Date.parse(raw.slice(0, sp));
    if (Number.isNaN(tsMs)) continue;
    out.push({ tsMs, text: raw.slice(sp + 1) });
  }
  return out;
}

// Maps a Minecraft/itzg log line to a log level so warnings and errors get
// colour in the activity pane. Only the bracketed level header drives this
// (`[21:54:39 INFO]:`, `[21:54:39] [Server thread/WARN]:`), so a benign line
// that merely mentions the word "error" in prose can't turn the row red.
export function classifyMinecraftLogLevel(
  text: string,
): "info" | "warn" | "error" {
  const headerEnd = text.indexOf("]:");
  if (headerEnd < 0) return "info";
  const header = text.slice(0, headerEnd + 1);
  if (/\b(?:ERROR|FATAL|SEVERE)\b/.test(header)) return "error";
  if (/\bWARN(?:ING)?\b/.test(header)) return "warn";
  return "info";
}

export type BootLogEmit = (line: {
  level: "info" | "warn" | "error";
  text: string;
}) => void;

export type BootLogStreamDeps = {
  docker: Pick<DockerClient, "tailLogs">;
  containerName: string;
  // Wall-clock at which the booting container was (re)started. We only forward
  // lines newer than this so a recreate doesn't replay the previous boot.
  sinceMs: number;
  emit: BootLogEmit;
  // Test seam for the poll delay. Production leaves this unset and uses an
  // internal timer that `stop()` interrupts, so the streamer's cadence stays
  // out of the operation's own (asserted) sleep budget.
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  // Caps the live stream so a chatty modded boot (or a crash-loop) can't flood
  // sqlite. The handler's failure path still captures the final tail itself.
  maxLines?: number;
  maxLineLength?: number;
};

export type BootLogStream = { stop: () => Promise<void> };

const DEFAULT_POLL_MS = 1_500;
const DEFAULT_MAX_LINES = 600;
const DEFAULT_MAX_LINE_LEN = 500;

// Starts forwarding container logs immediately and returns a handle whose
// `stop()` resolves once the in-flight poll has unwound. Call it from a
// `finally` around the healthcheck wait.
export function startBootLogStream(deps: BootLogStreamDeps): BootLogStream {
  const pollMs = deps.pollIntervalMs ?? DEFAULT_POLL_MS;
  const maxLines = deps.maxLines ?? DEFAULT_MAX_LINES;
  const maxLen = deps.maxLineLength ?? DEFAULT_MAX_LINE_LEN;

  let stopped = false;
  let emitted = 0;
  // Re-fetch from one second before the (re)start so a line written in the
  // same wall-clock second the container booted isn't missed; the per-line
  // timestamp filter below drops anything we've already forwarded.
  let cursorSec = Math.floor((deps.sinceMs - 1_000) / 1_000);
  let lastTsMs = deps.sinceMs;

  // Internal interruptible delay so `stop()` returns promptly instead of
  // waiting out a poll. Overridden by `deps.sleep` in unit tests.
  let interrupt: (() => void) | null = null;
  const delay =
    deps.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          interrupt = null;
          resolve();
        }, ms);
        interrupt = () => {
          clearTimeout(timer);
          interrupt = null;
          resolve();
        };
      }));

  const pump = async (): Promise<void> => {
    while (!stopped) {
      try {
        const text = await deps.docker.tailLogs(deps.containerName, {
          sinceUnixSec: cursorSec,
          timestamps: true,
        });
        if (stopped) break;
        for (const line of parseTimestampedLogLines(text)) {
          if (line.tsMs <= lastTsMs) continue;
          lastTsMs = line.tsMs;
          cursorSec = Math.floor(line.tsMs / 1_000);
          if (emitted >= maxLines) {
            try {
              deps.emit({
                level: "info",
                text: `… live server log truncated after ${maxLines} lines; full output remains in the server console`,
              });
            } catch {
              /* emit throws only on cancel; we're stopping anyway */
            }
            stopped = true;
            break;
          }
          const body =
            line.text.length > maxLen
              ? `${line.text.slice(0, maxLen)}…`
              : line.text;
          try {
            deps.emit({ level: classifyMinecraftLogLevel(line.text), text: body });
            emitted += 1;
          } catch {
            // emit throws when the operation is canceled: stop streaming.
            stopped = true;
            break;
          }
        }
      } catch {
        // Best-effort: a transient docker read shouldn't disturb the boot
        // wait. Retry on the next tick.
      }
      if (stopped) break;
      try {
        await delay(pollMs);
      } catch {
        stopped = true;
      }
    }
  };

  const done = pump();
  return {
    stop: async () => {
      stopped = true;
      interrupt?.();
      await done.catch(() => {});
    },
  };
}
