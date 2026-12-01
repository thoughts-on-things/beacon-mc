/** Minecraft-aware client-mod reconciliation.
 *
 * Loadout manifests intentionally snapshot exact provider files, but a server
 * can move to a new Minecraft release before every snapshot is refreshed. This
 * layer asks each mod's provider for builds matching the manifest's exact
 * loader + game version, applies the player's update policy, and returns narrow
 * file replacements for the launch engine. It never changes pack membership or
 * trusts an arbitrary URL: provider adapters produce the same validated
 * `ClientModEntry` shape as the server.
 */
import { clientModKey, type ClientModEntry } from "@beacon/shared/client-pack";

import {
  AddonResolveError,
  getAddonProvider,
  isAddonProviderAvailable,
  type CompatibleAddonVersion,
} from "./addon-provider";
import type { ModUpdatePolicy } from "./settings";

export type ModCompatibilityStatus =
  | "current"
  | "updated"
  | "repaired"
  | "pinned"
  | "loadout"
  | "incompatible"
  | "unchecked";

export interface ModCompatibilityResult {
  original: ClientModEntry;
  selected: ClientModEntry | null;
  versions: CompatibleAddonVersion[];
  status: ModCompatibilityStatus;
  /** Human-readable detail for an incompatibility/provider failure. */
  detail: string | null;
}

export interface ModCompatibilityReport {
  results: ModCompatibilityResult[];
  /** Selected entries whose version differs from the input snapshot. */
  replacements: ClientModEntry[];
  /** Required libraries introduced by selected replacement versions. */
  dependencies: ClientModEntry[];
  blockers: ModCompatibilityResult[];
}

const RESOLVE_CONCURRENCY = 4;

export async function resolveModCompatibility(input: {
  mods: readonly ClientModEntry[];
  loader: string;
  mcVersion: string;
  policy: ModUpdatePolicy;
  /** Missing key inherits `policy`; `loadout` keeps the manifest snapshot;
   * every other value is an exact provider version id. */
  overrides?: Readonly<Record<string, string>>;
}): Promise<ModCompatibilityReport> {
  if (input.mods.length === 0 || input.loader === "vanilla") {
    return { results: [], replacements: [], dependencies: [], blockers: [] };
  }

  let results = await mapConcurrent(input.mods, RESOLVE_CONCURRENCY, async (mod) => {
    const key = clientModKey(mod);
    const override = input.overrides?.[key];
    if (!isAddonProviderAvailable(mod.provider)) {
      return result(mod, mod, [], "unchecked", `${mod.provider} version checks are unavailable in this launcher build.`);
    }

    let versions: CompatibleAddonVersion[];
    try {
      versions = await getAddonProvider(mod.provider).listCompatibleVersions({
        mod,
        loader: input.loader,
        mcVersion: input.mcVersion,
      });
    } catch {
      // Offline play remains possible with an already-installed/snapshotted
      // file. A transport outage must not turn into a false incompatibility.
      return result(mod, mod, [], "unchecked", "Could not check this mod's catalog.");
    }

    return selectCompatibleVersion({
      mod,
      versions,
      loader: input.loader,
      mcVersion: input.mcVersion,
      policy: input.policy,
      override,
    });
  });

  // Only changed versions need a dependency audit: unchanged loadout snapshots
  // were curated with their dependencies already present. Exact replacement
  // versions may introduce new libraries, which must ride with the launch.
  const coveredKeys = new Set(input.mods.map(clientModKey));
  const dependencies: ClientModEntry[] = [];
  for (let index = 0; index < results.length; index++) {
    const item = results[index]!;
    if (!item.selected || sameVersion(item.original, item.selected)) continue;
    try {
      const resolved = await getAddonProvider(item.original.provider).resolveVersionDependencies({
        mod: item.original,
        versionId: item.selected.versionId,
        loader: input.loader,
        mcVersion: input.mcVersion,
        coveredProjectIds: new Set(
          [...input.mods, ...dependencies]
            .filter((mod) => mod.provider === item.original.provider && mod.projectId)
            .map((mod) => mod.projectId),
        ),
      });
      for (const dependency of resolved) {
        const key = clientModKey(dependency);
        if (coveredKeys.has(key)) continue;
        coveredKeys.add(key);
        dependencies.push(dependency);
      }
    } catch (error) {
      const detail =
        error instanceof AddonResolveError
          ? error.message
          : `Could not resolve required libraries for ${item.original.title}.`;
      results = results.with(index, {
        ...item,
        selected: null,
        status: "incompatible",
        detail,
      });
    }
  }

  return {
    results,
    replacements: results.flatMap((item) =>
      item.selected && !sameVersion(item.original, item.selected) ? [item.selected] : [],
    ),
    dependencies,
    blockers: results.filter((item) => item.status === "incompatible"),
  };
}

