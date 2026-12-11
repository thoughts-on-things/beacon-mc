// App-specific tables on top of the first-party identity/session schema
// (see auth-schema.ts).

import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema.js";
import { MC_EDITIONS } from "../bedrock-crossplay.js";

export const ROLES = ["admin", "player"] as const;
export type Role = (typeof ROLES)[number];

export const STATUSES = ["pending", "approved", "revoked"] as const;
export type Status = (typeof STATUSES)[number];

// Allowlist sync state for a verified MC identity, owned exclusively by the
// admin-rpc reconciler (never written from the web app). It records what the
// running Minecraft server *actually* accepts, not what we hoped to push:
//   - "pending": approved but not yet confirmed on the server, OR a transient
//     failure (server down, Mojang unreachable). Self-heals on the next
//     reconcile tick; never surfaced as an error to anyone.
//   - "synced":  confirmed present on the server allowlist. Good to join.
//   - "invalid": the name resolves to no Minecraft account (online-mode only).
//     This should be rare under Microsoft/Minecraft login; the repair path is
//     to sign in with Minecraft again so Beacon refreshes the verified profile.
export const MC_SYNC_STATUSES = ["pending", "synced", "invalid"] as const;
export type McSyncStatus = (typeof MC_SYNC_STATUSES)[number];

// Operator (in-game Minecraft op) sync state for an admin, owned exclusively by
// the op reconciler the same way MC_SYNC_STATUSES is owned by the allowlist
// reconciler. Only "pending" / "synced" — unlike the allowlist there is no
// Mojang "invalid" path (we op by the already-verified profile), so the op
// either lands on the server or we retry.
//   - "pending": intended operator, not yet confirmed opped on the server (or a
//     transient RCON failure). Self-heals next tick.
//   - "synced":  confirmed present in the server's op list.
export const MC_OP_SYNC_STATUSES = ["pending", "synced"] as const;
export type McOpSyncStatus = (typeof MC_OP_SYNC_STATUSES)[number];

export const INVITE_APPROVAL_MODES = ["manual", "auto_approve"] as const;
export type InviteApprovalMode = (typeof INVITE_APPROVAL_MODES)[number];

