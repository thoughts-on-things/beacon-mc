// Turns a stored loadout into the trimmed `ClientPack` the player install
// surfaces + the `.mrpack` builder consume. Pure read over the snapshot
// already on the loadout — no Modrinth call — so it runs anywhere in
// `web` (the install guide, the public link, the download route).

import {
  clientPackLoaderLabel,
  computeClientPackHash,
  isClientPackLoader,
  type ClientPack,
  type LaunchManifest,
} from "@beacon/shared/client-pack";
import {
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
  type Loadout,
  type LoadoutsDb,
} from "@beacon/shared/loadouts-service";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import { resolveEffectiveLoader } from "@beacon/shared/server-loader";

// The loadout players should be served. For the ACTIVE loadout, the
// applied snapshot (written by the recreate's post-boot commit) wins over
// the live row: a saved-but-unapplied edit must not hand a player a pack the
// running server can't match (wrong version → "outdated server" at join).
// Non-active loadouts serve as declared — their install links are previews
// of a state nobody claims is running. Falls back to the declared row for
// installs that predate the snapshot.
export function getServedLoadout(
  db: LoadoutsDb,
  id: string,
): Loadout | null {
  const declared = getLoadout(db, id);
  if (!declared) return null;
  if (getActiveLoadoutId(db) !== id) return declared;
  const applied = getAppliedLoadout(db);
  return applied && applied.id === id ? applied : declared;
}

// Returns the loadout's client pack, or null when the loadout has no
// client loader (Paper/Vanilla, with no explicit `clientLoader` override) or
// pins no explicit MC version — both mean "there's nothing to install,
// players just connect". The override lets a plugin server still ship a
// modded client pack: a Paper server running the Simple Voice Chat plugin
// carries `clientLoader: "fabric"` so players get the matching client mod.
export function loadoutToClientPack(loadout: Loadout): ClientPack | null {
  const serverLoaderId = resolveEffectiveLoader(loadout.env, {}).id;
  const loaderId = isClientPackLoader(loadout.clientLoader)
    ? loadout.clientLoader
    : isClientPackLoader(serverLoaderId)
      ? serverLoaderId
      : null;
  if (!loaderId) return null;

  const rawVersion = loadout.env.VERSION?.trim();
  const mcVersion =
    rawVersion && parseMinecraftReleaseVersion(rawVersion) !== null
      ? rawVersion
      : "";
  if (!mcVersion) return null;

  return {
    name: loadout.clientPackName?.trim() || `${loadout.name} client mods`,
    summary: loadout.clientPackSummary,
    mcVersion,
    loader: loaderId,
    loaderVersion: loadout.clientLoaderVersion,
    mods: loadout.clientMods,
    hash: loadout.clientPackHash,
  };
}

// Whether a pack is worth showing players: the operator has actually
// curated it (added mods) or at least pinned a loader build to install.
// An untouched client loadout (no mods, no loader version) reads as "not
// set up yet" rather than an empty install page.
export function isClientPackConfigured(pack: ClientPack | null): pack is ClientPack {
  return pack !== null && (pack.mods.length > 0 || pack.loaderVersion.trim() !== "");
}

// What the launcher installs for a loadout: the curated client pack when the
// operator has configured one, otherwise the stock vanilla client at the
// server's pinned version — a Paper/Vanilla server (or a modded one with no
// client pack) is still one click away, the player just connects. Null only
// when the loadout pins no explicit MC version (nothing concrete to resolve).
export function loadoutToLaunchManifest(
  loadout: Loadout,
): LaunchManifest | null {
  const pack = loadoutToClientPack(loadout);
  if (isClientPackConfigured(pack)) return pack;
  return vanillaLaunchManifest(loadout.name, loadout.env.VERSION ?? "");
}

// ---- The loadout-less vanilla play target ----
//
// A beacon only gets its first loadout backfilled on its first config write
// (`ensureActiveLoadout` runs inside `lifecycle.recreate`; see
// docs/LOADOUTS_SOURCE_OF_TRUTH.md), so a bare Paper/Vanilla server that has
// never been edited has no loadout for Play to key off. These helpers give
// every play surface a beacon-level fallback: a reserved id in the `vanilla`
// namespace plus a synthetic stock-client manifest at the beacon's own pinned
// `MC_VERSION`. The id embeds the beacon origin because the launcher keys its
// library entries and instance dirs by loadout id alone — two bare beacons
// must not share one.

const VANILLA_PLAY_ID = "vanilla";
const VANILLA_PLAY_ID_RE = /^vanilla(?:-[a-z0-9-]+)?$/;

