// A process-wide mutex over RCON access. admin-rpc holds a single shared RCON
// connection (rcon.ts) and several callers drive it: the operator console, the
// autocomplete `/help` harvest, the 5s metrics sampler (`tps`/`mspt`/entity),
// and the allowlist/op reconcilers. Most just send one command, but the console
// needs an *exclusive* window: after it sends a command it reads the command's
// output back out of `latest.log`, and any other RCON command whose `[Rcon]`
// output lands in that window would be misattributed to the operator's command.
//
// Serializing every RCON command behind one lock makes those windows clean and
// also keeps logically-distinct commands from interleaving on the one socket.
// The lock is a simple promise chain: each call waits for the previous to settle
// (success or failure) before running, so one failing command never wedges the
// queue. Single-process only — there is exactly one admin-rpc.

let tail: Promise<unknown> = Promise.resolve();

export function withRconLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  // Keep the chain alive but swallow the result/err so a rejection here doesn't
  // reject the *next* waiter (they only care that the slot is free).
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// Test seam: reset the chain so a failed/abandoned lock from one test can't
// serialize behind into the next.
export function _resetRconLockForTests(): void {
  tail = Promise.resolve();
}
