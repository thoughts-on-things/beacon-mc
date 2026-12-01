// Loadouts verbs. Each loadout is a named bundle of (managed env +
// mod set + world); activation backs up + recreates with the merged
// env in a single operation row. Validation mirrors what the settings
// form, mods page, and worlds page already do — same building blocks,
// composed.

import {
  captureCurrentAsLoadoutInput,
  copyLoadout,
  deleteLoadout,
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
  getLoadouts,
  missingLoadoutPins,
  resolveRecreateEnv,
  saveLoadout,
  type Loadout,
} from "@beacon/shared/loadouts-service";
import {
  clientModEntryFromProvider,
  playerInstallableProject,
  isAllowedDownloadHost,
  isClientPackLoader,
  type ClientModEntry,
  type ClientPackLoader,
} from "@beacon/shared/client-pack";
import { type ProposedClientMod } from "../lib/client-pack-deps.js";
import type { LoadoutModConfig } from "@beacon/shared/mod-config";
import {
  getManagedEnv,
  resolveEffectiveType,
  resolveEffectiveVersion,
  validateEnvOverrides,
} from "@beacon/shared/managed-env-service";
import {
  CUSTOM_MODS_ENV_KEY,
  loadServerModCatalog,
  parseServerModsSelection,
  selectionFromEnv,
  serializeServerModsSelection,
} from "@beacon/shared/server-mods-service";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import { resolveEffectiveLoader } from "@beacon/shared/server-loader";
import {
  computePropertiesDrift,
  type PropertyDrift,
} from "@beacon/shared/server-properties";
import {
  getStagedWorld,
  resolveActiveWorldName,
} from "@beacon/shared/worlds-service";
import { existsSync, promises as fsp } from "node:fs";
import path from "node:path";

import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import { assessVersionDowngrade } from "../lib/operations-executor.js";
import { getLiveContainerEnv } from "../lib/live-container-env.js";
import {
  getModProvider,
  getModProviderLookup,
} from "../lib/mod-providers.js";
import { describeLoadoutModWarnings } from "../lib/loadout-mod-validation.js";
import { resolveVoiceClientMod } from "../lib/voice-client-mod.js";
import { SIMPLE_VOICE_CHAT_SLUG } from "@beacon/shared/voice-chat";

function toWireLoadout(loadout: Loadout) {
  return {
    id: loadout.id,
    name: loadout.name,
    description: loadout.description,
    worldName: loadout.worldName,
    env: { ...loadout.env },
    modsEnv: loadout.modsEnv,
    modConfig: loadout.modConfig,
    clientMods: loadout.clientMods,
    clientLoader: loadout.clientLoader,
    clientLoaderVersion: loadout.clientLoaderVersion,
    shared: loadout.shared,
    clientPackName: loadout.clientPackName,
    clientPackSummary: loadout.clientPackSummary,
    clientPackHash: loadout.clientPackHash,
    createdAt: loadout.createdAt,
    updatedAt: loadout.updatedAt,
    createdByUserId: loadout.createdByUserId,
  };
}

// A loadout reduced to the (MC version, client loader) a client pack
// targets. `mcVersion` is null when the loadout pins no explicit release;
// `loader` is null when the loadout's TYPE has no client equivalent
// (Paper/Vanilla) AND no explicit `clientLoader` override — in which case
// there is no client pack to build. An override wins: a Paper server with
// proximity voice carries `clientLoader: "fabric"` so the pack (and the
// derive) target the client mod players actually install.
function toLoadoutRef(loadout: Loadout): {
  loader: ClientPackLoader | null;
  mcVersion: string | null;
} {
  const rawVersion = loadout.env.VERSION?.trim();
  const mcVersion =
    rawVersion && parseMinecraftReleaseVersion(rawVersion) !== null
      ? rawVersion
      : null;
  const override = isClientPackLoader(loadout.clientLoader)
    ? loadout.clientLoader
    : null;
  const serverLoader = resolveEffectiveLoader(loadout.env, {});
  const loader =
    override ??
    (isClientPackLoader(serverLoader.id) ? serverLoader.id : null);
  return { loader, mcVersion };
}

