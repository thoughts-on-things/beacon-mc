// Managed proximity voice chat (Simple Voice Chat).
//
// Voice is just a mod with a network port — so it rides the existing rails
// rather than a parallel subsystem. `voice.apply` edits the ACTIVE loadout's
// desired state (the `simple-voice-chat` server mod + the matching client mod)
// and applies it through the same `lifecycle.recreate` reconcile the editor's
// "Apply" button uses. The recreate writes `voicechat-server.properties`; the
// client mod rides the loadout's client pack so every play path — one-click
// Play, the `.mrpack`, the manual guide — installs it. On a Paper server the
// pack targets Fabric (`clientLoader`), because the player's client needs the
// MOD even though the server runs the plugin.

import {
  SIMPLE_VOICE_CHAT_PORT,
  SIMPLE_VOICE_CHAT_SLUG,
  hasSimpleVoiceChat,
  normalizeVoiceChatSettings,
  readVoiceChatSettings,
  upsertVoiceChatSettingsModConfig,
  voiceChatSettingsEqual,
} from "@beacon/shared/voice-chat";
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
import { isClientPackLoader, type ClientPackLoader } from "@beacon/shared/client-pack";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import { getLiveContainerEnv } from "../lib/live-container-env.js";
import { getModProvider } from "../lib/mod-providers.js";
import { resolveVoiceClientMod } from "../lib/voice-client-mod.js";
import { createDockerClient } from "../lib/docker.js";
import { buildVoiceDiagnostics } from "../lib/voice-diagnostics.js";

type VoiceContext = {
  managed: Record<string, string>;
  live: Record<string, string>;
  active: Loadout | null;
  // The desired server-mod set (active loadout's, else the live env).
  desiredMods: string;
  loader: ServerLoader;
  mcVersion: string;
  // The loader players install: the server loader when it's a client loader,
  // else Fabric (a Paper server serves a Fabric pack for the voice mod).
  clientLoader: ClientPackLoader;
};

async function resolveVoiceContext(ctx: {
  db: Parameters<typeof getManagedEnv>[0];
}): Promise<VoiceContext> {
  const managed = getManagedEnv(ctx.db);
  const live = await getLiveContainerEnv();
  const activeId = getActiveLoadoutId(ctx.db);
  const active = activeId ? getLoadout(ctx.db, activeId) : null;
  const liveMods = serializeServerModsSelection(
    parseServerModsSelection(
      managed.MODRINTH_PROJECTS ||
        live.MODRINTH_PROJECTS ||
        process.env.MC_MODRINTH_PROJECTS ||
        "",
    ),
  );
  const desiredMods = active ? active.modsEnv : liveMods;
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
  const clientLoader: ClientPackLoader = isClientPackLoader(loader.id)
    ? loader.id
    : "fabric";
  return { managed, live, active, desiredMods, loader, mcVersion, clientLoader };
}

export const get = defineVerb("voice.get", async (_args, ctx) => {
  const { live, active, desiredMods, loader, mcVersion, clientLoader } =
    await resolveVoiceContext(ctx);
  const applied = getAppliedLoadout(ctx.db);
  const appliedMods = applied
    ? applied.modsEnv
    : live.MODRINTH_PROJECTS || process.env.MC_MODRINTH_PROJECTS || "";
  const compatible = loader.kind !== "vanilla";
  const settings = readVoiceChatSettings(active?.modConfig);
  const appliedSettings = readVoiceChatSettings(applied?.modConfig);
  return {
    enabled: hasSimpleVoiceChat(desiredMods),
    applied: hasSimpleVoiceChat(appliedMods),
    settings: settings.settings,
    settingsConfigured: settings.configured,
    appliedSettings: appliedSettings.settings,
    settingsApplied: voiceChatSettingsEqual(
      settings.settings,
      appliedSettings.settings,
    ),
    compatible,
    reason: compatible
      ? null
      : "Proximity voice needs Paper or a mod loader; Vanilla has no plugin or mod surface.",
    loaderId: loader.id,
    loaderLabel: loader.label,
    loaderKind: loader.kind,
    clientLoader,
    mcVersion: parseMinecraftReleaseVersion(mcVersion) !== null ? mcVersion : "",
    publicHost: process.env.MC_PUBLIC_HOST?.trim() || null,
    voicePort: readPort(process.env.MC_VOICE_HOST_PORT, SIMPLE_VOICE_CHAT_PORT),
    internalPort: SIMPLE_VOICE_CHAT_PORT,
    operationInFlight: getExecutor().isRunning(),
    // Voice chat is enabled even though `active` is null only on the bare-server
    // path, where `voice.apply` materialises a loadout first.
    hasActiveLoadout: active !== null,
  };
});

