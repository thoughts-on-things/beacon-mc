// Loader switch is destructive: plugins and mods don't carry across
// loader kinds: so it is separate from the per-field settings save.
// Enqueues a `loader.switch` operation: backup, then recreate.

import { defineVerb } from "./registry.js";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import {
  getLoaderById,
  loaderSwitchEnv,
  resolveEffectiveLoader,
} from "@beacon/shared/server-loader";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";
import { getLiveContainerEnv, getLiveLoader } from "../lib/live-container-env.js";
import { checkLoaderCompat, listLoaderVersions } from "../lib/loader-compat.js";
import { assessLoaderWorldCompat } from "../lib/operations-executor.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";

export const switchLoader = defineVerb("loader.switch", async (args, ctx) => {
  const target = getLoaderById(args.targetLoaderId);
  if (!target) {
    throw new Error(`unknown server loader: ${args.targetLoaderId}`);
  }

  // Managed `TYPE` override wins over the live env, so a queued-but-
  // unapplied switch is still detected as the current loader.
  const managed = getManagedEnv(ctx.db);
  const live = await getLiveContainerEnv();
  const current = resolveEffectiveLoader(managed, live);
  if (current.id === target.id) {
    throw new Error(
      `the server is already running the ${target.label} loader`,
    );
  }

  // Pre-flight compatibility check. A mod loader with no build for the
  // running Minecraft version fails inside the container: but only
  // after this op has taken a full world backup and recreated the
  // container. Reject an impossible switch here, before any of that
  // runs. An `unknown` result (metadata API unreachable, or a version
  // scheme we can't map) deliberately falls through: the recreate
  // rollback is the safety net for a switch that fails anyway.
  const mcVersion = (managed.VERSION ?? live.VERSION ?? "").trim();
  if (parseMinecraftReleaseVersion(mcVersion) === null) {
    throw new Error("MC_VERSION must be set to an explicit Minecraft release before switching loaders.");
  }
  const compat = await checkLoaderCompat(target, mcVersion);
  if (compat.status === "incompatible") {
    throw new Error(compat.reason);
  }

  // World-format pre-flight. A Bukkit-family world (Paper/Purpur/Folia) can't
  // load on a vanilla-family loader (Vanilla + the mod loaders): the server
  // boots into "Overworld settings missing" and crash-loops until the recreate
  // rolls back. Reject that direction here — before the full backup + recreate,
  // while the dialog is still open — unless the operator explicitly opted in.
  // The reverse (vanilla → Bukkit) is a supported conversion, and a fresh /
  // not-yet-generated world has no data to mismatch, so the assessment allows
  // both. The recreate handler re-checks authoritatively; rollback is the net.
  const worldCompat = await assessLoaderWorldCompat({
    fromLoader: current,
    toLoader: target,
    targetWorld: resolveActiveWorldName({ ...live, ...managed }),
  });
  if (worldCompat.kind === "blocked" && !args.allowCrossFormatLoaderSwitch) {
    throw new Error(worldCompat.warning);
  }

  const envOverrides = loaderSwitchEnv(target);

  const executor = getExecutor();
  const result = executor.enqueue(
    "loader.switch",
    {
      fromLoaderId: current.id,
      toLoaderId: target.id,
      reason: args.reason ?? `switch server loader to ${target.label}`,
      envOverrides,
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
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

export const versions = defineVerb("loader.versions", async ({ loaderId }) => {
  const loader = loaderId ? getLoaderById(loaderId) : await getLiveLoader();
  if (!loader) throw new Error(`unknown server loader: ${loaderId}`);
  return { loaderLabel: loader.label, ...(await listLoaderVersions(loader)) };
});
