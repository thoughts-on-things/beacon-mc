import assert from "node:assert/strict";
import { test } from "node:test";
import type { DB } from "../db/client.js";
import {
  _resetExecutorForTests,
  setExecutor,
} from "../lib/operations-executor-singleton.js";
import type { OperationsExecutor } from "../lib/operations-executor.js";
import type { VerbContext } from "./registry.js";
import { recreate } from "./lifecycle.js";

function ctx(): VerbContext {
  return {
    db: {} as DB,
    caller: {
      userId: "admin-1",
      role: "admin",
      status: "approved",
    },
    requestId: "req-1",
  };
}

test("lifecycle.recreate forwards the unsafe downgrade bypass to the executor", async () => {
  _resetExecutorForTests();
  let capturedArgs: unknown;
  const exec = {
    enqueue(kind: string, args: unknown) {
      assert.equal(kind, "lifecycle.recreate");
      capturedArgs = args;
      return { id: "op-1", alreadyRunning: false };
    },
  } as unknown as OperationsExecutor;

  try {
    setExecutor(exec);
    const result = await recreate.handler(
      {
        envOverrides: { VERSION: "1.21.4" },
        allowUnsafeVersionDowngrade: true,
      },
      ctx(),
    );

    assert.deepEqual(result, {
      operationId: "op-1",
      alreadyRunning: false,
    });
    assert.deepEqual(capturedArgs, {
      reason: null,
      envOverrides: { VERSION: "1.21.4" },
      delaySeconds: undefined,
      warningMessage: undefined,
      allowUnsafeVersionDowngrade: true,
      allowCrossFormatLoaderSwitch: undefined,
    });
  } finally {
    _resetExecutorForTests();
  }
});
