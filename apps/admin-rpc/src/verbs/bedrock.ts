// Managed Bedrock crossplay (Geyser + Floodgate).
//
// Crossplay is a Beacon-internal pseudo-key on the active loadout's env, so it
// rides the existing rails: `bedrock.apply` hands the key to the same
// `lifecycle.recreate` reconcile a settings apply uses, which writes it
// through to the loadout once the new container boots healthy. At recreate the
// key becomes the two plugin downloads (bedrock-container-env.ts) and the
// container publishes the Bedrock UDP port.

import {
  BEDROCK_CROSSPLAY_ENV_KEY,
  BEDROCK_PORT,
  bedrockCrossplayBlocker,
  isBedrockCrossplayEnabled,
} from "@beacon/shared/bedrock-crossplay";
import {
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
} from "@beacon/shared/loadouts-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { resolveActiveLoader } from "@beacon/shared/server-loader";

import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import { getLiveContainerEnv } from "../lib/live-container-env.js";

async function resolveBedrockContext(ctx: {
  db: Parameters<typeof getManagedEnv>[0];
}) {
  const managed = getManagedEnv(ctx.db);
  const live = await getLiveContainerEnv();
  const activeId = getActiveLoadoutId(ctx.db);
  const active = activeId ? getLoadout(ctx.db, activeId) : null;
  // The env the next boot runs: the active loadout's, else the effective
  // live/managed env on a bare server.
  const desiredEnv = active ? active.env : { ...live, ...managed };
  const applied = getAppliedLoadout(ctx.db);
  return {
    desiredEnv,
    appliedEnv: applied ? applied.env : { ...live, ...managed },
    loader: resolveActiveLoader(desiredEnv),
  };
}

export const get = defineVerb("bedrock.get", async (_args, ctx) => {
  const { desiredEnv, appliedEnv, loader } = await resolveBedrockContext(ctx);
  const blocker = bedrockCrossplayBlocker(desiredEnv);
  const version = desiredEnv.VERSION?.trim();
  return {
    enabled: isBedrockCrossplayEnabled(desiredEnv),
    applied: isBedrockCrossplayEnabled(appliedEnv),
    compatible: blocker === null,
    reason: blocker,
    loaderLabel: version ? `${loader.label} ${version}` : loader.label,
    publicHost: process.env.MC_PUBLIC_HOST?.trim() || null,
    bedrockPort: readPort(process.env.MC_BEDROCK_HOST_PORT, BEDROCK_PORT),
    internalPort: BEDROCK_PORT,
    operationInFlight: getExecutor().isRunning(),
  };
});

export const apply = defineVerb("bedrock.apply", async (args, ctx) => {
  const { desiredEnv } = await resolveBedrockContext(ctx);
  const blocker = bedrockCrossplayBlocker(desiredEnv);
  if (args.enabled && blocker) {
    throw new Error(blocker);
  }
  if (args.enabled === isBedrockCrossplayEnabled(desiredEnv)) {
    return { changed: false, operationId: null, alreadyRunning: false };
  }

  const result = getExecutor().enqueue(
    "lifecycle.recreate",
    {
      reason: args.enabled
        ? "enable Bedrock crossplay"
        : "disable Bedrock crossplay",
      // Empty string deletes the key, so "off" leaves no trace in the loadout.
      envOverrides: { [BEDROCK_CROSSPLAY_ENV_KEY]: args.enabled ? "TRUE" : "" },
      snapshotTrigger: "pre-mods-apply",
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
    },
    { requestedByUserId: ctx.caller.userId, requestId: ctx.requestId },
  );
  return {
    changed: true,
    operationId: result.id,
    alreadyRunning: result.alreadyRunning,
  };
});

function readPort(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : fallback;
}
