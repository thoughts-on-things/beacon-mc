/**
 * Pure helpers for the live game-log console (see flow/game-session.tsx).
 *
 * The Rust spawner streams each JVM output line as a `launch-log` event and
 * keeps a bounded tail behind `launch_log_tail`, so the console can join late
 * and still show the boot lines — and the crash screen can show why a game
 * died even when it never lived long enough to write `logs/latest.log`. These
 * helpers keep the view-side bookkeeping (bounded append, level coloring,
 * exit-code copy) testable without a webview.
 */

/** Lines kept in the rendered console. Smaller than the native tail: the DOM
 *  pays per line, and the Copy action re-reads the full native tail anyway. */
export const LOG_VIEW_CAP = 600;

/** One `launch-log` event from the native spawner. */
export interface LaunchLogEvent {
  id: number;
  stream: "stdout" | "stderr";
  line: string;
}

/** Append a batch to the rendered lines, keeping only the newest `cap`. */
export function appendLogLines(
  existing: string[],
  incoming: string[],
  cap: number = LOG_VIEW_CAP,
): string[] {
  if (incoming.length === 0) return existing;
  const merged = existing.concat(incoming);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export type LogLevel = "info" | "warn" | "error";

/**
 * Classify a log line for coloring. Matches the log4j-style `[...]` markers
 * Minecraft and the loaders emit, plus bare JVM failures (stack traces, module
 * resolution errors) that never go through a logger at all.
 */
export function logLineLevel(line: string): LogLevel {
  if (
    /\b(ERROR|FATAL|SEVERE)\b/.test(line) ||
    /^\s+at\s/.test(line) ||
    /^Caused by:|Exception\b|^Error(:|\b occurred)/.test(line)
  ) {
    return "error";
  }
  if (/\bWARN(ING)?\b/.test(line)) return "warn";
  return "info";
}

/** Whether an exit code reads as a crash (anything but a clean 0). The caller
 *  overrides this when it asked for the stop itself (the Stop button kills the
 *  process, which reports a non-zero/signal exit). */
export function describeExit(code: number): { crashed: boolean; message: string } {
  if (code === 0) return { crashed: false, message: "Minecraft closed." };
  return {
    crashed: true,
    message: `Minecraft exited unexpectedly (code ${code}).`,
  };
}
