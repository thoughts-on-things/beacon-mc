// Update detection for the installed server-mod set. For every pinned entry it
// asks the provider for the builds compatible with the target loader/MC, then
// picks the newest one that supersedes the current pin (`selectUpgradeVersion`).
// The web layer renders the result as the "Updates available" panel; a
// one-click update just re-stages the entry at the newer version.
//
// Kept separate from the dependency resolver: updates are a read over the
// *running* set (one `listVersions` per project, fanned out in parallel and
// served from the client's TTL cache on repeat loads), while the resolver
// runs live on every keystroke. Both share the provider client.

import type { ModProvider } from "@beacon/shared/mod-provider";
import {
  selectUpgradeVersion,
  type ModProviderLookup,
  type ServerModCatalogEntry,
  type ServerModTarget,
  type ServerModUpdate,
} from "@beacon/shared/server-mods-service";

export async function computeServerModUpdates(
  getClient: ModProviderLookup,
  entries: readonly ServerModCatalogEntry[],
  target: ServerModTarget,
): Promise<ServerModUpdate[]> {
  const updates = await Promise.all(
    entries.map((entry) => computeOne(getClient, entry, target)),
  );
  return updates.filter((u): u is ServerModUpdate => u !== null);
}

async function computeOne(
  getClient: ModProviderLookup,
  entry: ServerModCatalogEntry,
  target: ServerModTarget,
): Promise<ServerModUpdate | null> {
  const { project, version } = entry;
  // Only pinned, resolved entries can be compared. An unpinned entry already
  // carries its own warning; an unresolved one has nothing to compare against.
  if (!project || !version || !entry.entry.versionId) return null;

  // Each entry checks against its own provider; an unconfigured provider
  // just reports no update (its entries are already flagged unresolved).
  let client: ModProvider;
  try {
    client = getClient(entry.entry.provider);
  } catch {
    return null;
  }

  let candidates;
  try {
    candidates = await client.listVersions(project.slug, {
      loaders: target.loaders,
      gameVersions: [target.mcVersion],
    });
  } catch {
    return null;
  }

  const next = selectUpgradeVersion(version, candidates);
  if (!next) return null;

  return {
    provider: entry.entry.provider,
    slug: entry.entry.slug,
    projectId: project.projectId,
    title: project.title,
    iconUrl: project.iconUrl,
    fromVersionId: version.versionId,
    fromVersionNumber: version.versionNumber,
    fromPublishedAt: version.publishedAt || null,
    toVersionId: next.versionId,
    toVersionNumber: next.versionNumber,
    toVersionType: next.versionType,
    toPublishedAt: next.publishedAt,
    changelog: next.changelog,
  };
}
