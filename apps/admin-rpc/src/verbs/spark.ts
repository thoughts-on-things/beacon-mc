// Optional spark profiler integration — loader-aware.
//
// How spark reaches a server depends on the loader, because the Modrinth
// `spark` project publishes ONLY mod-loader builds (fabric/quilt/forge/
// neoforge):
//
//   - Mod loaders: spark is a Modrinth mod carried in the ACTIVE loadout's
//     server mods (the source of truth). `spark.setEnabled` adds it PINNED to a
//     loader+version-compatible build (resolved against Modrinth, exactly like
//     voice) and applies through the audited recreate. The loadout stays total
//     and verified — no unpinned hole — and a missing build fails LOUDLY here
//     rather than poisoning the loadout with a mod that can't load.
//   - Plugin family (Paper/Purpur/Folia): spark is NOT on that Modrinth
//     project, so the loadout can't carry it. Paper/Purpur bundle it from
//     1.21+, and otherwise it's a manual plugin — either way readiness is
//     DETECTED LIVE through the server console (`/spark`), never read from the loadout.
//   - Vanilla: no plugin or mod surface.
//
// `spark.get` reports readiness for the Performance card; `spark.profile` runs a
// short CPU profile through the console (start → wait → stop) on any loader that has spark
// present. Deep profiling stays with the in-game `/spark profiler` command.

import {
  addToSelection,
  parseServerModsSelection,
  selectionFromEnv,
  removeFromSelection,
  serializeServerModsSelection,
} from "@beacon/shared/server-mods-service";
import {
  ensureActiveLoadout,
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
  saveLoadout,
  type Loadout,
} from "@beacon/shared/loadouts-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import {
  resolveActiveLoader,
  type ServerLoader,
} from "@beacon/shared/server-loader";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";
import {
  clampSparkProfileSeconds,
  hasSpark,
  sparkBundledWithServer,
  SPARK_SLUG,
} from "@beacon/shared/spark";

import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import { getLiveContainerEnv } from "../lib/live-container-env.js";
import { getModProvider } from "../lib/mod-providers.js";
import { gameServer, ServerUnavailableError } from "../lib/server/index.js";
import {
  consoleReportWatcher,
  detectSparkInstalled,
  runSparkProfile,
} from "../lib/spark-profiler.js";

type SparkContext = {
  managed: Record<string, string>;
  live: Record<string, string>;
  active: Loadout | null;
  // The desired server-mod set (active loadout's, else the live env).
  desiredMods: string;
  // What the running server actually has (applied snapshot, else live env).
  appliedMods: string;
  loader: ServerLoader;
  // The Minecraft version the next boot runs.
  mcVersion: string;
};

async function resolveSparkContext(ctx: {
  db: Parameters<typeof getManagedEnv>[0];
}): Promise<SparkContext> {
  const managed = getManagedEnv(ctx.db);
  const live = await getLiveContainerEnv();
  const activeId = getActiveLoadoutId(ctx.db);
  const active = activeId ? getLoadout(ctx.db, activeId) : null;
  const applied = getAppliedLoadout(ctx.db);
  const liveMods = serializeServerModsSelection(
    parseServerModsSelection(
      managed.MODRINTH_PROJECTS ||
        live.MODRINTH_PROJECTS ||
        process.env.MC_MODRINTH_PROJECTS ||
        "",
    ),
  );
  const desiredMods = active ? active.modsEnv : liveMods;
  const appliedMods = applied
    ? applied.modsEnv
    : live.MODRINTH_PROJECTS || process.env.MC_MODRINTH_PROJECTS || "";
  // The loader the next boot runs: the active loadout's declared TYPE, else the
  // effective live/managed env.
  const loaderEnv = active ? active.env : { ...live, ...managed };
  const loader = resolveActiveLoader(loaderEnv);
  const mcVersion = (
    active?.env.VERSION ||
    managed.VERSION ||
    live.VERSION ||
    process.env.MC_VERSION ||
    ""
  ).trim();
  return { managed, live, active, desiredMods, appliedMods, loader, mcVersion };
}

