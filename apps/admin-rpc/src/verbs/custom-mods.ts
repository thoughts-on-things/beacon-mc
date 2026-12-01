// Custom server mod library verbs (see @beacon/shared/custom-mods). Every
// mutation is audited by the router like any verb; credential tokens are
// redacted from the audit args (`token` is a sensitive field) and never
// returned.

import { randomBytes } from "node:crypto";

import {
  customModAuthHost,
  customModSourceId,
  customModSourceKind,
  MAX_CUSTOM_MOD_SOURCES,
  pruneCustomModVersions,
  redactCustomModCredential,
  type CustomModCredential,
  type CustomModSource,
  type CustomModSpec,
} from "@beacon/shared/custom-mods";
import {
  deleteCustomModCredential,
  deleteCustomModSource,
  getCustomModCredential,
  getCustomModCredentials,
  getCustomModSource,
  getCustomModSources,
  saveCustomModSource,
  upsertCustomModCredential,
} from "@beacon/shared/custom-mods-service";
import { getLoadouts, getAppliedLoadout } from "@beacon/shared/loadouts-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import {
  CUSTOM_MODS_ENV_KEY,
  parseServerModsSelection,
  selectionFromEnv,
} from "@beacon/shared/server-mods-service";

import type { DB } from "../db/client.js";
import { listSnapshots } from "../lib/backup.js";
import { pruneCustomModsCache } from "../lib/custom-mod-fetch.js";
import {
  credentialBinding,
  fetchArtifactVersion,
  resolveLatestArtifact,
} from "../lib/custom-mod-sources.js";
import { defineVerb } from "./registry.js";

// sourceId → the version ids something still pins: any saved loadout, the
// last-applied loadout, the managed env the server runs from, or a local
// snapshot (restoring one re-applies its selection, which must still
// resolve against the library).
async function pinnedCustomVersions(db: DB): Promise<Map<string, Set<string>>> {
  const pins = new Map<string, Set<string>>();
  const add = (slug: string, versionId: string | null) => {
    const set = pins.get(slug.toLowerCase()) ?? new Set<string>();
    if (versionId) set.add(versionId);
    pins.set(slug.toLowerCase(), set);
  };
  const selections = [
    ...getLoadouts(db).map((l) => parseServerModsSelection(l.modsEnv)),
    parseServerModsSelection(getAppliedLoadout(db)?.modsEnv ?? ""),
    selectionFromEnv({
      [CUSTOM_MODS_ENV_KEY]: getManagedEnv(db)[CUSTOM_MODS_ENV_KEY] ?? "",
    }),
  ];
  const backupsDir = process.env.BACKUPS_DIR;
  if (backupsDir) {
    for (const { manifest } of await listSnapshots(backupsDir)) {
      selections.push(
        selectionFromEnv({
          [CUSTOM_MODS_ENV_KEY]: manifest.server.managedEnv[CUSTOM_MODS_ENV_KEY] ?? "",
        }),
      );
    }
  }
  for (const selection of selections) {
    for (const entry of selection.entries) {
      if (entry.provider === "custom") add(entry.slug, entry.versionId);
    }
  }
  return pins;
}

function requireCredential(
  db: DB,
  spec: CustomModSpec,
  credentialId: string | null | undefined,
): CustomModCredential | null {
  if (!credentialId) return null;
  const credential = getCustomModCredential(db, credentialId);
  if (!credential) throw new Error("That credential no longer exists.");
  const host = customModAuthHost(spec);
  if (credential.host !== host) {
    throw new Error(
      `Credential "${credential.label}" is for ${credential.host}; this source needs one for ${host}.`,
    );
  }
  return credential;
}

function defaultName(spec: CustomModSpec, jarName: string | null, filename: string): string {
  const name =
    jarName ?? customModSourceKind(spec).defaultName(spec) ?? filename.replace(/\.jar$/i, "");
  return name.slice(0, 80);
}

async function keepCacheInStep(db: DB): Promise<void> {
  const keep = new Set(
    getCustomModSources(db).flatMap((s) => s.versions.map((v) => v.sha256)),
  );
  await pruneCustomModsCache(keep);
}

export const customModsList = defineVerb("customMods.list", async (_args, ctx) => ({
  sources: getCustomModSources(ctx.db),
  credentials: getCustomModCredentials(ctx.db).map(redactCustomModCredential),
}));