// Where data/server.properties disagrees with the declared env. Best-effort:
// an unreadable file (fresh server, no DATA_DIR) reads as "no drift" — the
// env-level detectors still stand on their own.
async function readPropertiesDrift(
  declaredEnv: Record<string, string>,
): Promise<PropertyDrift[]> {
  const dataDir = process.env.DATA_DIR ?? "/mc-data";
  const file = path.join(dataDir, "server.properties");
  if (!existsSync(file)) return [];
  try {
    const text = await fsp.readFile(file, "utf8");
    return computePropertiesDrift(text, declaredEnv);
  } catch {
    return [];
  }
}

// Build the "live current state" picture every list view + drift badge
// reads. Live container env is the source for fields not under managed
// override (so a non-Beacon edit to a key still surfaces here); managed
// env wins where it sets a value.
async function getCurrentState(ctx: { db: import("../db/client.js").DB }) {
  const managed = getManagedEnv(ctx.db);
  const live = await getLiveContainerEnv();
  const merged: Record<string, string> = { ...live, ...managed };
  // Combine every provider's env bucket into the current selection string.
  const modsEnv = serializeServerModsSelection(
    selectionFromEnv({
      MODRINTH_PROJECTS:
        managed.MODRINTH_PROJECTS ??
        live.MODRINTH_PROJECTS ??
        process.env.MC_MODRINTH_PROJECTS ??
        "",
      CURSEFORGE_FILES:
        managed.CURSEFORGE_FILES ?? live.CURSEFORGE_FILES ?? "",
      // BEACON_-prefixed, so it only ever lives in managed env.
      [CUSTOM_MODS_ENV_KEY]: managed[CUSTOM_MODS_ENV_KEY] ?? "",
    }),
  );
  const worldName = resolveActiveWorldName(merged);
  return {
    managedEnv: managed,
    // The live container's resolved env (empty when the inspect failed) so
    // list consumers can detect out-of-band container changes against the
    // last-applied cache. A real itzg container always has env (PATH, …),
    // so an empty map doubles as "container unavailable".
    liveEnv: live,
    modsEnv,
    worldName,
    // The last-applied per-mod config, so drift badges can compare the
    // declared loadout's modConfig against what the last recreate wrote.
    appliedModConfig: getAppliedLoadout(ctx.db)?.modConfig ?? [],
    mcVersion: requireExplicitMcVersion(
      managed.VERSION ?? live.VERSION ?? process.env.MC_VERSION,
    ),
  };
}

function requireExplicitMcVersion(raw: string | undefined): string {
  const version = raw?.trim();
  if (!version || parseMinecraftReleaseVersion(version) === null) {
    throw new Error("MC_VERSION must be set to an explicit Minecraft release.");
  }
  return version;
}

// Shared validate-then-build helper for save + saveCurrent. Throws on
// any rejected key so the verb returns 400; otherwise yields the
// persistable Loadout.
function validateAndPersist(
  ctx: { db: import("../db/client.js").DB; caller: { userId: string } },
  input: {
    id?: string;
    name: string;
    description: string | null;
    worldName: string;
    env: Record<string, string>;
    modsEnv: string;
    // Per-mod config + client-pack fields. Optional: omitted means "leave
    // unchanged" on update (the service carries them forward) / default on
    // create.
    modConfig?: LoadoutModConfig;
    clientMods?: ClientModEntry[];
    clientLoader?: string;
    clientLoaderVersion?: string;
    shared?: boolean;
    clientPackName?: string | null;
    clientPackSummary?: string | null;
  },
): Loadout {
  // Run the same env validator the settings form uses. The loadout's
  // env never carries LEVEL/MODRINTH_PROJECTS (those live in their
  // dedicated fields) so validateEnvOverrides only sees the curated
  // subset.
  const currentManaged = getManagedEnv(ctx.db);
  const effectiveType = resolveEffectiveType(input.env, currentManaged, {});
  const effectiveVersion = resolveEffectiveVersion(
    input.env,
    currentManaged,
    {},
  );
  const validation = validateEnvOverrides(input.env, {
    effectiveType,
    effectiveVersion,
  });
  if (!validation.ok) {
    throw new Error(
      `loadout env rejected (${validation.rejected.join(", ")}): ${validation.reason}`,
    );
  }
  return saveLoadout(ctx.db, {
    id: input.id,
    name: input.name,
    description: input.description,
    worldName: input.worldName,
    env: input.env,
    modsEnv: input.modsEnv,
    modConfig: input.modConfig,
    createdByUserId: ctx.caller.userId,
    clientMods: input.clientMods,
    clientLoader: input.clientLoader,
    clientLoaderVersion: input.clientLoaderVersion,
    shared: input.shared,
    clientPackName: input.clientPackName,
    clientPackSummary: input.clientPackSummary,
  });
}