export const get = defineVerb("spark.get", async (_args, ctx) => {
  const { loader, active, desiredMods, appliedMods, mcVersion } =
    await resolveSparkContext(ctx);
  const base = {
    compatible: loader.kind !== "vanilla",
    loaderId: loader.id,
    loaderLabel: loader.label,
    loaderKind: loader.kind,
    hasActiveLoadout: active !== null,
    operationInFlight: getExecutor().isRunning(),
  };

  if (loader.kind === "vanilla") {
    return {
      ...base,
      delivery: "none" as const,
      manageable: false,
      bundled: false,
      ready: false,
      applied: false,
      serverReachable: true,
      reason:
        "Vanilla has no plugin or mod surface. Switch to Paper or a mod loader to profile with spark.",
    };
  }

  if (loader.kind === "mod") {
    // Mod loaders: the Modrinth `spark` mod IS published here, so the loadout is
    // the source of truth — added/removed (pinned) through `spark.setEnabled`.
    return {
      ...base,
      delivery: "modrinth" as const,
      manageable: true,
      bundled: false,
      ready: hasSpark(desiredMods),
      applied: hasSpark(appliedMods),
      serverReachable: true,
      reason: null,
    };
  }

  // Plugin family (Paper/Purpur/Folia): spark isn't on the Modrinth `spark`
  // project, so the loadout's mod set can't carry it. Detect it live — it's
  // bundled on Paper/Purpur 1.21+, or a manual plugin otherwise.
  const bundled = sparkBundledWithServer(loader, mcVersion);
  let present = false;
  let serverReachable = true;
  try {
    present = await detectSparkInstalled(gameServer().console.run);
  } catch {
    // Server down (or any probe failure): we can't confirm — say so honestly
    // rather than offer a broken install path.
    serverReachable = false;
  }
  const reason = present
    ? null
    : !serverReachable
      ? "Start the server so Beacon can detect spark."
      : bundled
        ? `spark ships with ${loader.label} on Minecraft ${mcVersion || "1.21+"}. If it isn't responding, your build may predate the bundle — add the spark plugin from spark.lucko.me.`
        : `spark isn't on this ${loader.label} server. It isn't published on Modrinth for ${loader.label}; install the spark plugin from spark.lucko.me (Paper/Purpur 1.21+ bundle it).`;
  return {
    ...base,
    delivery: "plugin" as const,
    manageable: false,
    bundled,
    ready: present,
    applied: present,
    serverReachable,
    reason,
  };
});

