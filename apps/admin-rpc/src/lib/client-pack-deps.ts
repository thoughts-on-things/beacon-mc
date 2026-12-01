// Client-pack dependency resolution. A modpack must be a *launchable* set: the
// mod loader (NeoForge/Forge FML, Fabric Loader) refuses to start when a mod's
// declared required dependency isn't present on disk — and it enforces that
// from the jar's own metadata, NOT from Modrinth's project-level
// `client_side`/`server_side` hints. Those hints describe *functional* support
// (used for search/discovery); they do NOT say which side the loader requires
// the jar on. Tectonic is the canonical trap: its NeoForge build hard-requires
// Lithostitched (`client_side: unsupported`), so the client crashes with
// "missing lithostitched" unless the jar ships in the pack — even though
// Lithostitched does nothing on the client.
//
// So this module takes the shared required-dependency closure
// (`resolveServerModSelection`, run against the CLIENT loader) and proposes
// EVERY resolvable required dependency for the pack, regardless of the
// dependency's own `client_side`. Both the loadout deriver ("Sync from server
// mods") and the live add-an-extra flow consume it, so the rule lives once.

import {
  clientModEntryFromProvider,
  type ClientModEntry,
  type ClientPackLoader,
} from "@beacon/shared/client-pack";
import { isPlayerModProviderId } from "@beacon/shared/mod-provider";
import { getLoaderById } from "@beacon/shared/server-loader";
import type { ServerModTarget } from "@beacon/shared/server-mods-service";

import type {
  ServerModDependencySuggestion,
  ServerModResolution,
} from "./server-mod-resolver.js";

// One proposed client mod: a resolved `ClientModEntry` plus the metadata the
// editor needs to present it. Shared with the loadout deriver so the wire shape
// stays in one place (mirrors `proposedClientModSchema`).
export type ProposedClientMod = ClientModEntry & {
  source: "server" | "dependency" | "extra";
  clientSide: ServerModDependencySuggestion["clientSide"];
  unpinned: boolean;
  unresolved: boolean;
};

// Build the client-loader target a client pack resolves its mods/deps against.
// Every `ClientPackLoader` is also a `ServerLoader` id (fabric/quilt/forge/
// neoforge), so the registry resolves it directly.
export function targetForClientLoader(
  loader: ClientPackLoader,
  mcVersion: string,
): ServerModTarget {
  const l = getLoaderById(loader)!;
  return {
    mcVersion,
    loaderId: l.id,
    loaderLabel: l.label,
    loaderKind: l.kind,
    installDir: l.installDir,
    loaders: l.facets,
  };
}

// Every resolvable required dependency in the closure, as a stageable client
// mod. `skipSlugs` are slugs already present (the staged client mods, plus
// anything the caller already proposed), so a dependency two mods share is
// added once. Includes `client_side: unsupported` libraries: the loader still
// needs the jar present, so leaving it out is what makes a pack fail to launch.
export function resolveClientDependencies(
  resolution: ServerModResolution,
  opts: { skipSlugs: ReadonlySet<string> },
): ProposedClientMod[] {
  const dependencies: ProposedClientMod[] = [];
  const seen = new Set<string>();
  for (const slug of opts.skipSlugs) seen.add(slug.toLowerCase());

  for (const dep of resolution.dependencies) {
    const key = dep.slug.toLowerCase();
    // Already staged client-side, already proposed, or not confidently
    // pinnable for the client loader — nothing to auto-add.
    if (dep.inSelection || seen.has(key)) continue;
    if (dep.resolution !== "resolved" || !dep.suggestedVersion) continue;
    const file =
      dep.suggestedVersion.files.find((f) => f.primary) ??
      dep.suggestedVersion.files[0] ??
      null;
    if (!file) continue;
    // A dependency on a server-only source can't be shipped to players.
    const provider = dep.provider;
    if (!isPlayerModProviderId(provider)) continue;
    seen.add(key);
    dependencies.push({
      ...clientModEntryFromProvider({
        project: {
          provider,
          projectId: dep.projectId,
          slug: dep.slug,
          title: dep.title,
          iconUrl: dep.iconUrl,
        },
        version: dep.suggestedVersion,
        file,
        // It's pulled in because a staged mod requires it, so the pack won't
        // launch without it — install it for everyone, not opt-in.
        required: true,
      }),
      source: "dependency",
      clientSide: dep.clientSide,
      unpinned: false,
      unresolved: false,
    });
  }
  return dependencies;
}