export const list = defineVerb("loadouts.list", async (_args, ctx) => {
  const current = await getCurrentState(ctx);
  return {
    activeLoadoutId: getActiveLoadoutId(ctx.db),
    current: {
      managedEnv: current.managedEnv,
      liveEnv: current.liveEnv,
      containerAvailable: Object.keys(current.liveEnv).length > 0,
      modsEnv: current.modsEnv,
      worldName: current.worldName,
      appliedModConfig: current.appliedModConfig,
      propertiesDrift: await readPropertiesDrift(current.managedEnv),
    },
    loadouts: getLoadouts(ctx.db).map(toWireLoadout),
  };
});

export const save = defineVerb("loadouts.save", async (args, ctx) => {
  // Defense in depth: every client-mod download URL must be a host launchers
  // accept (Modrinth CDN + a few mirrors). The editor only ever stages
  // Modrinth files, but this verb is the trust boundary, so reject anything
  // else here rather than bake a bad URL into a player-facing `.mrpack`.
  for (const mod of args.clientMods ?? []) {
    if (mod.downloadUrl && !isAllowedDownloadHost(mod.downloadUrl)) {
      throw new Error(
        `client mod "${mod.slug}" has a download host launchers won't accept`,
      );
    }
  }
  // Round-trip the mods string through the parser so the persisted row
  // is canonical. buildLoadout (inside saveLoadout) also does this, but
  // we want to fail fast on truly garbled input.
  const modsEnv = serializeServerModsSelection(
    parseServerModsSelection(args.modsEnv),
  );
  const loadout = validateAndPersist(ctx, {
    id: args.id,
    name: args.name,
    description: args.description,
    worldName: args.worldName,
    env: args.env,
    modsEnv,
    modConfig: args.modConfig,
    clientMods: args.clientMods,
    clientLoader: args.clientLoader,
    clientLoaderVersion: args.clientLoaderVersion,
    shared: args.shared,
    clientPackName: args.clientPackName,
    clientPackSummary: args.clientPackSummary,
  });

  // Verify at SAVE time, not apply time. Mod-compatibility problems (a
  // missing required dependency, a loader/MC mismatch, an unresolved slug)
  // are surfaced here as plain-language warnings — with the mod's NAME, never
  // a raw Modrinth project id — so the operator fixes them in the editor
  // instead of hitting a cryptic error minutes into an apply. The save itself
  // always succeeds; these are heads-ups, and the editor's live resolver
  // already auto-selects the dependencies it can confidently pin.
  const currentManaged = getManagedEnv(ctx.db);
  const liveEnv = await getLiveContainerEnv();
  // Bound the Modrinth round-trip so a save never blocks on an outage: the
  // describe already swallows errors to [], and the editor's live resolver
  // surfaces reachability problems independently.
  const warnings: string[] = await Promise.race([
    describeLoadoutModWarnings(getModProviderLookup(), loadout, {
      currentManaged,
      liveEnv,
      fallbackMcVersion: process.env.MC_VERSION,
    }),
    new Promise<string[]>((resolve) => setTimeout(() => resolve([]), 6000)),
  ]);

  // Saving the ACTIVE loadout into a state its own Apply would refuse (a
  // blocked version downgrade) should say so NOW, not minutes later when the
  // apply fails. Still a warning, not an error — the world may legitimately
  // change underneath before the operator applies.
  if (loadout.id === getActiveLoadoutId(ctx.db)) {
    const resolved = resolveRecreateEnv(loadout, {}, currentManaged);
    const downgrade = await assessVersionDowngrade({
      db: ctx.db,
      effectivePatch: resolved.effectivePatch,
      liveEnv,
      currentManaged,
    });
    if (downgrade.kind === "blocked") {
      warnings.push(downgrade.warning);
    }
  }
  return { loadout: toWireLoadout(loadout), warnings };
});