export function vanillaPlayLoadoutId(beaconOrigin: string): string {
  const slug = beaconOrigin
    .toLowerCase()
    .replace(/^[a-z+.-]+:\/\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `${VANILLA_PLAY_ID}-${slug}` : VANILLA_PLAY_ID;
}

// Whether an `/i/<id>` path segment addresses the synthetic vanilla target
// rather than a stored loadout. The namespace can't collide with real ids
// (UUIDs or `loadout-<timestamp>-<random>`).
export function isVanillaPlayLoadoutId(loadoutId: string): boolean {
  return VANILLA_PLAY_ID_RE.test(loadoutId);
}

// The stock-client manifest at an explicit release version, or null when the
// version isn't one (empty/LATEST/snapshot — nothing concrete to install).
export function vanillaLaunchManifest(
  name: string,
  mcVersion: string,
): LaunchManifest | null {
  const version = mcVersion.trim();
  if (!version || parseMinecraftReleaseVersion(version) === null) return null;
  return {
    name,
    summary: null,
    mcVersion: version,
    loader: "vanilla",
    loaderVersion: "",
    mods: [],
    hash: computeClientPackHash({
      type: "vanilla",
      mcVersion: version,
      loaderVersion: "",
      mods: [],
    }),
  };
}

// The beacon's own pinned Minecraft version (`MC_VERSION` from the compose
// `.env` — the version a loadout-less server runs), or null when it isn't an
// explicit release.
export function beaconMcVersion(): string | null {
  const raw = process.env.MC_VERSION?.trim() ?? "";
  return raw && parseMinecraftReleaseVersion(raw) !== null ? raw : null;
}

// Loaders the Beacon Launcher can resolve + boot today. Fabric/Quilt resolve
// from metadata; Forge/NeoForge run their official installer inside the
// launcher's hermetic instance and then boot the generated profile.
const BEACON_LAUNCHER_LOADERS = new Set([
  "fabric",
  "quilt",
  "forge",
  "neoforge",
]);

// Whether one-click "Play in Beacon" applies: the stock vanilla client, or a
// pinned loader build the engine can resolve/install.
export function isBeaconLaunchable(manifest: LaunchManifest): boolean {
  return (
    manifest.loader === "vanilla" ||
    (manifest.loaderVersion.trim() !== "" &&
      BEACON_LAUNCHER_LOADERS.has(manifest.loader))
  );
}

// A lightweight, serializable digest of the active loadout's client pack
// for the journey surfaces (home card, Connect overlay, pending teaser) —
// just the headline numbers, never the heavy mod array.
export type ClientPackSummary = {
  name: string;
  modCount: number;
  requiredCount: number;
  loaderLabel: string;
  mcVersion: string;
  // Where an approved player goes to install it.
  installHref: string;
  // The active loadout id, used by the one-click `beacon://play` deep link only
  // when `launchable` is true.
  loadoutId: string;
  // Whether "Play in Beacon" applies: Fabric/Quilt + a pinned loader build.
  launchable: boolean;
  // True when the loadout is member-only (not `shared`): the web Play button
  // routes through the same-origin `/launcher/play` pre-check so a non-approved
  // visitor is sent to pending/join. Access itself is authorized by the
  // launcher's own Beacon session, not a credential the web mints.
  requiresLauncherHandoff: boolean;
  // Content hash, used to key per-pack dismissal so a changed pack
  // re-surfaces the prompts.
  hash: string;
};

// The active loadout's pack summary, or null when the live server build
// has no client pack to install. One place for the home/chrome/pending
// surfaces to read so they stay consistent.
// What the home page's Play button needs about the active loadout: whether
// one-click play applies and how to link it. Distinct from
// `activeClientPackSummary` (which only exists for a *configured* pack and
// drives the install/setup surfaces): every loadout with an explicit MC
// version has a launch summary — a bare server just launches vanilla, and a
// beacon with no loadout at all falls back to the synthetic vanilla target.
export type ActiveLaunchSummary = {
  loadoutId: string;
  launchable: boolean;
  // Whether the launcher will install mods (vs just opening the stock client).
  installsMods: boolean;
  requiresLauncherHandoff: boolean;
};

export function activeLaunchSummary(
  db: Parameters<typeof getActiveLoadoutId>[0],
  beaconOrigin: string,
): ActiveLaunchSummary | null {
  const id = getActiveLoadoutId(db);
  const loadout = id ? getServedLoadout(db, id) : null;
  const manifest = loadout ? loadoutToLaunchManifest(loadout) : null;
  if (id && loadout && manifest) {
    return {
      loadoutId: id,
      launchable: isBeaconLaunchable(manifest),
      installsMods: manifest.mods.length > 0,
      requiresLauncherHandoff: !loadout.shared,
    };
  }
  // No loadout yet (or none with a resolvable version): fall back to the
  // synthetic vanilla target so a bare server still gets one-click Play.
  if (beaconMcVersion() === null) return null;
  return {
    loadoutId: vanillaPlayLoadoutId(beaconOrigin),
    launchable: true,
    installsMods: false,
    requiresLauncherHandoff: false,
  };
}

export function activeClientPackSummary(
  db: Parameters<typeof getActiveLoadoutId>[0],
): ClientPackSummary | null {
  const id = getActiveLoadoutId(db);
  const loadout = id ? getServedLoadout(db, id) : null;
  const pack = loadout ? loadoutToClientPack(loadout) : null;
  if (!id || !loadout || !isClientPackConfigured(pack)) return null;
  return {
    name: pack.name,
    modCount: pack.mods.length,
    requiredCount: pack.mods.filter((m) => m.required).length,
    loaderLabel: clientPackLoaderLabel(pack.loader),
    mcVersion: pack.mcVersion,
    installHref: "/install-guide",
    loadoutId: id,
    launchable: isBeaconLaunchable(pack),
    requiresLauncherHandoff: !loadout.shared,
    hash: pack.hash,
  };
}