export const setEnabled = defineVerb("spark.setEnabled", async (args, ctx) => {
  const cx = await resolveSparkContext(ctx);
  // spark is only Beacon-managed on the mod loaders, where it's a Modrinth mod.
  // On the plugin family it's bundled (Paper/Purpur 1.21+) or a manual plugin —
  // nothing the loadout can carry — and Vanilla has no surface at all. Refuse
  // loudly rather than write an entry that can't install.
  if (cx.loader.kind !== "mod") {
    throw new Error(
      cx.loader.kind === "plugin"
        ? `spark can't be added through Beacon on ${cx.loader.label}: it isn't published on Modrinth for ${cx.loader.label}. Paper/Purpur 1.21+ bundle it; otherwise install the spark plugin from spark.lucko.me.`
        : "spark needs a mod loader to be added through Beacon; Vanilla has no plugin or mod surface.",
    );
  }
  const mcVersion = requireExplicitMcVersion(cx.mcVersion);

  // Resolve the desired-state target: the active loadout, materialising one
  // from the live server first if a bare beacon has never been configured —
  // exactly as voice.apply does.
  const target =
    cx.active ??
    ensureActiveLoadout(
      ctx.db,
      {
        name: "Current server",
        description: null,
        managedEnv: { ...cx.live, ...cx.managed },
        modsEnv: cx.desiredMods,
        worldName: resolveActiveWorldName({ ...cx.live, ...cx.managed }),
      },
      ctx.caller.userId,
    );

  const selection = parseServerModsSelection(target.modsEnv);
  const already = selection.entries.some(
    (entry) => entry.slug.toLowerCase() === SPARK_SLUG,
  );
  if (args.enabled === already) {
    return { changed: false, operationId: null, alreadyRunning: false };
  }

  // Pin spark to a build that actually matches this loader + Minecraft version
  // (resolved against Modrinth, exactly like voice). This keeps the loadout
  // total and verified at save — no unpinned hole that defeats the loader/MC
  // checks — and fails LOUDLY below if no build exists, instead of committing a
  // loadout entry that crash-loops the next apply.
  let modsEnv: string;
  if (args.enabled) {
    const versionId = await resolveSparkServerVersionId(cx.loader, mcVersion);
    modsEnv = serializeServerModsSelection(
      addToSelection(selection, {
        provider: "modrinth",
        slug: SPARK_SLUG,
        versionId,
      }),
    );
  } else {
    modsEnv = serializeServerModsSelection(
      removeFromSelection(selection, SPARK_SLUG),
    );
  }

  saveLoadout(ctx.db, {
    id: target.id,
    name: target.name,
    description: target.description,
    worldName: target.worldName,
    env: target.env,
    modsEnv,
    createdByUserId: target.createdByUserId,
    clientMods: target.clientMods,
    clientLoader: target.clientLoader,
    clientLoaderVersion: target.clientLoaderVersion,
    shared: target.shared,
    clientPackName: target.clientPackName,
    clientPackSummary: target.clientPackSummary,
  });

  const result = getExecutor().enqueue(
    "lifecycle.recreate",
    {
      reason: args.enabled ? "add spark profiler" : "remove spark profiler",
      envOverrides: {},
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

export const profile = defineVerb("spark.profile", async (args, ctx) => {
  const { loader } = await resolveSparkContext(ctx);
  const durationSeconds = clampSparkProfileSeconds(args.durationSeconds);

  if (loader.kind === "vanilla") {
    return {
      status: "unsupported-loader",
      reportUrl: null,
      durationSeconds,
      detail:
        "Vanilla has no plugin or mod surface. Switch to Paper or a mod loader to run spark.",
    };
  }

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  try {
    const result = await runSparkProfile({
      exec: gameServer().console.run,
      sleep,
      durationSeconds,
      // spark uploads off-thread, so the stop reply rarely carries the link;
      // recover it from the live console feed where the broadcast lands.
      reportWatcher: consoleReportWatcher({ db: ctx.db, sleep }),
    });
    if (result.status === "not-installed") {
      return {
        status: "not-installed",
        reportUrl: null,
        durationSeconds,
        detail:
          loader.kind === "mod"
            ? "spark isn't on this server. Add the spark mod above, apply, then profile."
            : "spark isn't responding. Paper/Purpur 1.21+ bundle it; otherwise install the spark plugin from spark.lucko.me.",
      };
    }
    if (result.status === "no-report") {
      return {
        status: "no-report",
        reportUrl: null,
        durationSeconds,
        detail:
          result.detail ||
          "spark ran but didn't return a report link. Try `/spark profiler` in-game.",
      };
    }
    return { status: "ok", reportUrl: result.reportUrl, durationSeconds, detail: "" };
  } catch (err) {
    if (err instanceof ServerUnavailableError) {
      return {
        status: "unavailable",
        reportUrl: null,
        durationSeconds,
        detail: "The Minecraft server is unreachable.",
      };
    }
    throw err;
  }
});

// Resolves a stable spark build for the SERVER mod loader and returns its
// version id to pin (mirrors voice's resolver). spark publishes mod-loader
// builds on Modrinth; this picks the newest release for the loader + version,
// and throws a plain-language error when none exists so the toggle fails before
// it can write a loadout entry that won't load.
async function resolveSparkServerVersionId(
  loader: ServerLoader,
  mcVersion: string,
): Promise<string> {
  const versions = await getModProvider().listVersions(SPARK_SLUG, {
    loaders: loader.facets,
    gameVersions: [mcVersion],
  });
  const picked =
    versions.find((version) => version.versionType === "release") ?? versions[0];
  if (!picked) {
    throw new Error(
      `No spark build for ${loader.label} on Minecraft ${mcVersion}. ` +
        "Pin a Minecraft version spark supports before adding it.",
    );
  }
  return picked.versionId;
}

function requireExplicitMcVersion(raw: string): string {
  const version = raw.trim();
  if (!version || parseMinecraftReleaseVersion(version) === null) {
    throw new Error("Set an explicit Minecraft version before adding spark.");
  }
  return version;
}
