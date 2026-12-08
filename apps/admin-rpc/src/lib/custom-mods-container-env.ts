// Custom server mods at the recreate boundary.
//
// The selection's custom bucket (BEACON_CUSTOM_MODS, `sourceId:versionId`
// tokens) never reaches the container. Here, before anything destructive,
// each pinned version is materialized into the content-addressed cache
// under the shared data dir — from cache when present, otherwise
// re-downloaded with its source's credential and required to hash to the
// pinned SHA-256 — and handed to itzg as a container path in MODS
// (mod loaders) or PLUGINS (Bukkit family). itzg copies it into place and
// drops it again when the entry disappears from the list, so removal works
// exactly like the CurseForge URLs that share those keys.
//
// Runs after `resolveCurseforgeContainerEnv`, which owns (and rewrites)
// MODS/PLUGINS: anything there now is CurseForge's, and custom paths are
// appended to it. Any failure throws, aborting the recreate with the old
// container still running.

import {
  type CustomModSource,
  type CustomModVersion,
} from "@beacon/shared/custom-mods";
import {
  getCustomModCredential,
  getCustomModSources,
  type CustomModsDb,
} from "@beacon/shared/custom-mods-service";
import { envArrayToMap } from "@beacon/shared/managed-env-service";
import { resolveActiveLoader } from "@beacon/shared/server-loader";
import {
  CUSTOM_MODS_ENV_KEY,
  selectionFromEnv,
} from "@beacon/shared/server-mods-service";

import {
  cachedJarPath,
  containerJarPath,
  downloadJarToCache,
  type FetchLike,
} from "./custom-mod-fetch.js";
import { credentialBinding, sourceDriver } from "./custom-mod-sources.js";

type Logger = (level: "info" | "warn", message: string) => void;

export type CustomModsEnvDeps = {
  cacheDir?: string;
  fetchImpl?: FetchLike;
};

// Ensures one pinned version's jar is in the cache, re-fetching it if not.
async function materialize(
  db: CustomModsDb,
  source: CustomModSource,
  version: CustomModVersion,
  log: Logger,
  deps: CustomModsEnvDeps,
): Promise<string> {
  const cached = await cachedJarPath(
    version.sha256,
    version.filename,
    version.sizeBytes,
    deps.cacheDir,
  );
  if (cached) return containerJarPath(version.sha256, version.filename);

  log("info", `  custom mod "${source.name}" ${version.label}: not cached, downloading`);
  const credential = source.credentialId
    ? getCustomModCredential(db, source.credentialId)
    : undefined;
  if (source.credentialId && !credential) {
    throw new Error(
      `custom mod "${source.name}" needs credential that no longer exists; re-link a credential; container left running`,
    );
  }
  try {
    // secureFetch only ever attaches the token to the credential's host.
    await downloadJarToCache(version.downloadUrl, {
      credential: credentialBinding(source.spec, credential),
      accept: sourceDriver(source.spec).downloadAccept,
      preferredFilename: version.filename,
      expectedSha256: version.sha256,
      cacheDir: deps.cacheDir,
      fetchImpl: deps.fetchImpl,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `could not fetch custom mod "${source.name}" (${msg}); container left running`,
    );
  }
  return containerJarPath(version.sha256, version.filename);
}

export async function resolveCustomModsContainerEnv(
  env: readonly string[],
  db: CustomModsDb,
  log: Logger,
  deps: CustomModsEnvDeps = {},
): Promise<string[]> {
  const map = envArrayToMap(env);
  const entries = selectionFromEnv({
    [CUSTOM_MODS_ENV_KEY]: map[CUSTOM_MODS_ENV_KEY] ?? "",
  }).entries.filter((e) => e.provider === "custom");
  if (entries.length === 0) return [...env];

  const loader = resolveActiveLoader(map);
  if (loader.installDir === null) {
    throw new Error(
      "Custom mods are staged but the loader is Vanilla; remove them or switch loaders.",
    );
  }
  // itzg installs these from its MODS/PLUGINS lists. Pumpkin's plugins are
  // WebAssembly modules, which the custom sources don't serve yet.
  if (loader.runtime !== "itzg") {
    throw new Error(
      `Custom mods are staged but ${loader.label} can't load Java jars; remove them or switch loaders.`,
    );
  }

  const sources = new Map(getCustomModSources(db).map((s) => [s.id, s] as const));
  const paths: string[] = [];
  for (const entry of entries) {
    const source = sources.get(entry.slug.toLowerCase());
    if (!source) {
      throw new Error(
        `custom mod "${entry.slug}" is not in the custom mod library; remove it and apply again; container left running`,
      );
    }
    if (!entry.versionId) {
      throw new Error(
        `custom mod "${source.name}" isn't pinned to a version; pick one and apply again; container left running`,
      );
    }
    const version = source.versions.find((v) => v.versionId === entry.versionId);
    if (!version) {
      throw new Error(
        `custom mod "${source.name}" version ${entry.versionId} is no longer in the library; pick another version; container left running`,
      );
    }
    paths.push(await materialize(db, source, version, log, deps));
  }

  const key = loader.installDir === "plugins" ? "PLUGINS" : "MODS";
  log(
    "info",
    `  ${key}: ${paths.length} custom ${paths.length === 1 ? "jar" : "jars"} from the local cache`,
  );
  // Append to CurseForge's list when it set one; otherwise add the key.
  let appended = false;
  const out = env.map((entry) => {
    if (!entry.startsWith(`${key}=`)) return entry;
    appended = true;
    const existing = entry.slice(key.length + 1);
    return `${key}=${[existing, ...paths].filter(Boolean).join(",")}`;
  });
  if (!appended) out.push(`${key}=${paths.join(",")}`);
  return out;
}
