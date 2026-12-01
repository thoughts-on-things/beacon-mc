// Backup remote destinations: the admin-configured offsite targets a
// completed world archive is uploaded to. Lives in the `settings` table
// under a singleton key, mirroring `managed-env-service` and
// `map-config-service`.
//
// Mental model: a backup first lands locally in `BACKUPS_DIR` (the
// source of truth). Each enabled "remote" here is then an extra copy
// pushed to S3-compatible object storage: AWS S3, Cloudflare R2,
// Backblaze B2, Wasabi, MinIO, etc. Connection secrets (the S3 secret
// key) never leave admin-rpc in plaintext: `redactRemote` is the only
// shape that crosses the RPC boundary back to the web tier.

import { z } from "zod";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type BackupRemotesDb = BetterSQLite3Database<typeof schema>;

const SETTINGS_KEY = "backup.remotes";

// The S3-compatible providers we surface in the UI. "Other" covers any
// store without a tuned profile: MinIO, DigitalOcean Spaces, Ceph, etc.
// Used only for UI labelling and request-style heuristics; the endpoint
// + credentials are what actually drive the connection.
export const S3_PROVIDERS = ["AWS", "Cloudflare", "Backblaze", "Wasabi", "Other"] as const;
export type S3Provider = (typeof S3_PROVIDERS)[number];

// ---------------------------------------------------------------------
// Stored shape: the full config, secret included. Never sent to web.
// ---------------------------------------------------------------------

const labelSchema = z.string().trim().min(1).max(80);

export const backupRemoteSchema = z.object({
  id: z.string(),
  label: labelSchema,
  enabled: z.boolean(),
  provider: z.enum(S3_PROVIDERS),
  bucket: z.string().trim().min(1).max(200),
  // Empty ⇒ AWS S3. Required for R2/B2/Wasabi/MinIO/etc.
  endpoint: z.string().trim().max(300).default(""),
  // Empty ⇒ a sensible default ("auto" for custom endpoints,
  // "us-east-1" for AWS). The S3 SDK requires *some* region string.
  region: z.string().trim().max(80).default(""),
  // Key prefix inside the bucket, e.g. "minecraft/backups". No leading
  // slash: it is joined onto the object key directly.
  prefix: z.string().trim().max(200).default(""),
  accessKeyId: z.string().trim().min(1).max(300),
  secretAccessKey: z.string().min(1),
});
export type BackupRemote = z.infer<typeof backupRemoteSchema>;

// ---------------------------------------------------------------------
// Redacted shape: what crosses the RPC boundary. The secret key
// becomes a presence boolean so the UI can render "configured" without
// ever holding the value.
// ---------------------------------------------------------------------

export const redactedRemoteSchema = z.object({
  id: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  provider: z.enum(S3_PROVIDERS),
  bucket: z.string(),
  endpoint: z.string(),
  region: z.string(),
  prefix: z.string(),
  // The access key id is an identifier, not a secret: shown so the
  // admin can tell which credential a remote uses.
  accessKeyId: z.string(),
  hasSecretAccessKey: z.boolean(),
});
export type RedactedRemote = z.infer<typeof redactedRemoteSchema>;

export function redactRemote(remote: BackupRemote): RedactedRemote {
  return {
    id: remote.id,
    label: remote.label,
    enabled: remote.enabled,
    provider: remote.provider,
    bucket: remote.bucket,
    endpoint: remote.endpoint,
    region: remote.region,
    prefix: remote.prefix,
    accessKeyId: remote.accessKeyId,
    hasSecretAccessKey: remote.secretAccessKey.length > 0,
  };
}

// ---------------------------------------------------------------------
// Save input: `id` optional (absent ⇒ create), secret optional
// (empty ⇒ keep the stored value when editing). The verb merges and
// validates; the schema can't see create-vs-edit so it stays lenient.
// ---------------------------------------------------------------------

export const saveRemoteInputSchema = z.object({
  id: z.string().optional(),
  label: labelSchema,
  enabled: z.boolean().default(true),
  provider: z.enum(S3_PROVIDERS),
  bucket: z.string().trim().min(1).max(200),
  endpoint: z.string().trim().max(300).default(""),
  region: z.string().trim().max(80).default(""),
  prefix: z.string().trim().max(200).default(""),
  accessKeyId: z.string().trim().min(1).max(300),
  secretAccessKey: z.string().default(""),
});
export type SaveRemoteInput = z.infer<typeof saveRemoteInputSchema>;