// One-to-one extension of `user` with our membership + verified-Minecraft
// fields. Kept in a separate table from the minimal `user` account row.
export const userProfile = sqliteTable("user_profile", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  role: text("role", { enum: ROLES }).notNull().default("player"),
  status: text("status", { enum: STATUSES }).notNull().default("pending"),
  mcUsername: text("mc_username"),
  // Stable Minecraft account identity. Usernames can change; UUIDs are the
  // authority for Beacon identity once a player signs in with Minecraft. For a
  // Bedrock player this is the Floodgate UUID derived from their XUID.
  mcUuid: text("mc_uuid"),
  // Which edition the account plays: "java" (a Mojang profile) or "bedrock"
  // (an Xbox account admitted through Geyser + Floodgate). Set from the Atlas
  // assertion on every sign-in; drives how the allowlist adds the player.
  mcEdition: text("mc_edition", { enum: MC_EDITIONS })
    .notNull()
    .default("java"),
  // The Bedrock player's Xbox user id (decimal). Null for Java accounts.
  xuid: text("xuid"),
  // The Atlas identity-assertion `sub` (`minecraft:<uuid>`) that last verified
  // this account, recorded for traceability. Null for rows created before a
  // verified sign-in (e.g. a dev seed).
  atlasSubject: text("atlas_subject"),
  // When Atlas last verified this Minecraft identity (the assertion `iat`).
  verifiedAt: integer("verified_at", { mode: "timestamp_ms" }),
  // Reconciler-owned. See MC_SYNC_STATUSES. Defaults to "pending" so a freshly
  // claimed/approved name converges on the next tick rather than claiming to
  // be live before the server has confirmed it.
  mcSyncStatus: text("mc_sync_status", { enum: MC_SYNC_STATUSES })
    .notNull()
    .default("pending"),
  // Human-readable reason when mcSyncStatus is "invalid" (e.g. "No Minecraft
  // account found for that username"). Null otherwise.
  mcSyncDetail: text("mc_sync_detail"),
  // When the reconciler last evaluated this row. Drives the "synced N min ago"
  // UI and lets the reconciler back off re-checking "invalid" names.
  mcSyncCheckedAt: integer("mc_sync_checked_at", { mode: "timestamp_ms" }),
  // Operator (in-game op) intent + sync. "Operators from the web app are ops in
  // Minecraft": every approved admin with a verified Minecraft identity is opped
  // on the server (at OP_PERMISSION_LEVEL, default 4) unless they opt out here.
  // `mcOpOptOut` is an admin's explicit "don't op me in-game" (they play
  // legit); default false so admins are operators by default. Non-admins are
  // never eligible, so the op reconciler ignores this column for them.
  mcOpOptOut: integer("mc_op_opt_out", { mode: "boolean" })
    .notNull()
    .default(false),
  // Reconciler-owned (op reconciler). See MC_OP_SYNC_STATUSES. Only meaningful
  // for intended operators; defaults to "pending" so a freshly promoted admin
  // converges on the next tick rather than claiming to be opped before the
  // server confirms it.
  mcOpSyncStatus: text("mc_op_sync_status", { enum: MC_OP_SYNC_STATUSES })
    .notNull()
    .default("pending"),
  // When the op reconciler last evaluated this row's operator state.
  mcOpSyncCheckedAt: integer("mc_op_sync_checked_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (t) => [uniqueIndex("user_profile_mc_uuid_unique").on(t.mcUuid)]);

// Invite-code only. Every invite has a short human-entered code; the stored
// credential is a server-keyed hash so a DB leak is not enough to brute-force
// active codes offline. The physical column is still `token_hash` for
// migration compatibility with older long-link rows.
//
// The only real axes are single-use vs multi-use (`maxUses`), expiry, and
// approval mode. There is no "kind" anymore: email/friend/event collapsed into
// one shape when the email channel was dropped.
//
// Optional `label` lets admins remember what a link was for ("Birthday
// stream attendees", "Cousin Sam"). Pure metadata, never shown to invitees.
export const inviteLinks = sqliteTable(
  "invite_links",
  {
    id: text("id").primaryKey(),
    credentialHash: text("token_hash").notNull(),
    label: text("label"),
    maxUses: integer("max_uses").notNull().default(1),
    useCount: integer("use_count").notNull().default(0),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    approvalMode: text("approval_mode", { enum: INVITE_APPROVAL_MODES })
      .notNull()
      .default("manual"),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    uniqueIndex("invite_links_token_hash_unique").on(t.credentialHash),
    index("invite_links_expires_at_idx").on(t.expiresAt),
  ],
);

export const inviteUses = sqliteTable(
  "invite_uses",
  {
    id: text("id").primaryKey(),
    inviteLinkId: text("invite_link_id")
      .notNull()
      .references(() => inviteLinks.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id),
    usedAt: integer("used_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("invite_uses_invite_link_id_idx").on(t.inviteLinkId)],
);

// The desktop launcher's first-party Beacon session. Unlike `loadout_handoffs`
// (a per-loadout bearer token minted by a browser click), this is a real,
// user-scoped session — the launcher's equivalent of the web `app_session`
// cookie. The launcher proves its Minecraft identity through Atlas (the broker
// signs an identity assertion; Beacon verifies it against the same JWKS the web
// login uses), then holds an opaque high-entropy token whose SHA-256 is stored
// here. Every member-only manifest/download read re-resolves the session by
// re-hashing the bearer token and rechecking `user_profile.status`, so a
// launcher is treated exactly like a signed-in web member and revocation is
// enforced on every request. The token is presented as `Authorization: Bearer`
// (no cookie); `last_seen_at`/`expires_at` slide on use so an active launcher
// stays linked while an idle one eventually lapses.
export const launcherSessions = sqliteTable(
  "launcher_session",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // A human label for the linked device, surfaced if we ever list/revoke
    // launcher sessions in the dashboard (e.g. "Beacon Launcher on macOS").
    label: text("label"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("launcher_session_user_id_idx").on(t.userId),
    index("launcher_session_expires_at_idx").on(t.expiresAt),
  ],
);

// A player's connection from a third-party Vantage client (Vantage Desktop's
// "Servers" screen), which speaks the map protocol directly rather than
// through Beacon's web viewer.
//
// Deliberately its own table rather than a reused `launcher_session`. The two
// have different lifecycles and different revocation stories: signing the
// launcher out should not blind a desktop map the player set up months ago,
// and revoking a leaked map token should not un-link their launcher. It is
// also the narrower credential — it authorizes reading the map and nothing
// else — so keeping it separate is what lets it stay that way.
//
// Same shape as `launcher_session` otherwise: only the token's SHA-256 is
// stored, `user_profile.status` is rechecked on every request so approval and
// revocation are enforced live, and the window slides on use so an idle
// connection eventually lapses.
export const mapClientTokens = sqliteTable(
  "map_client_token",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Stable id supplied by Vantage Desktop. Re-pairing rotates this row
    // instead of consuming another device slot.
    clientId: text("client_id"),
    // What the player called this connection ("Desktop on the laptop"), so a
    // list of them is something they can act on.
    label: text("label"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("map_client_token_user_id_idx").on(t.userId),
    index("map_client_token_expires_at_idx").on(t.expiresAt),
    uniqueIndex("map_client_token_user_client_unique").on(t.userId, t.clientId),
  ],
);

// Browser-to-desktop handoff. Only a hash of the opaque, two-minute code is
// stored; redemption deletes it in the same transaction that rotates/mints
// the map-only device credential.
export const mapClientPairingCodes = sqliteTable(
  "map_client_pairing_code",
  {
    codeHash: text("code_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("map_client_pairing_code_user_idx").on(t.userId),
    index("map_client_pairing_code_expires_idx").on(t.expiresAt),
  ],
);

// An admin's API token: how automation (`beacon config plan|apply` in CI, the
// OpenTofu provider) acts on this beacon. Only the SHA-256 is stored and the
// token is shown once. It acts as the admin who minted it, so admin-rpc
// re-checks that user's role and status on every call and audits each one
// under their name; demoting or removing the admin disables their tokens.
// No sliding window: automation runs rarely, so an idle token must not lapse.
// `expires_at` is optional and fixed at mint time.
export const API_TOKEN_SCOPES = ["read", "admin"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export const apiTokens = sqliteTable(
  "api_token",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // What it's for ("GitHub Actions: infra repo"), so a list can be acted on.
    label: text("label").notNull(),
    // "read" exports and plans; "admin" can also apply. A pull request's plan
    // job only needs read.
    scope: text("scope", { enum: API_TOKEN_SCOPES }).notNull().default("admin"),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("api_token_user_id_idx").on(t.userId)],
);

// Saved loadouts: the declared server states (loader/version env, world
// pointer, mod set, client pack). One row per loadout — previously a single
// JSON array in `settings` (`mc.loadouts`), where one malformed legacy row
// could hide (and the next save destroy) every sibling. The active pointer
// stays in `settings` under `mc.activeLoadoutId` (a single scalar).
// `createdAt`/`updatedAt` are plain epoch-ms integers because the domain type
// (`Loadout`) carries numbers, not Dates.
export const loadouts = sqliteTable(
  "loadouts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    worldName: text("world_name").notNull(),
    envJson: text("env_json").notNull().default(sql`'{}'`),
    modsEnv: text("mods_env").notNull().default(""),
    // Operator-authored per-mod config (see mod-config.ts): a JSON array of
    // `{ slug, path, format, values }` files Beacon merges into the mods' own
    // config on recreate.
    modConfigJson: text("mod_config_json").notNull().default(sql`'[]'`),
    clientModsJson: text("client_mods_json").notNull().default(sql`'[]'`),
    // Client-side loader override (empty = derive from the server TYPE). Lets
    // a plugin server still ship a modded client pack — a Paper server with
    // proximity voice carries "fabric" so players get the client mod.
    clientLoader: text("client_loader").notNull().default(""),
    clientLoaderVersion: text("client_loader_version").notNull().default(""),
    shared: integer("shared", { mode: "boolean" }).notNull().default(false),
    clientPackName: text("client_pack_name"),
    clientPackSummary: text("client_pack_summary"),
    clientPackHash: text("client_pack_hash").notNull().default(""),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdByUserId: text("created_by_user_id"),
  },
  (t) => [index("loadouts_created_at_idx").on(t.createdAt)],
);

// World records: one durable row per world Beacon knows about, keyed by the
// on-disk folder name. Replaces three parallel JSON maps in `settings`
// (`mc.worlds.staged`, `mc.worlds.metadata`, `mc.worldVersions`) that were
// keyed by the same mutable name and drifted independently.
//
// Generation params (seed/type/flags) are immutable facts about the world —
// they're kept after generation rather than consumed: `stagedAt` non-null +
// `generatedAt` null means generation is still pending (the staged-world
// overlay applies on the next activation); `generatedAt` non-null records
// that the params were consumed by a boot.
export const worlds = sqliteTable("worlds", {
  name: text("name").primaryKey(),
  seed: text("seed"),
  levelType: text("level_type").notNull().default("minecraft:normal"),
  hardcore: integer("hardcore", { mode: "boolean" }).notNull().default(false),
  generateStructures: integer("generate_structures", { mode: "boolean" })
    .notNull()
    .default(true),
  generatorSettings: text("generator_settings").notNull().default(""),
  stagedAt: integer("staged_at"),
  generatedAt: integer("generated_at"),
  // The Minecraft release this world last booted with (the downgrade guard's
  // per-world record). Null until Beacon has booted it.
  lastVersion: text("last_version"),
  description: text("description"),
  fieldsJson: text("fields_json").notNull().default(sql`'[]'`),
  createdAt: integer("created_at"),
  createdByUserId: text("created_by_user_id"),
});

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    ts: integer("ts", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    actorUserId: text("actor_user_id").references(() => user.id),
    verb: text("verb").notNull(),
    argsJson: text("args_json"),
    resultStatus: text("result_status").notNull(),
    resultSummary: text("result_summary"),
    requestId: text("request_id"),
    // Which surface made the call ("dashboard" or "config"), and the API token
    // for a config call, so a CI apply and a person's edit stay apart even
    // though a token acts as its creator. No FK: a revoked token keeps its
    // history.
    channel: text("channel"),
    apiTokenId: text("api_token_id"),
  },
  (t) => [index("audit_log_ts_idx").on(t.ts)],
);

export const scheduledJobs = sqliteTable("scheduled_jobs", {
  id: text("id").primaryKey(),
  lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
  lastStatus: text("last_status"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull().default(sql`'{}'`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const CHAT_SOURCES = ["web", "mc", "system"] as const;
export type ChatSource = (typeof CHAT_SOURCES)[number];

// Global chat backbone shared by the web composer, the Minecraft log
// ingestor, and the activity feed (system events). Soft-deleted rows
// keep their `body` intact: redaction is a read-time concern so admins
// retain the original text for audit.
export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    source: text("source", { enum: CHAT_SOURCES }).notNull(),
    body: text("body").notNull(),
    // Snapshot of how the author should be shown: captured at write time so a
    // later MC-name change or account rename doesn't rewrite history.
    authorDisplayName: text("author_display_name").notNull(),
    // Web account that authored the message (when known). Nullable for `mc`
    // messages from non-linked players and `system` rows.
    authorUserId: text("author_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    authorMcUsername: text("author_mc_username"),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    deletedByUserId: text("deleted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Optional JSON payload for future event metadata (advancement key, death
    // cause, position). Schema is intentionally free-form for now.
    metaJson: text("meta_json"),
  },
  (t) => [
    index("chat_messages_created_at_idx").on(t.createdAt),
    index("chat_messages_source_idx").on(t.source),
    index("chat_messages_author_user_id_idx").on(t.authorUserId),
  ],
);

// Singleton checkpoint for the Minecraft log tailer. One row keyed by
// `id = "latest"` records the file we last read from and how far we got, so
// the ingestor can resume across restarts without double-ingesting lines or
// missing them after log rotation.
export const chatIngestCursor = sqliteTable("chat_ingest_cursor", {
  id: text("id").primaryKey(),
  filePath: text("file_path").notNull(),
  inode: integer("inode"),
  byteOffset: integer("byte_offset").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Live operator console feed. The merged record of (a) the running server's
// console output (tailed from `logs/latest.log` by the console tailer) and
// (b) commands operators run from the web console plus their RCON replies.
// One append-only table with a single monotonic `seq` (autoincrement) so the
// web SSE stream resumes from a cursor exactly like operation logs do.
//
// This is a bounded *live feed*, not a durable record: it is pruned to a recent
// tail. The authoritative record of who ran which command is `audit_log` (every
// `console.execute` is audited there with the full command), which is never
// pruned from the UI.
export const CONSOLE_LOG_SOURCES = ["server", "command", "reply", "system"] as const;
export type ConsoleLogSource = (typeof CONSOLE_LOG_SOURCES)[number];

export const CONSOLE_LOG_LEVELS = ["info", "warn", "error"] as const;
export type ConsoleLogLevel = (typeof CONSOLE_LOG_LEVELS)[number];

export const consoleLog = sqliteTable(
  "console_log",
  {
    // INTEGER PRIMARY KEY AUTOINCREMENT: a process-wide monotonic cursor that is
    // never reused even after the tail is pruned, so SSE `since` resume is safe.
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    ts: integer("ts", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    source: text("source", { enum: CONSOLE_LOG_SOURCES }).notNull(),
    level: text("level", { enum: CONSOLE_LOG_LEVELS }).notNull().default("info"),
    // For `command` rows: the operator who ran it. Null for server/reply/system
    // rows. `set null` so a deleted account leaves the historical line standing.
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Snapshot of the operator's display name at run time, so a later rename
    // doesn't rewrite the feed. Null for non-command rows.
    actorName: text("actor_name"),
    message: text("message").notNull(),
  },
  (t) => [index("console_log_ts_idx").on(t.ts)],
);

// Structured activity timeline. Logs and per-player JSON files (advancements,
// future: stats deltas, player .dat) all funnel through this single table.
//
// Author resolution is deferred to read-time. We snapshot `mcUsername` (and
// its lowercase form for the join) at write time so renames don't rewrite
// history, but the link to `user_profile` is computed via
// `mcUsernameLower = userProfile.mcUsername` whenever a viewer reads the
// row. That way, a user who links Minecraft login *after* an event is
// recorded still gets credit for it without a backfill job.
//
// `dedupeKey` is the source-of-truth anchor. Format is `<source>:<stable>`,
// e.g. `log:<inode>:<byteOffset>` or `adv:<uuid>:<advancement-key>`. The
// unique index turns INSERT OR IGNORE into the dedupe primitive: backfill
// can re-scan a fixture or replay a log and produce zero duplicates.
export const ACTIVITY_KINDS = [
  "join",
  "leave",
  "death",
  "advancement",
  "broadcast",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const activityEvents = sqliteTable(
  "activity_events",
  {
    id: text("id").primaryKey(),
    ts: integer("ts", { mode: "timestamp_ms" }).notNull(),
    kind: text("kind", { enum: ACTIVITY_KINDS }).notNull(),
    mcUsername: text("mc_username"),
    mcUsernameLower: text("mc_username_lower"),
    mcUuid: text("mc_uuid"),
    // Optional world/coords. Only some sources carry position (logs don't;
    // future stats/playerdata sources may).
    world: text("world"),
    posX: real("pos_x"),
    posY: real("pos_y"),
    posZ: real("pos_z"),
    // Source-specific payload (advancement key + verb, death verb, broadcast
    // text, raw line). Intentionally free-form for now.
    payloadJson: text("payload_json"),
    dedupeKey: text("dedupe_key").notNull(),
  },
  (t) => [
    uniqueIndex("activity_events_dedupe_key_unique").on(t.dedupeKey),
    index("activity_events_ts_idx").on(t.ts),
    index("activity_events_kind_idx").on(t.kind),
    index("activity_events_mc_username_lower_idx").on(t.mcUsernameLower),
  ],
);

// Daily recap rows generated by the summary scheduler. One row per
// (date, scope): `scope` is either `world` for the server-wide recap or
// `player:<mc_username_lower>` for a per-player recap. The composite
// primary key is the idempotency primitive: regenerating the same date
// `INSERT OR REPLACE`s the rows.
//
// `payload_json` is the structured recap (see `summary-service` for
// the typed shape). Free-form on disk so we can evolve the recap
// shape without a schema migration.
export const dailySummaries = sqliteTable(
  "daily_summaries",
  {
    date: text("date").notNull(),
    scope: text("scope").notNull(),
    payloadJson: text("payload_json").notNull(),
    generatedAt: integer("generated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.date, t.scope] }),
    index("daily_summaries_date_idx").on(t.date),
  ],
);

// Operations runtime. Long-running admin tasks (lifecycle restart,
// backup create, settings apply, mod install, …) live as rows so the UI
// can poll/stream progress and survive admin-rpc restarts. The web
// container can render progress without going down — it reads the same
// sqlite that admin-rpc writes to.
//
// `status` lifecycle: `queued` → `running` → `succeeded` | `failed` |
// `canceled`.
// On admin-rpc boot, any `running` row is force-marked `failed` with
// `error_message='interrupted by admin-rpc restart'`; we'd rather an
// admin see a clear failure than have stale "running" rows linger
// forever.
// Adding a kind is migration-free: `kind` is a plain text column —
// Drizzle's `enum` here is a TypeScript-only constraint, not a DB
// CHECK.
export const OPERATION_KINDS = [
  "lifecycle.restart",
  "lifecycle.stop",
  "lifecycle.start",
  "lifecycle.recreate",
  "snapshot.create",
  "snapshot.restore",
  "snapshot.offsiteSync",
  "mods.apply",
  "loader.switch",
  "worlds.activate",
  "loadout.activate",
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

export const OPERATION_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "canceled",
] as const;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];

export const operations = sqliteTable(
  "operations",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: OPERATION_KINDS }).notNull(),
    status: text("status", { enum: OPERATION_STATUSES }).notNull(),
    // Short label for the current phase ("stopping", "waiting-healthcheck",
    // "verifying-server", "done"). UI maps this to a friendly string so we
    // don't need a separate enum here: phases are handler-specific.
    phase: text("phase"),
    // 0..1 when known. `null` means "indeterminate": handlers can choose
    // not to estimate progress.
    progress: real("progress"),
    requestedByUserId: text("requested_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    requestId: text("request_id"),
    argsJson: text("args_json"),
    resultJson: text("result_json"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("operations_status_idx").on(t.status),
    index("operations_kind_idx").on(t.kind),
    index("operations_created_at_idx").on(t.createdAt),
  ],
);

// Append-only log of progress messages. `seq` is monotonic per operation
// starting at 1; SSE resume uses it so a client refresh mid-restart picks
// up exactly the missed entries and continues live.
export const operationLogEntries = sqliteTable(
  "operation_log_entries",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id")
      .notNull()
      .references(() => operations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    ts: integer("ts", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    level: text("level").notNull(),
    message: text("message").notNull(),
    // Denormalised so a single-row read of a log entry tells you what
    // phase it belongs to without joining back to operations. The phase
    // column on operations is the "current" phase; this is per-entry.
    phase: text("phase"),
  },
  (t) => [
    uniqueIndex("operation_log_entries_op_seq_unique").on(t.operationId, t.seq),
    index("operation_log_entries_operation_id_idx").on(t.operationId),
  ],
);

// Per-player counter snapshots from Minecraft stats JSON
// (`<world>/stats/<uuid>.json` on 1.21-era worlds,
// `<world>/players/stats/<uuid>.json` on 26.1+). Backs the leaderboards.
// Each scan UPSERTs the row by `mc_uuid` — the file is the source of truth,
// the table is just a queryable mirror so leaderboard reads don't have to
// walk the disk on every render.
//
// We collapse Mojang's nested bucket shape into a few headline scalar
// counters; the original buckets are not preserved here. Anything that
// needs sub-bucket detail (per-block mining, per-mob kills) should
// re-read the source file rather than store a wider schema we'd have
// to migrate.
//
// `mc_username_lower` is a denormalised hint sourced from
// `mc_player_presence` at scan time: the canonical join is still by
// `mc_uuid`, but storing the lower-cased name avoids a second lookup
// when ranking boards by player.
export const mcPlayerStats = sqliteTable(
  "mc_player_stats",
  {
    mcUuid: text("mc_uuid").primaryKey(),
    mcUsernameLower: text("mc_username_lower"),
    playTimeTicks: integer("play_time_ticks").notNull().default(0),
    deaths: integer("deaths").notNull().default(0),
    mobKills: integer("mob_kills").notNull().default(0),
    distanceCm: integer("distance_cm").notNull().default(0),
    blocksMined: integer("blocks_mined").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("mc_player_stats_username_lower_idx").on(t.mcUsernameLower)],
);

// Tracks every MC username that has been observed online via RCON/status.
// Source of truth for first-seen/last-seen: independent of whether a
// user_profile row exists for that username (handles foreign/legacy players).
// Keyed by lowercased username so the case-insensitive join with
// userProfile.mcUsername stays simple.
export const mcPlayerPresence = sqliteTable(
  "mc_player_presence",
  {
    mcUsernameLower: text("mc_username_lower").primaryKey(),
    mcUsername: text("mc_username").notNull(),
    mcUuid: text("mc_uuid"),
    firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    online: integer("online", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    index("mc_player_presence_last_seen_idx").on(t.lastSeenAt),
    index("mc_player_presence_online_idx").on(t.online),
  ],
);

// Connection events scraped from the server log — the
// `<name>[/<ip>:<port>] logged in` join lines and the `<name> (/<ip>:<port>)
// lost connection` / `Disconnecting <name> (...)` lines — captured by the
// console tailer BEFORE the live feed redacts IPs. This is the admin-only
// source for the security console's reveal-IP and ban-IP tools: the shared
// console stays redacted, the real address lands here for operators.
//
// Only populated when the server logs IPs (server.properties `log-ips`, Paper's
// default; controlled by LOG_IPS). With it off the lines read "(IP hidden)" and
// nothing is captured — the security posture flags that. Keyed by
// (username, ip) so repeat connections from one address collapse to one row.
export const MC_CONNECTION_EVENTS = ["login", "attempt"] as const;
export type McConnectionEvent = (typeof MC_CONNECTION_EVENTS)[number];

export const mcPlayerConnection = sqliteTable(
  "mc_player_connection",
  {
    id: text("id").primaryKey(),
    mcUsername: text("mc_username").notNull(),
    mcUsernameLower: text("mc_username_lower").notNull(),
    ip: text("ip").notNull(),
    firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    seenCount: integer("seen_count").notNull().default(1),
    // "login" once the account actually joined, else "attempt" (a connection
    // that dropped or was rejected — scanners, non-whitelisted joins).
    lastEvent: text("last_event", { enum: MC_CONNECTION_EVENTS })
      .notNull()
      .default("login"),
  },
  (t) => [
    uniqueIndex("mc_player_connection_user_ip_unique").on(
      t.mcUsernameLower,
      t.ip,
    ),
    index("mc_player_connection_last_seen_idx").on(t.lastSeenAt),
    index("mc_player_connection_ip_idx").on(t.ip),
  ],
);

// Waypoint icon categories. Each maps to a player-facing label + a
// lucide glyph on the waypoints panel. The Vantage marker render
// currently shares one POI icon across categories; per-category marker
// art is a deferred follow-up.
export const WAYPOINT_ICONS = [
  "pin",
  "home",
  "base",
  "farm",
  "portal",
  "mine",
  "build",
  "danger",
  "spawn",
  "treasure",
] as const;
export type WaypointIcon = (typeof WAYPOINT_ICONS)[number];

// `public` waypoints are visible to every approved player on the map and
// in the the waypoints panel; `private` ones only to their creator.
export const WAYPOINT_VISIBILITIES = ["public", "private"] as const;
export type WaypointVisibility = (typeof WAYPOINT_VISIBILITIES)[number];

// Player-authored map waypoints. Plain app data: no RCON, Docker, or
// allowlist surface, so `web` reads/writes this directly rather than
// going through admin-rpc. `mapId` is a Vantage map id ("world",
// "world_nether", …); coordinates are world blocks. Markers are
// surfaced to the live map by intercepting Vantage's `live/markers.json`
// poll.
export const waypoints = sqliteTable(
  "waypoints",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    note: text("note"),
    mapId: text("map_id").notNull(),
    x: integer("x").notNull(),
    y: integer("y").notNull(),
    z: integer("z").notNull(),
    icon: text("icon", { enum: WAYPOINT_ICONS }).notNull().default("pin"),
    visibility: text("visibility", { enum: WAYPOINT_VISIBILITIES })
      .notNull()
      .default("public"),
    // Author. Nullable + `set null` so a deleted account leaves its public
    // waypoints standing (the world landmark outlives the account).
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("waypoints_map_id_idx").on(t.mapId),
    index("waypoints_created_by_idx").on(t.createdByUserId),
  ],
);

// High-resolution server-performance time series, written by the admin-rpc
// metrics sampler every ~5s (see `server-metrics` for the typed shape and
// retention). This is the raw tier: it powers the Live / 1H / 6H ranges and
// is pruned to a few hours. The 24H / 7D ranges read from `serverMetricRollups`
// instead. `ts` is the integer primary key (epoch ms), so it aliases sqlite's
// rowid and gives ordered range scans for free — no extra index needed.
//
// Every column is nullable on purpose: a sample taken while RCON was down
// still records Docker stats, and one taken while Docker was unreachable still
// records tick health. Owned exclusively by admin-rpc; `web` only reads it
// through the `system.metrics` RPC.
export const serverMetricSamples = sqliteTable("server_metric_samples", {
  ts: integer("ts").primaryKey(),
  tps1: real("tps1"),
  tps5: real("tps5"),
  tps15: real("tps15"),
  msptAvg: real("mspt_avg"),
  msptMin: real("mspt_min"),
  msptMax: real("mspt_max"),
  cpuPercent: real("cpu_percent"),
  memUsedBytes: integer("mem_used_bytes"),
  memLimitBytes: integer("mem_limit_bytes"),
  netRxBytesPerSec: integer("net_rx_bytes_per_sec"),
  netTxBytesPerSec: integer("net_tx_bytes_per_sec"),
  playersOnline: integer("players_online"),
  playersMax: integer("players_max"),
  pingMs: integer("ping_ms"),
  // Total ticking entities across dimensions, counted on the slower entity
  // cadence — null on the raw points between entity reads.
  entitiesTotal: integer("entities_total"),
});

// 5-minute aggregates of the raw samples, kept ~30 days for the 24H / 7D
// ranges. Same column shape as the raw tier so a range read maps to the same
// `MetricSample` regardless of which tier answered: averages for the headline
// values, plus the bucket's worst-case for the metrics where a peak matters
// (msptMax, the player count). `bucketTs` is the 5-minute-floored start of the
// window. `sampleCount` records how many raw points fed the bucket so a thin,
// partially-collected bucket is auditable.
export const serverMetricRollups = sqliteTable("server_metric_rollups", {
  bucketTs: integer("bucket_ts").primaryKey(),
  tps1: real("tps1"),
  tps5: real("tps5"),
  tps15: real("tps15"),
  msptAvg: real("mspt_avg"),
  msptMin: real("mspt_min"),
  msptMax: real("mspt_max"),
  cpuPercent: real("cpu_percent"),
  memUsedBytes: integer("mem_used_bytes"),
  memLimitBytes: integer("mem_limit_bytes"),
  netRxBytesPerSec: integer("net_rx_bytes_per_sec"),
  netTxBytesPerSec: integer("net_tx_bytes_per_sec"),
  playersOnline: integer("players_online"),
  playersMax: integer("players_max"),
  pingMs: integer("ping_ms"),
  entitiesTotal: integer("entities_total"),
  sampleCount: integer("sample_count").notNull().default(0),
});