export const configure = defineVerb("voice.configure", async (args, ctx) => {
  const cx = await resolveVoiceContext(ctx);
  if (cx.loader.kind === "vanilla") {
    throw new Error(
      "Proximity voice needs Paper or a mod loader; Vanilla has no plugin or mod surface.",
    );
  }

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

  const nextSettings = normalizeVoiceChatSettings(args.settings);
  const currentSettings = readVoiceChatSettings(target.modConfig).settings;

  // Voice is "live" — and a recreate is the only thing that rewrites
  // `voicechat-server.properties` — only when the mod is both desired (in the
  // loadout) and applied (running). Off / never-applied just stores the
  // settings for the next enable; no recreate.
  const applied = getAppliedLoadout(ctx.db);
  const appliedMods = applied
    ? applied.modsEnv
    : cx.live.MODRINTH_PROJECTS || process.env.MC_MODRINTH_PROJECTS || "";
  const voiceLive =
    hasSimpleVoiceChat(target.modsEnv) && hasSimpleVoiceChat(appliedMods);
  const appliedSettings = readVoiceChatSettings(applied?.modConfig).settings;

  const desiredMatches = voiceChatSettingsEqual(currentSettings, nextSettings);
  const appliedMatches = voiceChatSettingsEqual(appliedSettings, nextSettings);

  // True no-op: the form already equals the desired state AND there's nothing
  // left to push — voice isn't live, or the running server already has these
  // settings. When the desired state matches but the applied snapshot still
  // lags (a prior recreate failed or was canceled — `voice.get` surfaces that
  // as "Restart pending"), fall through to re-enqueue so the config lands.
  if (desiredMatches && (!voiceLive || appliedMatches)) {
    return { changed: false, operationId: null, alreadyRunning: false };
  }

  // A recreate finalizes by snapshotting the active loadout as the applied
  // state. If one is already running, mutating the loadout now would let that
  // in-flight op record THESE settings as applied while it actually booted with
  // the OLD `voicechat-server.properties` — stranding the dashboard with no
  // pending restart. Bail before touching desired state so the operator retries
  // once the server is idle. Only matters when a recreate is the mechanism; the
  // off/never-applied store path has no snapshot to corrupt.
  const executor = getExecutor();
  if (voiceLive && executor.isRunning()) {
    return { changed: false, operationId: null, alreadyRunning: true };
  }

  // Persist the new desired settings. Skipped when only re-triggering a pending
  // apply (desired already equals the form) so the stored modConfig is intact.
  if (!desiredMatches) {
    const modConfig = upsertVoiceChatSettingsModConfig(
      target.modConfig,
      nextSettings,
    );
    saveLoadout(ctx.db, {
      id: target.id,
      name: target.name,
      description: target.description,
      worldName: target.worldName,
      env: target.env,
      modsEnv: target.modsEnv,
      modConfig,
      createdByUserId: target.createdByUserId,
      clientMods: target.clientMods,
      clientLoader: target.clientLoader,
      clientLoaderVersion: target.clientLoaderVersion,
      shared: target.shared,
      clientPackName: target.clientPackName,
      clientPackSummary: target.clientPackSummary,
    });
  }

  if (!voiceLive) {
    return { changed: true, operationId: null, alreadyRunning: false };
  }

  const result = executor.enqueue(
    "lifecycle.recreate",
    {
      reason: "update proximity voice chat settings",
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

export const apply = defineVerb("voice.apply", async (args, ctx) => {
  const cx = await resolveVoiceContext(ctx);
  if (cx.loader.kind === "vanilla") {
    throw new Error(
      "Proximity voice needs Paper or a mod loader; Vanilla has no plugin or mod surface.",
    );
  }
  const mcVersion = requireExplicitMcVersion(cx.mcVersion);

  // Resolve the desired-state target: the active loadout, materialising one
  // from the live server first if a bare beacon has never been configured.
  // `ensureActiveLoadout` captures the seed into a pinned loadout itself — the
  // merged live+managed env keeps the TYPE/VERSION pins a loadout requires.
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
  const alreadyEnabled = selection.entries.some(
    (entry) => entry.slug.toLowerCase() === SIMPLE_VOICE_CHAT_SLUG,
  );
  if (args.enabled === alreadyEnabled) {
    return { changed: false, operationId: null, alreadyRunning: false };
  }

  // A server-loader override is needed only when the server has no client
  // equivalent (Paper/Vanilla); a mod-loader server's pack derives its loader.
  const serverIsClientLoader = isClientPackLoader(cx.loader.id);
  const withoutVoiceMod = target.clientMods.filter(
    (mod) => mod.slug.toLowerCase() !== SIMPLE_VOICE_CHAT_SLUG,
  );

  let modsEnv: string;
  let clientMods = target.clientMods;
  let clientLoader = target.clientLoader;
  let clientLoaderVersion = target.clientLoaderVersion;

  if (args.enabled) {
    const client = getModProvider();
    const [serverVersionId, voiceClient] = await Promise.all([
      resolveServerVoiceVersionId(cx.loader, mcVersion),
      resolveVoiceClientMod({ client, mcVersion, loader: cx.clientLoader }),
    ]);
    modsEnv = serializeServerModsSelection(
      addToSelection(selection, {
        provider: "modrinth",
        slug: SIMPLE_VOICE_CHAT_SLUG,
        versionId: serverVersionId,
      }),
    );
    clientMods = [...withoutVoiceMod, voiceClient.mod];
    clientLoader = serverIsClientLoader ? target.clientLoader : cx.clientLoader;
    // The pack needs a loader build or the launcher + `validateClientPack`
    // reject it (and the `.mrpack` dependency is emitted empty). Fabric/Quilt
    // come from the resolver; Forge/NeoForge have no metadata endpoint, so fall
    // back to the loadout's own loader-version env (FORGE_VERSION/
    // NEOFORGE_VERSION) — the same build the server runs.
    const serverLoaderVersion = cx.loader.versionEnvKey
      ? (target.env[cx.loader.versionEnvKey] ?? "").trim()
      : "";
    clientLoaderVersion =
      target.clientLoaderVersion.trim() ||
      voiceClient.loaderVersion ||
      serverLoaderVersion;
  } else {
    modsEnv = serializeServerModsSelection(
      removeFromSelection(selection, SIMPLE_VOICE_CHAT_SLUG),
    );
    clientMods = withoutVoiceMod;
    // Clear a voice-only Fabric override on a plugin server once nothing else
    // needs a client pack.
    if (!serverIsClientLoader && clientMods.length === 0) {
      clientLoader = "";
      clientLoaderVersion = "";
    }
  }

  // Persist desired state. The client-pack change reaches players immediately
  // (no recreate); the server-mod change applies on the recreate below.
  saveLoadout(ctx.db, {
    id: target.id,
    name: target.name,
    description: target.description,
    worldName: target.worldName,
    env: target.env,
    modsEnv,
    createdByUserId: target.createdByUserId,
    clientMods,
    clientLoader,
    clientLoaderVersion,
    shared: target.shared,
    clientPackName: target.clientPackName,
    clientPackSummary: target.clientPackSummary,
  });

  // Apply: reconcile the live server to the edited active loadout, exactly as
  // the editor's "Apply" button does. The recreate writes the voice config.
  const executor = getExecutor();
  const result = executor.enqueue(
    "lifecycle.recreate",
    {
      reason: args.enabled
        ? "enable proximity voice chat"
        : "disable proximity voice chat",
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

// Runs the server-side voice health check: reads the running container (state,
// UDP port binding, recent logs) and the on-disk `voicechat-server.properties`,
// then assembles an ordered set of pass/warn/fail checks. Read-only — it never
// touches desired state or recreates anything. The external UDP path
// (firewall / cloud SG / router) can't be probed from in here, so it's reported
// as a manual verify step rather than a fabricated green check.
export const diagnose = defineVerb("voice.diagnose", async (_args, ctx) => {
  const cx = await resolveVoiceContext(ctx);
  const applied = getAppliedLoadout(ctx.db);
  const appliedMods = applied
    ? applied.modsEnv
    : cx.live.MODRINTH_PROJECTS || process.env.MC_MODRINTH_PROJECTS || "";
  const pluginApplied = hasSimpleVoiceChat(appliedMods);
  const pluginDesired = hasSimpleVoiceChat(cx.desiredMods);

  const containerName = process.env.MINECRAFT_CONTAINER ?? "minecraft";
  const internalPort = SIMPLE_VOICE_CHAT_PORT;

  let dockerAvailable = true;
  let containerRunning = false;
  let publishedPort: number | null = null;
  let logText = "";
  try {
    const docker = createDockerClient();
    const raw = await docker.inspectRaw(containerName);
    containerRunning = raw.State?.Running ?? false;
    publishedPort = readPublishedUdpPort(raw.HostConfig, internalPort);
    if (containerRunning) {
      logText = await docker
        .tailLogs(containerName, { lines: 1200 })
        .catch(() => "");
    }
  } catch {
    // Docker socket unreachable (e.g. dev outside compose) or container gone —
    // degrade to the facts we can still derive (desired/applied state, config).
    dockerAvailable = false;
  }

  const { path: configPath, text: configText } = await readVoiceConfigFile(
    cx.live,
  );

  return buildVoiceDiagnostics({
    expected: pluginApplied || pluginDesired,
    dockerAvailable,
    containerRunning,
    pluginApplied,
    pluginDesired,
    loaderKind: cx.loader.kind,
    internalPort,
    publishedPort,
    envVoiceHostPort: readPort(
      process.env.MC_VOICE_HOST_PORT,
      SIMPLE_VOICE_CHAT_PORT,
    ),
    publicHost: process.env.MC_PUBLIC_HOST?.trim() || null,
    configPath,
    configText,
    logText,
  });
});

// Pulls the host-side port from the container's `<internal>/udp` binding, or
// null when the container doesn't publish the voice port at all.
function readPublishedUdpPort(
  hostConfig: Record<string, unknown>,
  internalPort: number,
): number | null {
  const bindings = hostConfig?.PortBindings as
    | Record<string, Array<{ HostPort?: string }> | undefined>
    | undefined;
  const hostPort = bindings?.[`${internalPort}/udp`]?.[0]?.HostPort;
  const parsed = Number(hostPort);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : null;
}

// Reads the managed `voicechat-server.properties` from the same data dir the
// recreate writes it to. Plugins live under `plugins/`, mods under `config/`;
// vanilla has no surface. Returns null text when the file isn't there yet.
async function readVoiceConfigFile(
  liveEnv: Record<string, string>,
): Promise<{ path: string | null; text: string | null }> {
  const loader = resolveActiveLoader(liveEnv);
  if (loader.installDir === null) return { path: null, text: null };
  const baseDir = loader.installDir === "plugins" ? "plugins" : "config";
  const dataDir = process.env.DATA_DIR ?? "/mc-data";
  const path = join(
    dataDir,
    baseDir,
    "voicechat",
    "voicechat-server.properties",
  );
  const text = await readFile(path, "utf8").catch(() => null);
  return { path, text };
}

// Resolves a stable Simple Voice Chat build for the SERVER loader (the plugin
// on Paper, the mod on Fabric/etc.) and returns its version id to pin.
async function resolveServerVoiceVersionId(
  loader: ServerLoader,
  mcVersion: string,
): Promise<string> {
  const versions = await getModProvider().listVersions(
    SIMPLE_VOICE_CHAT_SLUG,
    { loaders: loader.facets, gameVersions: [mcVersion] },
  );
  const picked =
    versions.find((version) => version.versionType === "release") ??
    versions[0];
  if (!picked) {
    throw new Error(
      `No Simple Voice Chat build for ${loader.label} on Minecraft ${mcVersion}. ` +
        "Pin a Minecraft version Simple Voice Chat supports before enabling voice.",
    );
  }
  return picked.versionId;
}

function requireExplicitMcVersion(raw: string): string {
  const version = raw.trim();
  if (!version || parseMinecraftReleaseVersion(version) === null) {
    throw new Error(
      "Set an explicit Minecraft version before enabling voice chat.",
    );
  }
  return version;
}

function readPort(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : fallback;
}
