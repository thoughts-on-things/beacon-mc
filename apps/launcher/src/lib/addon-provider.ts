/**
 * The launcher's add-on source seam: one interface for "search a catalog,
 * resolve a pick into install-ready entries", with one implementation per
 * registered mod provider (Modrinth today; see `providers/`).
 *
 * Every provider resolves picks into full `ClientModEntry` snapshots — the
 * same trust-gated shape a loadout's pack mod carries — so the launch
 * engine installs and sha-verifies them identically no matter where they
 * came from. A provider's download hosts must be on the shared allowlist
 * (`MRPACK_ALLOWED_HOSTS`) and its API domain in the Tauri capability
 * scope (`src-tauri/capabilities/default.json`), or fetches will fail at
 * the trust gate / webview boundary.
 */
import type { ClientModEntry } from "@beacon/shared/client-pack";
import {
  DEFAULT_MOD_PROVIDER,
  modProviderLabel,
  type PlayerModProviderId,
  type ProviderProjectSummary,
  type ProviderVersion,
} from "@beacon/shared/mod-provider";

import {
  curseforgeAddonProvider,
  curseforgeConfigured,
} from "./providers/curseforge";
import { modrinthAddonProvider } from "./providers/modrinth";

export { AddonResolveError } from "./addon-provider-error";

/** A mod the player picked, plus every required dependency it pulls in that
 *  the loader would otherwise refuse to launch without. */
export type ResolvedAddon = {
  entry: ClientModEntry;
  /** Transitive required dependencies, each install-ready. The caller drops
   *  the ones the pack or the player's earlier add-ons already cover. */
  dependencies: ClientModEntry[];
};

/** One installable version already filtered to a server's loader + Minecraft
 * release. `entry` carries the exact trusted file snapshot the engine needs. */
export type CompatibleAddonVersion = {
  entry: ClientModEntry;
  versionType: ProviderVersion["versionType"];
  gameVersions: string[];
  publishedAt: string;
};

export interface AddonProvider {
  readonly id: PlayerModProviderId;
  /** Human-facing name for search copy and result attribution. */
  readonly label: string;

  /** Search the provider for client-installable mods matching a server's
   *  loadout (loader + Minecraft version). */
  search(input: {
    query: string;
    loader: string;
    mcVersion: string;
  }): Promise<ProviderProjectSummary[]>;

  /** All usable versions of an existing mod for an exact loader + Minecraft
   *  release, ordered newest stable first. */
  listCompatibleVersions(input: {
    mod: ClientModEntry;
    loader: string;
    mcVersion: string;
  }): Promise<CompatibleAddonVersion[]>;

  /** Resolve the transitive required dependencies of one exact compatible
   * version. Used when an automatic repair/pin changes the pack snapshot. */
  resolveVersionDependencies(input: {
    mod: ClientModEntry;
    versionId: string;
    loader: string;
    mcVersion: string;
    coveredProjectIds?: ReadonlySet<string>;
  }): Promise<ClientModEntry[]>;

  /** Resolve a search hit into everything a working install needs: the pick
   *  plus the transitive closure of its REQUIRED dependencies. Null when the
   *  pick has no compatible version; throws `AddonResolveError` when the pick
   *  is fine but a required dependency can't be satisfied. */
  resolveForInstall(input: {
    project: ProviderProjectSummary;
    loader: string;
    mcVersion: string;
    /** projectIds the pack / earlier add-ons already cover. */
    coveredProjectIds?: ReadonlySet<string>;
  }): Promise<ResolvedAddon | null>;
}

// Built lazily: the provider modules import this module back for the
// interface + error types, so touching their exports during OUR module
// init would hit the temporal dead zone if a provider module loads first.
let providers: Record<PlayerModProviderId, AddonProvider> | null = null;

function registry(): Record<PlayerModProviderId, AddonProvider> {
  providers ??= {
    modrinth: modrinthAddonProvider,
    curseforge: curseforgeAddonProvider,
  };
  return providers;
}

export function getAddonProvider(
  id: PlayerModProviderId = DEFAULT_MOD_PROVIDER,
): AddonProvider {
  return registry()[id];
}

// The sources this BUILD can actually search, in registry order. Modrinth
// needs nothing; CurseForge only appears when an API key was baked in at
// build time. Drives the search dialog's source pills — one entry means
// no pills at all.
export function availableAddonProviders(): readonly AddonProvider[] {
  const all = registry();
  return (Object.keys(all) as PlayerModProviderId[])
    .filter((id) => id !== "curseforge" || curseforgeConfigured())
    .map((id) => all[id]);
}

export function isAddonProviderAvailable(id: PlayerModProviderId): boolean {
  return id !== "curseforge" || curseforgeConfigured();
}

export { modProviderLabel };
// The launcher only ever deals in providers players can install from.
export type { PlayerModProviderId as ModProviderId, ProviderProjectSummary };
