// A process-wide mutex: each call waits for the previous one to settle
// (success or failure) before it runs, so one failing section never wedges the
// queue. Single-process only — there is exactly one admin-rpc.
//
// The game console uses one to serialize every command on its connection
// (see console.ts for why that matters beyond the socket itself).
export type SerialLock = <T>(fn: () => Promise<T>) => Promise<T>;

export function createSerialLock(): SerialLock {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    // Keep the chain alive but swallow the outcome, so a rejection here
    // doesn't reject the *next* waiter (it only cares that the slot is free).
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