/** Pure selection policy, exported so compatibility behavior is locked down
 * without network/provider fixtures. */
export function selectCompatibleVersion(input: {
  mod: ClientModEntry;
  versions: CompatibleAddonVersion[];
  loader: string;
  mcVersion: string;
  policy: ModUpdatePolicy;
  override?: string;
}): ModCompatibilityResult {
  const { mod, versions } = input;
  if (versions.length === 0) {
    return result(
      mod,
      null,
      versions,
      "incompatible",
      `No ${input.loader} build supports Minecraft ${input.mcVersion}.`,
    );
  }

  const current = versions.find((candidate) => candidate.entry.versionId === mod.versionId);
  if (input.override === "loadout" || (!input.override && input.policy === "loadout")) {
    return current
      ? result(mod, mod, versions, "loadout", null)
      : result(
          mod,
          null,
          versions,
          "incompatible",
          `The loadout version ${mod.versionNumber || mod.versionId} does not support Minecraft ${input.mcVersion}.`,
        );
  }

  if (input.override) {
    const pinned = versions.find((candidate) => candidate.entry.versionId === input.override);
    return pinned
      ? result(mod, sameVersion(mod, pinned.entry) ? mod : pinned.entry, versions, "pinned", null)
      : result(
          mod,
          null,
          versions,
          "incompatible",
          "Your selected version is not available for this Minecraft release.",
        );
  }

  if (input.policy === "compatible" && current) {
    return result(mod, mod, versions, "current", null);
  }

  const best = versions[0]!.entry;
  if (sameVersion(mod, best)) return result(mod, mod, versions, "current", null);
  return result(
    mod,
    best,
    versions,
    current ? "updated" : "repaired",
    current
      ? null
      : `Replaced ${mod.versionNumber || mod.versionId} with a Minecraft ${input.mcVersion} build.`,
  );
}

export function compatibilityError(report: ModCompatibilityReport, mcVersion: string): Error | null {
  if (report.blockers.length === 0) return null;
  const names = report.blockers.slice(0, 3).map((item) => item.original.title).join(", ");
  const more = report.blockers.length > 3 ? ` and ${report.blockers.length - 3} more` : "";
  return new Error(
    `${names}${more} ${report.blockers.length === 1 ? "has" : "have"} no selected build for Minecraft ${mcVersion}. Open the server's Loadout to choose another version, or ask the host to update the pack if none is available.`,
  );
}

function result(
  original: ClientModEntry,
  selected: ClientModEntry | null,
  versions: CompatibleAddonVersion[],
  status: ModCompatibilityStatus,
  detail: string | null,
): ModCompatibilityResult {
  return { original, selected, versions, status, detail };
}

function sameVersion(a: ClientModEntry, b: ClientModEntry): boolean {
  return a.provider === b.provider && a.versionId === b.versionId;
}

async function mapConcurrent<T, R>(
  values: readonly T[],
  concurrency: number,
  map: (value: T) => Promise<R>,
): Promise<R[]> {
  const output = new Array<R>(values.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < values.length) {
      const index = cursor++;
      output[index] = await map(values[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker));
  return output;
}
