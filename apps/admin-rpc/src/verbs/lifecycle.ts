import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";

export const restart = defineVerb("lifecycle.restart", async (args, ctx) => {
  const executor = getExecutor();
  const result = executor.enqueue(
    "lifecycle.restart",
    {
      reason: args.reason ?? null,
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
    },
    {
      requestedByUserId: ctx.caller.userId,
      requestId: ctx.requestId,
    },
  );
  return {
    operationId: result.id,
    alreadyRunning: result.alreadyRunning,
  };
});

export const stop = defineVerb("lifecycle.stop", async (args, ctx) => {
  const executor = getExecutor();
  const result = executor.enqueue(
    "lifecycle.stop",
    {
      reason: args.reason ?? null,
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
    },
    {
      requestedByUserId: ctx.caller.userId,
      requestId: ctx.requestId,
    },
  );
  return {
    operationId: result.id,
    alreadyRunning: result.alreadyRunning,
  };
});

export const start = defineVerb("lifecycle.start", async (args, ctx) => {
  const executor = getExecutor();
  const result = executor.enqueue(
    "lifecycle.start",
    { reason: args.reason ?? null },
    {
      requestedByUserId: ctx.caller.userId,
      requestId: ctx.requestId,
    },
  );
  return {
    operationId: result.id,
    alreadyRunning: result.alreadyRunning,
  };
});

export const recreate = defineVerb("lifecycle.recreate", async (args, ctx) => {
  const executor = getExecutor();
  const result = executor.enqueue(
    "lifecycle.recreate",
    {
      reason: args.reason ?? null,
      envOverrides: args.envOverrides ?? {},
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
      allowUnsafeVersionDowngrade: args.allowUnsafeVersionDowngrade,
      allowCrossFormatLoaderSwitch: args.allowCrossFormatLoaderSwitch,
    },
    {
      requestedByUserId: ctx.caller.userId,
      requestId: ctx.requestId,
    },
  );
  return {
    operationId: result.id,
    alreadyRunning: result.alreadyRunning,
  };
});