// ---------------------------------------------------------------------
// Bare connection: the S3 coordinates needed to reach a bucket, without the
// label/enabled/id of a saved remote. Used by disaster recovery — connecting
// to a bucket on a fresh host to browse + restore what's stored there.
// ---------------------------------------------------------------------

export const remoteConnectionSchema = z.object({
  provider: z.enum(S3_PROVIDERS),
  bucket: z.string().trim().min(1).max(200),
  endpoint: z.string().trim().max(300).default(""),
  region: z.string().trim().max(80).default(""),
  prefix: z.string().trim().max(200).default(""),
  accessKeyId: z.string().trim().min(1).max(300),
  secretAccessKey: z.string().min(1),
});
export type RemoteConnection = z.infer<typeof remoteConnectionSchema>;

// Adapts a bare connection to a `BackupRemote` so the S3 client + restic repo
// builders (which take the full shape) work unchanged. The id/label are
// placeholders — a connection isn't a saved remote until it's upserted.
export function connectionToRemote(
  c: RemoteConnection,
  overrides: { id?: string; label?: string } = {},
): BackupRemote {
  return {
    id: overrides.id ?? "connection",
    label: overrides.label ?? "connection",
    enabled: true,
    provider: c.provider,
    bucket: c.bucket,
    endpoint: c.endpoint,
    region: c.region,
    prefix: c.prefix,
    accessKeyId: c.accessKeyId,
    secretAccessKey: c.secretAccessKey,
  };
}

// ---------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------

export function getBackupRemotes(db: BackupRemotesDb): BackupRemote[] {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, SETTINGS_KEY))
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
  // Drop entries that no longer parse (e.g. a schema change) rather than
  // failing the whole list: a stale remote shouldn't break backups.
  const out: BackupRemote[] = [];
  for (const entry of raw) {
    const parsed = backupRemoteSchema.safeParse(entry);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function writeBackupRemotes(db: BackupRemotesDb, remotes: BackupRemote[]): void {
  const json = JSON.stringify(remotes);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, SETTINGS_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, SETTINGS_KEY))
      .run();
  } else {
    db.insert(settings).values({ key: SETTINGS_KEY, valueJson: json }).run();
  }
}

// Creates a new remote or edits an existing one. On edit, an empty
// secret field means "keep the stored secret" so the admin can change a
// label or bucket without re-pasting credentials. On create, a missing
// secret is rejected. Returns the stored (un-redacted) remote.
export function upsertBackupRemote(
  db: BackupRemotesDb,
  input: SaveRemoteInput,
): BackupRemote {
  const remotes = getBackupRemotes(db);
  const existing = input.id
    ? remotes.find((r) => r.id === input.id)
    : undefined;
  if (input.id && !existing) {
    throw new Error(`no backup remote with id ${input.id}`);
  }

  const secret = input.secretAccessKey || existing?.secretAccessKey || "";
  if (!secret) throw new Error("secret access key is required");

  const next: BackupRemote = {
    id: existing?.id ?? randomUUID(),
    label: input.label,
    enabled: input.enabled,
    provider: input.provider,
    bucket: input.bucket,
    endpoint: input.endpoint,
    region: input.region,
    prefix: input.prefix,
    accessKeyId: input.accessKeyId,
    secretAccessKey: secret,
  };

  const merged = existing
    ? remotes.map((r) => (r.id === existing.id ? next : r))
    : [...remotes, next];
  writeBackupRemotes(db, merged);
  return next;
}

export function deleteBackupRemote(db: BackupRemotesDb, id: string): boolean {
  const remotes = getBackupRemotes(db);
  const next = remotes.filter((r) => r.id !== id);
  if (next.length === remotes.length) return false;
  writeBackupRemotes(db, next);
  return true;
}

export function getBackupRemote(
  db: BackupRemotesDb,
  id: string,
): BackupRemote | undefined {
  return getBackupRemotes(db).find((r) => r.id === id);
}
