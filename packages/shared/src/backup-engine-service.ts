// Backup engine config: which engine stores world bytes, and the restic
// repository password. Settings-table backed (singleton key), mirroring
// `backup-policy-service` / `backup-remotes-service`.
//
// Mental model: world bytes live in a deduplicating, incremental restic
// repository under `BACKUPS_DIR`. The repo is encrypted at rest with
// `repoPassword`. That password is the one piece of this config that must
// never leave admin-rpc: `redactEngineConfig` is the only shape that crosses
// the RPC boundary back to web (the password becomes a presence boolean plus,
// once, the freshly generated value so the admin can save it).
//
// The "tar" engine is the legacy single-archive path. New installs default to
// restic; an operator can pin tar if they don't want the restic dependency.

import { z } from "zod";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type BackupEngineDb = BetterSQLite3Database<typeof schema>;

const SETTINGS_KEY = "backup.engine";

export const BACKUP_ENGINES = ["restic", "tar"] as const;
export type BackupEngineKind = (typeof BACKUP_ENGINES)[number];

// ---------------------------------------------------------------------
// Stored shape: includes the repo password. Never sent to web.
// ---------------------------------------------------------------------

export const backupEngineConfigSchema = z.object({
  engine: z.enum(BACKUP_ENGINES).default("restic"),
  // Repository encryption. Off by default: the local repo sits on the same disk
  // as the live (unencrypted) world, so encrypting it protects nothing the
  // world doesn't already expose, while a lost password would make every backup
  // unrecoverable. It earns its keep only for offsite copies on storage you
  // don't fully trust — opt in there. When on, the repo is created with a
  // generated password; when off, with `--insecure-no-password`.
  encrypted: z.boolean().default(false),
  // The restic repository password. Generated on first encrypted use. Empty
  // for an unencrypted repo. Secret: redacted on the way to web.
  repoPassword: z.string().default(""),
  // Flipped true once `restic init` has succeeded against the local repo, so a
  // re-init is never attempted (which would refuse, or worse, on a live repo).
  initialized: z.boolean().default(false),
});
export type BackupEngineConfig = z.infer<typeof backupEngineConfigSchema>;

export const DEFAULT_BACKUP_ENGINE_CONFIG: BackupEngineConfig = {
  engine: "restic",
  encrypted: false,
  repoPassword: "",
  initialized: false,
};

// ---------------------------------------------------------------------
// Redacted shape: what crosses the RPC boundary. The password becomes a
// presence boolean. `revealedPassword` carries the value exactly once,
// right after it is generated, so the admin can store it somewhere safe.
// ---------------------------------------------------------------------

export const redactedEngineConfigSchema = z.object({
  engine: z.enum(BACKUP_ENGINES),
  encrypted: z.boolean(),
  hasPassword: z.boolean(),
  initialized: z.boolean(),
  // Present only in the response to a generate/rotate call. Null otherwise.
  revealedPassword: z.string().nullable().default(null),
});
export type RedactedEngineConfig = z.infer<typeof redactedEngineConfigSchema>;

export function redactEngineConfig(
  config: BackupEngineConfig,
  revealedPassword: string | null = null,
): RedactedEngineConfig {
  return {
    engine: config.engine,
    encrypted: config.encrypted,
    hasPassword: config.repoPassword.length > 0,
    initialized: config.initialized,
    revealedPassword,
  };
}

// ---------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------

function readConfig(db: BackupEngineDb): BackupEngineConfig {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, SETTINGS_KEY))
    .limit(1)
    .all()[0];
  if (!row) return DEFAULT_BACKUP_ENGINE_CONFIG;
  try {
    const parsed = backupEngineConfigSchema.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : DEFAULT_BACKUP_ENGINE_CONFIG;
  } catch {
    return DEFAULT_BACKUP_ENGINE_CONFIG;
  }
}

function writeConfig(db: BackupEngineDb, config: BackupEngineConfig): void {
  const json = JSON.stringify(config);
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

export function getBackupEngineConfig(db: BackupEngineDb): BackupEngineConfig {
  return readConfig(db);
}

// A high-entropy passphrase for the restic repo. 32 random bytes, base64url:
// ~256 bits, no shell-hostile characters.
export function generateRepoPassword(): string {
  return randomBytes(32).toString("base64url");
}

// Ensures an encrypted repo has a password, minting one on first use. Returns
// the config plus the password if it was freshly generated (so the verb can
// reveal it once). Idempotent: an existing password is left untouched.
export function ensureRepoPassword(db: BackupEngineDb): {
  config: BackupEngineConfig;
  generated: string | null;
} {
  const config = readConfig(db);
  if (!config.encrypted || config.repoPassword.length > 0) {
    return { config, generated: null };
  }
  const password = generateRepoPassword();
  const next = { ...config, repoPassword: password };
  writeConfig(db, next);
  return { config: next, generated: password };
}

// Disaster recovery: adopt a remote repository's password (and encryption
// state) so the local repo + future offsite copies line up with what's already
// in the bucket. Forces the engine to restic (the remote *is* a restic repo).
// Leaves `initialized` untouched — the local repo is (re)created on the next
// backup with this password.
//
// Only safe on a fresh host: this is the password the *local* repo will be
// created with, so adopting it onto a host whose local repo already exists
// would re-key the config out from under that repo and lock it out (every
// subsequent backup fails with "wrong password or no key found"). When the
// local repo is already initialized we therefore keep its existing config
// untouched and return it unchanged — the remote-restore path opens the bucket
// with the password threaded through the operation, not this global config.
export function setRecoveredEngine(
  db: BackupEngineDb,
  input: { encrypted: boolean; password: string },
): { config: BackupEngineConfig; adopted: boolean } {
  const current = readConfig(db);
  if (current.initialized) {
    return { config: current, adopted: false };
  }
  const next: BackupEngineConfig = {
    engine: "restic",
    encrypted: input.encrypted,
    repoPassword: input.encrypted ? input.password : "",
    initialized: current.initialized,
  };
  writeConfig(db, next);
  return { config: next, adopted: true };
}

export function markRepoInitialized(db: BackupEngineDb): void {
  const config = readConfig(db);
  if (config.initialized) return;
  writeConfig(db, { ...config, initialized: true });
}

// Repair path for an existing local restic repository whose saved config was
// lost or poisoned. The caller must first prove these credentials unlock the
// repo on disk; this function only persists the verified shape.
export function setExistingResticRepositoryConfig(
  db: BackupEngineDb,
  input: { encrypted: boolean; password: string },
): BackupEngineConfig {
  const next: BackupEngineConfig = {
    engine: "restic",
    encrypted: input.encrypted,
    repoPassword: input.encrypted ? input.password : "",
    initialized: true,
  };
  writeConfig(db, next);
  return next;
}

// Persists engine choice + encryption toggle. Turning encryption on mints a
// password if none exists (revealed once); turning it off clears it. Changing
// these after a repo exists is an advanced action the caller gates.
export function setBackupEngineConfig(
  db: BackupEngineDb,
  input: { engine: BackupEngineKind; encrypted: boolean },
): { config: BackupEngineConfig; generated: string | null } {
  const current = readConfig(db);
  let repoPassword = current.repoPassword;
  let generated: string | null = null;
  if (input.encrypted && repoPassword.length === 0) {
    repoPassword = generateRepoPassword();
    generated = repoPassword;
  } else if (!input.encrypted) {
    repoPassword = "";
  }
  const next: BackupEngineConfig = {
    engine: input.engine,
    encrypted: input.encrypted,
    repoPassword,
    initialized: current.initialized,
  };
  writeConfig(db, next);
  return { config: next, generated };
}
