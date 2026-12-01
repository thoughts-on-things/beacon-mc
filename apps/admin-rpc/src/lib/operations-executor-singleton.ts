// Process-wide singleton for the operations executor. The router doesn't
// know about it (VerbContext stays minimal); verb handlers grab it via
// this module the same way they grab the rcon client.

import type { OperationsExecutor } from "./operations-executor.js";

let instance: OperationsExecutor | null = null;

export function setExecutor(exec: OperationsExecutor): void {
  if (instance) {
    throw new Error("operations executor already initialised");
  }
  instance = exec;
}

export function getExecutor(): OperationsExecutor {
  if (!instance) {
    throw new Error(
      "operations executor not initialised: verb called before boot wiring",
    );
  }
  return instance;
}

// Test-only helper. Resets the singleton between tests so we don't see
// "already initialised" failures in parallel runs.
export function _resetExecutorForTests(): void {
  instance = null;
}
