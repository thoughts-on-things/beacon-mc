import { writeSync } from "node:fs";
import { setColorEnabled } from "./ansi.js";

/**
 * Output captured from a `panel` action so the dashboard can render it in a
 * scrollable in-app panel instead of leaving the user in plain stdout.
 */
export type PanelCapture = {
  /** Captured combined stdout + stderr, ANSI-stripped and line-split. */
  lines: string[];
  /** Process-style exit code returned by the command function. */
  code: number;
  /** Wall-clock duration of the command, in milliseconds. */
  durationMs: number;
};

const ANSI_PATTERN = /\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, "");
}

/**
 * Run a `panel` command with its stdout/stderr diverted into a buffer.
 *
 * The dashboard app is stopped before this runs, so the terminal is ours: we
 * paint a live spinner straight to fd 1 (bypassing the patched `write`) while
 * the command's own `console.log` output is captured for later display.
 */
export async function runPanelCommand(
  label: string,
  fn: () => Promise<number>,
): Promise<PanelCapture> {
  const startedAt = Date.now();
  const stopSpinner = startSpinner(label);

  const chunks: string[] = [];
  const realStdout = process.stdout.write.bind(process.stdout);
  const realStderr = process.stderr.write.bind(process.stderr);
  const sink = makeSink(chunks);

  // Captured output should never carry ANSI color: it would render as
  // literal escape garbage inside a Rezi text node.
  setColorEnabled(false);
  (process.stdout as NodeJS.WriteStream).write = sink;
  (process.stderr as NodeJS.WriteStream).write = sink;

  let code = 0;
  try {
    code = await fn();
  } catch (err) {
    chunks.push(`\n${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    code = 1;
  } finally {
    (process.stdout as NodeJS.WriteStream).write = realStdout;
    (process.stderr as NodeJS.WriteStream).write = realStderr;
    setColorEnabled(process.env.NO_COLOR == null && process.env.TERM !== "dumb" && Boolean(process.stdout.isTTY));
    stopSpinner();
  }

  const text = stripAnsi(chunks.join("")).replace(/\s+$/, "");
  const lines = text.length > 0 ? text.split("\n") : ["(command produced no output)"];
  return { lines, code, durationMs: Date.now() - startedAt };
}

function makeSink(chunks: string[]): NodeJS.WriteStream["write"] {
  return ((chunk: string | Uint8Array, encoding?: unknown, cb?: unknown): boolean => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    const done = typeof encoding === "function" ? encoding : cb;
    if (typeof done === "function") (done as () => void)();
    return true;
  }) as NodeJS.WriteStream["write"];
}

const SPINNER_FRAMES = ["◴", "◷", "◶", "◵"];

/**
 * Paint an animated spinner directly to fd 1. Uses `writeSync` so it keeps
 * working even while `process.stdout.write` is patched for output capture.
 */
function startSpinner(label: string): () => void {
  const tty = Boolean(process.stdout.isTTY);
  if (!tty) {
    return () => {};
  }

  let frame = 0;
  const paint = () => {
    const glyph = SPINNER_FRAMES[frame % SPINNER_FRAMES.length];
    frame += 1;
    try {
      writeSync(1, `\r[2K  [32m${glyph}[0m  ${label}[2m: running…[0m`);
    } catch {
      // Ignore transient EAGAIN on slow pipes; the next tick repaints.
    }
  };

  try {
    writeSync(1, "[?25l"); // hide cursor
  } catch {
    // Non-fatal: cursor stays visible.
  }
  paint();
  const timer = setInterval(paint, 110);
  timer.unref?.();

  return () => {
    clearInterval(timer);
    try {
      writeSync(1, "\r[2K[?25h"); // clear line, restore cursor
    } catch {
      // Non-fatal.
    }
  };
}