export const deriveClientPack = defineVerb(
  "loadout.deriveClientPack",
  async (args, ctx) => {
    const loadout = getLoadout(ctx.db, args.loadoutId);
    if (!loadout) {
      throw new Error(`loadout not found: ${args.loadoutId}`);
    }
    const ref = toLoadoutRef(loadout);
    // No client loader (Paper/Vanilla) or no pinned MC version: there's no
    // client pack to build — players just connect.
    if (!ref.loader || !ref.mcVersion) {
      return { supported: false as const };
    }

    // Resolve the loadout's server mods against their providers. The result
    // is snapshotted into the loadout on save so `web` never touches a
    // provider API. (Voice below still resolves through the Modrinth client
    // directly — Simple Voice Chat is a Modrinth-managed feature.)
    const catalog = await loadServerModCatalog(
      getModProviderLookup(),
      loadout.modsEnv,
    );
    const client = getModProvider();

    const proposed: ProposedClientMod[] = [];
    for (const { entry, project, version } of catalog.entries) {
      // Simple Voice Chat ships one project as both a server plugin and a
      // client mod, so the pinned server version (a Paper PLUGIN jar) is the
      // wrong file for the client. Re-resolve it for the pack's client loader
      // — the same Fabric build voice.apply stages — so the editor's "sync"
      // proposes a jar that actually loads on the player's client.
      if (entry.slug.toLowerCase() === SIMPLE_VOICE_CHAT_SLUG) {
        const voiceClient = await resolveVoiceClientMod({
          client,
          mcVersion: ref.mcVersion,
          loader: ref.loader,
        });
        proposed.push({
          ...voiceClient.mod,
          source: "server",
          clientSide: "required",
          unpinned: false,
          unresolved: false,
        });
        continue;
      }
      // Can't classify an unresolved project; skip it rather than propose a
      // mod we can't tell is client-side.
      if (!project) continue;
      // Custom jars are server-only: players' launchers can't fetch them.
      const packProject = playerInstallableProject(project);
      if (!packProject) continue;
      // Server-only mods (no client component) are never in a client pack.
      if (project.clientSide === "unsupported") continue;

      const file =
        version?.files.find((f) => f.primary) ?? version?.files[0] ?? null;
      proposed.push({
        ...clientModEntryFromProvider({
          project: packProject,
          version: version ?? null,
          file,
          required: project.clientSide === "required",
        }),
        source: "server",
        clientSide: project.clientSide,
        // The modsEnv entry had no pinned version, so there's no file yet.
        unpinned: entry.versionId == null,
        // Pinned but Modrinth couldn't resolve a downloadable file.
        unresolved: !file,
      });
    }

    // We deliberately DON'T pull each mod's required-dependency closure into
    // the pack here. Modrinth's dependency edges are side-agnostic and our
    // side determination is imperfect, so auto-adding a dependency the client
    // may not want (or auto-skipping one it needs) both go wrong. The client
    // editor's live dependency check (`clientMods.resolveDependencies`) instead
    // OFFERS the required deps and warns about server-side mods, leaving the
    // operator in control.
    return {
      supported: true as const,
      loader: ref.loader,
      mcVersion: ref.mcVersion,
      proposed,
    };
  },
);

