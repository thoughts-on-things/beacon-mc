/**
 * Run `fn` inside the terminal's alternate screen buffer so the TUI never
 * pollutes scrollback. On exit (clean, signal, or crash) we restore the
 * primary buffer and re-show the cursor.
 *
 * Non-TTY callers pass through untouched so piped output (`beacon | tee`)
 * keeps working.
 */
const ENTER = "[?1049h[H";
const LEAVE = "[?1049l[?25h";

export async function withAltScreen<T>(fn: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY) return fn();

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    try {
      process.stdout.write(LEAVE);
    } catch {
      // Terminal already gone; nothing to do.
    }
  };

  // Belt-and-braces teardown. Node only emits `exit` for `process.exit()` or
  // natural drain, so signal-driven termination (Ctrl-C while a handoff is
  // running, kill from a parent) would otherwise leave the terminal in the
  // alt buffer with the cursor hidden. Restore on every plausible exit path.
  const onExit = () => restore();
  const onSignal = (signal: NodeJS.Signals) => {
    restore();
    // Match the OS convention so callers see exit code 130/143.
    process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 129);
  };
  process.once("exit", onExit);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.once("SIGHUP", onSignal);

  process.stdout.write(ENTER);
  try {
    return await fn();
  } finally {
    process.off("exit", onExit);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onSignal);
    restore();
  }
}
