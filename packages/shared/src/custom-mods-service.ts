// Storage for custom server mods (see custom-mods.ts): the source library
// and the credentials private sources authenticate with. Both live in the
// `settings` table under singleton keys, mirroring backup-remotes-service.
//
// Credentials are stored un-redacted here and only ever read by admin-rpc;
// `redactCustomModCredential` is the shape that crosses the RPC boundary.

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { z } from "zod";

import {
  customModCredentialSchema,
  customModSourceSchema,
  type CustomModCredential,
  type CustomModSource,
  type SaveCustomModCredentialInput,
} from "./custom-mods.js";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type CustomModsDb = BetterSQLite3Database<typeof schema>;

const SOURCES_KEY = "mods.customSources";
const CREDENTIALS_KEY = "mods.customCredentials";

// Reads a JSON array setting, dropping entries that no longer parse so one
// stale row can't take the whole list down.
function readList<T>(db: CustomModsDb, key: string, itemSchema: z.ZodType<T>): T[] {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1)
    .all()[0];
  if (!row) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(row.valueJson);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const entry of raw) {
    const parsed = itemSchema.safeParse(entry);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function writeList(db: CustomModsDb, key: string, value: unknown[]): void {
  const valueJson = JSON.stringify(value);
  db.insert(settings)
    .values({ key, valueJson })
    .onConflictDoUpdate({
      target: settings.key,
      set: { valueJson, updatedAt: new Date() },
    })
    .run();
}

// ---- Sources ----

export function getCustomModSources(db: CustomModsDb): CustomModSource[] {
  return readList(db, SOURCES_KEY, customModSourceSchema);
}

export function getCustomModSource(
  db: CustomModsDb,
  id: string,
): CustomModSource | undefined {
  return getCustomModSources(db).find((s) => s.id === id);
}

// Inserts or replaces by id. Validates the full row so nothing malformed is
// ever persisted.
export function saveCustomModSource(
  db: CustomModsDb,
  source: CustomModSource,
): CustomModSource {
  const parsed = customModSourceSchema.parse(source);
  const sources = getCustomModSources(db);
  const index = sources.findIndex((s) => s.id === parsed.id);
  if (index >= 0) sources[index] = parsed;
  else sources.push(parsed);
  writeList(db, SOURCES_KEY, sources);
  return parsed;
}

export function deleteCustomModSource(db: CustomModsDb, id: string): boolean {
  const sources = getCustomModSources(db);
  const next = sources.filter((s) => s.id !== id);
  if (next.length === sources.length) return false;
  writeList(db, SOURCES_KEY, next);
  return true;
}

// ---- Credentials ----

export function getCustomModCredentials(db: CustomModsDb): CustomModCredential[] {
  return readList(db, CREDENTIALS_KEY, customModCredentialSchema);
}

export function getCustomModCredential(
  db: CustomModsDb,
  id: string,
): CustomModCredential | undefined {
  return getCustomModCredentials(db).find((c) => c.id === id);
}

// Create, or edit with an empty token meaning "keep the stored one" so an
// operator can relabel without re-pasting the secret.
export function upsertCustomModCredential(
  db: CustomModsDb,
  input: SaveCustomModCredentialInput,
  now: Date = new Date(),
): CustomModCredential {
  const credentials = getCustomModCredentials(db);
  const existing = input.id
    ? credentials.find((c) => c.id === input.id)
    : undefined;
  if (input.id && !existing) {
    throw new Error(`no credential with id ${input.id}`);
  }
  const token = input.token.trim() || existing?.token || "";
  if (!token) throw new Error("a token is required");
  const next = customModCredentialSchema.parse({
    id: existing?.id ?? randomUUID(),
    label: input.label,
    host: input.host,
    token,
    createdAt: existing?.createdAt ?? now.toISOString(),
  });
  writeList(
    db,
    CREDENTIALS_KEY,
    existing
      ? credentials.map((c) => (c.id === existing.id ? next : c))
      : [...credentials, next],
  );
  return next;
}

export function deleteCustomModCredential(db: CustomModsDb, id: string): boolean {
  const credentials = getCustomModCredentials(db);
  const next = credentials.filter((c) => c.id !== id);
  if (next.length === credentials.length) return false;
  writeList(db, CREDENTIALS_KEY, next);
  return true;
}