export const customModsAdd = defineVerb("customMods.add", async (args, ctx) => {
  const existing = getCustomModSources(ctx.db);
  if (existing.length >= MAX_CUSTOM_MOD_SOURCES) {
    throw new Error(`The custom mod library is full (${MAX_CUSTOM_MOD_SOURCES} sources).`);
  }
  const credential = requireCredential(ctx.db, args.spec, args.credentialId);
  const binding = credentialBinding(args.spec, credential);
  const artifact = await resolveLatestArtifact(args.spec, binding);
  const version = await fetchArtifactVersion(artifact, binding);
  const name = args.name?.trim() || defaultName(args.spec, version.metadata.name, version.filename);

  let id = customModSourceId(name, randomBytes(4).toString("hex"));
  while (existing.some((s) => s.id === id)) {
    id = customModSourceId(name, randomBytes(4).toString("hex"));
  }
  const now = new Date().toISOString();
  const source = saveCustomModSource(ctx.db, {
    id,
    name,
    spec: args.spec,
    credentialId: credential?.id ?? null,
    versions: [version],
    createdAt: now,
    updatedAt: now,
  });
  return { source };
});

export const customModsRefresh = defineVerb("customMods.refresh", async (args, ctx) => {
  const source = getCustomModSource(ctx.db, args.id);
  if (!source) throw new Error("That custom mod no longer exists.");
  const credential = requireCredential(ctx.db, source.spec, source.credentialId);
  const binding = credentialBinding(source.spec, credential);
  const artifact = await resolveLatestArtifact(source.spec, binding);
  const version = await fetchArtifactVersion(artifact, binding);

  if (source.versions.some((v) => v.versionId === version.versionId)) {
    return { source, newVersionId: null };
  }
  const pinned = (await pinnedCustomVersions(ctx.db)).get(source.id) ?? new Set<string>();
  const next: CustomModSource = {
    ...source,
    versions: pruneCustomModVersions([version, ...source.versions], pinned),
    updatedAt: new Date().toISOString(),
  };
  const saved = saveCustomModSource(ctx.db, next);
  await keepCacheInStep(ctx.db);
  return { source: saved, newVersionId: version.versionId };
});

export const customModsUpdate = defineVerb("customMods.update", async (args, ctx) => {
  const source = getCustomModSource(ctx.db, args.id);
  if (!source) throw new Error("That custom mod no longer exists.");
  const credentialId =
    args.credentialId === undefined ? source.credentialId : args.credentialId;
  requireCredential(ctx.db, source.spec, credentialId);
  return {
    source: saveCustomModSource(ctx.db, {
      ...source,
      name: args.name ?? source.name,
      credentialId: credentialId ?? null,
      updatedAt: new Date().toISOString(),
    }),
  };
});

export const customModsRemove = defineVerb("customMods.remove", async (args, ctx) => {
  if ((await pinnedCustomVersions(ctx.db)).has(args.id.toLowerCase())) {
    throw new Error(
      "This custom mod is still used by a loadout, the running server, or a saved snapshot. Remove it there first.",
    );
  }
  const removed = deleteCustomModSource(ctx.db, args.id);
  if (removed) await keepCacheInStep(ctx.db);
  return { removed };
});

export const customModsSaveCredential = defineVerb(
  "customMods.saveCredential",
  async (args, ctx) => {
    if (args.id) {
      // Re-binding a token to another host would silently send it somewhere
      // new for every source that uses it.
      const users = getCustomModSources(ctx.db).filter(
        (s) => s.credentialId === args.id && customModAuthHost(s.spec) !== args.host,
      );
      if (users.length > 0) {
        throw new Error(
          `"${users[0]!.name}" uses this credential for ${customModAuthHost(users[0]!.spec)}; unlink it before changing the host.`,
        );
      }
    }
    return {
      credential: redactCustomModCredential(upsertCustomModCredential(ctx.db, args)),
    };
  },
);

export const customModsDeleteCredential = defineVerb(
  "customMods.deleteCredential",
  async (args, ctx) => {
    const user = getCustomModSources(ctx.db).find((s) => s.credentialId === args.id);
    if (user) {
      throw new Error(`"${user.name}" uses this credential; unlink it first.`);
    }
    return { deleted: deleteCustomModCredential(ctx.db, args.id) };
  },
);
