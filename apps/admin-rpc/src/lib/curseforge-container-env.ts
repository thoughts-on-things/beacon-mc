// CurseForge server mods without a container-side key.
//
// itzg's native CURSEFORGE_FILES downloader calls the CurseForge API at
// boot and therefore demands CF_API_KEY inside the Minecraft container.
// But the API is only needed to RESOLVE a file id to its download URL —
// the files themselves live on forgecdn.net, a plain unauthenticated
// CDN. So at the recreate boundary Beacon resolves each pinned file
// itself (through whatever transport `getModProvider("curseforge")`
// has: the Atlas relay or a local key) and hands itzg direct URLs via
// its MODS (mod loaders) / PLUGINS (Bukkit family) env instead. itzg
// still does the downloading, so REMOVE_OLD_MODS reconciliation keeps
// working exactly as before.
//
// Beacon OWNS the three env keys involved: CURSEFORGE_FILES never
// reaches the container (itzg would refuse to boot without a key), and
// MODS/PLUGINS are rewritten from the selection on every recreate —
// including to nothing, so removing the last CurseForge mod actually
// removes its jar. The custom-mods pass (custom-mods-container-env.ts) and
// then the Bedrock crossplay step (bedrock-container-env.ts) run after this
// and append to MODS/PLUGINS.

import {
  envArrayToMap,
  envEntryKey,
} from "@beacon/shared/managed-env-service";
import type { ModProvider, ProviderVersion } from "@beacon/shared/mod-provider";
import { resolveActiveLoader } from "@beacon/shared/server-loader";
import {
  SERVER_MODS_ENV_KEYS,
  selectionFromEnv,
  type ServerModEntry,
} from "@beacon/shared/server-mods-service";

import { getModProvider } from "./mod-providers.js";

const OWNED_KEYS = new Set([
  SERVER_MODS_ENV_KEYS.curseforge, // CURSEFORGE_FILES
  "MODS",
  "PLUGINS",
]);

type Logger = (level: "info" | "warn", message: string) => void;

export async function resolveCurseforgeContainerEnv(
  env: readonly string[],
  log: Logger,
  // Test seam; production resolves through the transport-switching
  // provider (Atlas relay or local key).
  client: () => ModProvider = () => getModProvider("curseforge"),
): Promise<string[]> {
  const map = envArrayToMap(env);

  const selection = selectionFromEnv({
    [SERVER_MODS_ENV_KEYS.curseforge]: map[SERVER_MODS_ENV_KEYS.curseforge] ?? "",
  });
  const entries = selection.entries.filter((e) => e.provider === "curseforge");

  const kept = env.filter(
    (entry) => !OWNED_KEYS.has(envEntryKey(entry).toUpperCase()),
  );
  if (entries.length === 0) return kept;

  const loader = resolveActiveLoader(map);
  if (loader.installDir === null) {
    // Vanilla has no mod surface; validation upstream should have caught
    // this, so just refuse loudly rather than boot a broken container.
    throw new Error(
      "CurseForge mods are staged but the loader is Vanilla; remove them or switch loaders.",
    );
  }

  const urls = await Promise.all(
    entries.map((entry) =>
      resolveDownloadUrl(client(), entry, {
        loaders: loader.facets,
        mcVersion: map.VERSION,
      }),
    ),
  );

  const key = loader.installDir === "plugins" ? "PLUGINS" : "MODS";
  log(
    "info",
    `  ${key}: ${urls.length} CurseForge file${urls.length === 1 ? "" : "s"} resolved to direct download URLs`,
  );
  return [...kept, `${key}=${urls.join(",")}`];
}

async function resolveDownloadUrl(
  client: ModProvider,
  entry: ServerModEntry,
  target: { loaders: readonly string[]; mcVersion: string | undefined },
): Promise<string> {
  let version: ProviderVersion | null = null;
  try {
    if (entry.versionId) {
      version = await client.getVersion(entry.versionId);
    } else {
      // Unpinned legacy entry: newest build compatible with the target.
      const versions = await client.listVersions(entry.slug, {
        loaders: target.loaders,
        gameVersions: target.mcVersion ? [target.mcVersion] : undefined,
      });
      version = versions[0] ?? null;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `could not resolve CurseForge mod "${entry.slug}" to a download (${msg}); container left running`,
    );
  }
  const url = version?.files.find((f) => f.primary)?.url ?? version?.files[0]?.url;
  if (!url) {
    throw new Error(
      `CurseForge mod "${entry.slug}" has no downloadable file for this target; ` +
        "the author may have disabled third-party downloads. Remove it and apply again; container left running",
    );
  }
  return url;
}