export const saveCurrent = defineVerb(
  "loadouts.saveCurrent",
  async (args, ctx) => {
    const current = await getCurrentState(ctx);
    const input = captureCurrentAsLoadoutInput(
      {
        name: args.name,
        description: args.description,
        managedEnv: current.managedEnv,
        modsEnv: current.modsEnv,
        worldName: current.worldName,
      },
      ctx.caller.userId,
    );
    const loadout = validateAndPersist(ctx, input);
    return { loadout: toWireLoadout(loadout) };
  },
);

export const copy = defineVerb("loadouts.copy", async (args, ctx) => {
  const loadout = copyLoadout(
    ctx.db,
    args.id,
    args.newName,
    ctx.caller.userId,
  );
  return { loadout: toWireLoadout(loadout) };
});

export const remove = defineVerb("loadouts.delete", async (args, ctx) => {
  return { deleted: deleteLoadout(ctx.db, args.id) };
});

export const activate = defineVerb("loadouts.activate", async (args, ctx) => {
  const loadout = getLoadout(ctx.db, args.id);
  if (!loadout) {
    throw new Error(`loadout not found: ${args.id}`);
  }

  // A loadout must fully describe the server it boots. Switching to one
  // without the loader/version pins would inherit whatever happens to be
  // live — the opposite of declared state — so fail fast with a fix-it
  // pointer instead of guessing. (Legacy rows: the editor materialises both
  // pins on its next save.)
  const missingPins = missingLoadoutPins(loadout);
  if (missingPins.length > 0) {
    throw new Error(
      `loadout '${loadout.name}' doesn't pin ${missingPins.join(" and ")}; open it in the editor and save the loader + Minecraft version before switching to it`,
    );
  }

  // Re-validate the loadout's env before enqueueing. If the saved
  // bundle has a loader-version key whose owning TYPE no longer
  // matches, lifecycleRecreateHandler would reject the patch mid-flight
  // *after* a backup has been taken. Failing here keeps that a clean
  // 400 instead of a half-completed operation. Same validator the
  // settings form uses.
  const currentManaged = getManagedEnv(ctx.db);
  const effectiveType = resolveEffectiveType(
    loadout.env,
    currentManaged,
    {},
  );
  const effectiveVersion = resolveEffectiveVersion(
    loadout.env,
    currentManaged,
    {},
  );
  const validation = validateEnvOverrides(loadout.env, {
    effectiveType,
    effectiveVersion,
  });
  if (!validation.ok) {
    throw new Error(
      `loadout env rejected at activate (${validation.rejected.join(", ")}): ${validation.reason}`,
    );
  }

  // Mod compatibility is verified at SAVE time (and live in the editor, which
  // auto-selects the dependencies it can confidently pin), not here: a switch
  // must never dead-end on a cryptic mod error after the dialog closed. itzg
  // still reconciles the declared set on boot; a genuinely broken pick shows
  // up as a save-time warning the operator already saw.
  const liveEnv = await getLiveContainerEnv();

  // Fail fast on a blocked version downgrade. The recreate handler re-checks
  // this authoritatively mid-flight, but failing only there means the error
  // lands minutes later, AFTER the safety backup — long after the activate
  // dialog closed. A staged target world skips the check (fresh generation;
  // the handler passes allowUnsafeVersionDowngrade for it, matching below).
  if (!getStagedWorld(ctx.db, loadout.worldName)) {
    const resolved = resolveRecreateEnv(loadout, {}, currentManaged);
    const downgrade = await assessVersionDowngrade({
      db: ctx.db,
      effectivePatch: resolved.effectivePatch,
      liveEnv,
      currentManaged,
    });
    if (downgrade.kind === "blocked") {
      throw new Error(downgrade.warning);
    }
  }

  const executor = getExecutor();
  // The handler re-reads the loadout by id and derives the desired env from it
  // (the loadout is the source of truth), so only the id + display name + the
  // warning/reason ride the operation row.
  const result = executor.enqueue(
    "loadout.activate",
    {
      loadoutId: loadout.id,
      loadoutName: loadout.name,
      reason: args.reason ?? `activate loadout ${loadout.name}`,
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
