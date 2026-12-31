// Single source of truth for the admin-rpc verb surface. The web client
// derives its typed methods from this registry; admin-rpc registers
// handlers against the same names. Adding a verb here is the API contract
//: handlers must be registered in admin-rpc/src/verbs/* before requests
// will succeed.

import { z } from "zod";
import { MC_PLAYER_NAME_RE } from "@thoughts-on-things/beacon-minecraft/mc-identity";
import type { Role } from "../db/app-schema.js";
import { OPERATION_KINDS, OPERATION_STATUSES } from "../db/app-schema.js";
import {
  DEFAULT_MOD_PROVIDER,
  MOD_PROVIDER_IDS,
  PLAYER_MOD_PROVIDER_IDS,
} from "../mod-provider.js";
import { METRIC_RANGES } from "../server-metrics.js";
import {
  customModSourceSchema,
  customModSpecSchema,
  redactedCustomModCredentialSchema,
  saveCustomModCredentialInputSchema,
} from "../custom-mods.js";
import { VANTAGE_VERSION_PATTERN } from "../vantage-version.js";
import {
  CLIENT_PACK_LOADERS,
  clientModEntrySchema,
} from "../client-pack.js";
import { loadoutModConfigSchema, modConfigFileSchema } from "../mod-config.js";
import { CHAT_BODY_MAX } from "../chat.js";
import { CONSOLE_COMMAND_MAX } from "../console.js";
import {
  redactedRemoteSchema,
  remoteConnectionSchema,
  saveRemoteInputSchema,
} from "../backup-remotes-service.js";
import {
  backupAnnounceSchema,
  backupScheduleSchema,
} from "../backup-policy-service.js";
import {
  BACKUP_ENGINES,
  redactedEngineConfigSchema,
} from "../backup-engine-service.js";
import { backupCaptureConfigSchema } from "../backup-capture-service.js";
import { chatAnnouncerConfigSchema } from "../chat-announcer-service.js";
import {
  customCommandSchema,
  gameCommandConfigSchema,
} from "../game-command-service.js";
import { getGameRule } from "../game-rules.js";
import { snapshotManifestSchema } from "../snapshot-manifest.js";
import {
  WORLD_DESCRIPTION_MAX,
  WORLD_FIELDS_MAX,
  WORLD_FIELD_LABEL_MAX,
  WORLD_FIELD_VALUE_MAX,
  WORLD_LEVEL_TYPES,
  STAGED_WORLD_NAME_PATTERN,
} from "../worlds-service.js";
import { DEFAULT_VOICE_CHAT_SETTINGS } from "../voice-chat.js";

const worldMetadataInputSchema = z.object({
  description: z.string().max(WORLD_DESCRIPTION_MAX).nullable(),
  fields: z
    .array(
      z.object({
        label: z.string().min(1).max(WORLD_FIELD_LABEL_MAX),
        value: z.string().min(1).max(WORLD_FIELD_VALUE_MAX),
      }),
    )
    .max(WORLD_FIELDS_MAX),
});

const worldMetadataViewSchema = z.object({
  description: z.string().nullable(),
  fields: z.array(
    z.object({
      label: z.string(),
      value: z.string(),
    }),
  ),
});

const diskFilesystemSchema = z.object({
  path: z.string().nullable(),
  totalBytes: z.number().int().nonnegative().nullable(),
  usedBytes: z.number().int().nonnegative().nullable(),
  freeBytes: z.number().int().nonnegative().nullable(),
  availableBytes: z.number().int().nonnegative().nullable(),
  usedFraction: z.number().min(0).max(1).nullable(),
  available: z.boolean(),
  computedAt: z.number().int(),
});

// Stable shape across operations.* verbs: keep DTO and DB row in sync.
const operationSchema = z.object({
  id: z.string(),
  kind: z.enum(OPERATION_KINDS),
  status: z.enum(OPERATION_STATUSES),
  phase: z.string().nullable(),
  progress: z.number().nullable(),
  requestedByUserId: z.string().nullable(),
  requestId: z.string().nullable(),
  argsJson: z.string().nullable(),
  resultJson: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.number().int(),
  startedAt: z.number().int().nullable(),
  endedAt: z.number().int().nullable(),
});

const operationLogEntrySchema = z.object({
  id: z.string(),
  operationId: z.string(),
  seq: z.number().int().positive(),
  ts: z.number().int(),
  level: z.enum(["info", "warn", "error"]),
  message: z.string(),
  phase: z.string().nullable(),
});

// A beacon registers with Atlas ONCE; that single client credential (held in
// env, not the settings row) powers login, heartbeat, AND listing management.
// The local `atlas_listing` settings the beacon stores are now just the
// operator's public-listing opt-in, the slug Atlas minted (for deep-links), and
// the separate public-world opt-in. `hasCredentials`/`publishable` are derived
// from env at read time.

// Config sections a `beacon.yaml` can lock. Mirrors CONFIG_SECTIONS in
// ../config/sections.ts (which builds on these verbs, so it can't be imported
// here); a test keeps the two in step.
export const CONFIG_MANAGED_SECTIONS = ["loadouts", "backups", "map", "chat"] as const;

const configManagedSchema = z.object({
  sections: z.array(z.enum(CONFIG_MANAGED_SECTIONS)),
  source: z.string().nullable(),
  updatedAt: z.number().int().nullable(),
  updatedByUserId: z.string().nullable(),
});

const atlasListingViewSchema = z.object({
  enabled: z.boolean(),
  slug: z.string(),
  publishMap: z.boolean(),
  hasCredentials: z.boolean(),
  publishable: z.boolean(),
});

const atlasListingPatchSchema = z.object({
  enabled: z.boolean().optional(),
  slug: z.string().max(64).optional(),
  publishMap: z.boolean().optional(),
});

const voiceChatSettingsSchema = z.object({
  maxVoiceDistance: z
    .number()
    .int()
    .min(1)
    .max(256)
    .default(DEFAULT_VOICE_CHAT_SETTINGS.maxVoiceDistance),
  whisperDistance: z
    .number()
    .int()
    .min(0)
    .max(256)
    .default(DEFAULT_VOICE_CHAT_SETTINGS.whisperDistance),
  broadcastRange: z
    .number()
    .min(-1)
    .max(512)
    .default(DEFAULT_VOICE_CHAT_SETTINGS.broadcastRange),
  enableGroups: z.boolean().default(DEFAULT_VOICE_CHAT_SETTINGS.enableGroups),
  allowRecording: z
    .boolean()
    .default(DEFAULT_VOICE_CHAT_SETTINGS.allowRecording),
  spectatorInteraction: z
    .boolean()
    .default(DEFAULT_VOICE_CHAT_SETTINGS.spectatorInteraction),
  spectatorPlayerPossession: z
    .boolean()
    .default(DEFAULT_VOICE_CHAT_SETTINGS.spectatorPlayerPossession),
  forceVoiceChat: z
    .boolean()
    .default(DEFAULT_VOICE_CHAT_SETTINGS.forceVoiceChat),
  loginTimeoutMs: z
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .default(DEFAULT_VOICE_CHAT_SETTINGS.loginTimeoutMs),
  allowPings: z.boolean().default(DEFAULT_VOICE_CHAT_SETTINGS.allowPings),
});

export const ROLES_ALL = ["admin", "player"] as const satisfies readonly Role[];
export const ROLES_ADMIN_ONLY = ["admin"] as const satisfies readonly Role[];

// Minecraft username: 3-16 alphanumeric/underscore. Mojang's actual rule.
const mcUsernameSchema = z
  .string()
  .min(3)
  .max(16)
  .regex(/^[A-Za-z0-9_]+$/, "letters, digits, underscore only");

// Any in-game player name, including Floodgate-prefixed Bedrock players
// (".Steve"). For verbs that act on whoever is on the server (ban/pardon);
// the allowlist stays Java-only because `whitelist add` resolves names at
// Mojang.
const playerNameSchema = z
  .string()
  .regex(MC_PLAYER_NAME_RE, "a Java name, or a Bedrock name starting with '.'");

// An IPv4/IPv6 literal. Loose at the schema layer (charset only); the verb
// handler re-validates strictly before it reaches an RCON `ban-ip` command.
const ipSchema = z
  .string()
  .min(3)
  .max(45)
  .regex(/^[0-9A-Fa-f:.]+$/, "IPv4 or IPv6 address");

// Display name shown in-game alongside `[Web]`. Approved users can have
// arbitrary names from their MC username or email prefix; we just cap it.
const displayNameSchema = z.string().min(1).max(64);

// `null` means the author isn't an approved player with a linked Minecraft login.
// We accept both forms so the verb signature stays simple.
const optionalMcUsername = mcUsernameSchema.nullable();

// Provider project + version DTOs surfaced to the admin /mods page.
// These mirror the normalized shapes in `mod-provider.ts`. Kept as
// `loose` schemas (`.loose()` would be nicer but zod 4 doesn't expose it
// here): we accept whatever the client emits and let TS guard reads.
// `provider` fields default so a payload from before the multi-provider
// seam still parses as Modrinth.
const modProviderIdSchema = z.enum(MOD_PROVIDER_IDS);
// Client-pack verbs only browse sources players can install from.
const playerModProviderIdSchema = z.enum(PLAYER_MOD_PROVIDER_IDS);

const projectSideSchema = z.enum(["required", "optional", "unsupported", "unknown"]);

const providerProjectSchema = z.object({
  provider: modProviderIdSchema.default(DEFAULT_MOD_PROVIDER),
  projectId: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  bodyMarkdown: z.string().nullable(),
  projectType: z.string(),
  loaders: z.array(z.string()),
  gameVersions: z.array(z.string()),
  categories: z.array(z.string()),
  iconUrl: z.string().nullable(),
  featuredImage: z.string().nullable(),
  gallery: z.array(
    z.object({
      url: z.string(),
      featured: z.boolean(),
      title: z.string().nullable(),
      description: z.string().nullable(),
    }),
  ),
  author: z.string().nullable(),
  license: z
    .object({
      id: z.string(),
      name: z.string(),
      url: z.string().nullable(),
    })
    .nullable(),
  serverSide: projectSideSchema,
  clientSide: projectSideSchema,
  downloads: z.number().int().nonnegative(),
  followers: z.number().int().nonnegative(),
  latestVersionId: z.string().nullable(),
  updatedAt: z.string(),
});

const providerSearchSortSchema = z.enum([
  "relevance",
  "downloads",
  "follows",
  "newest",
  "updated",
]);

const providerVersionFileSchema = z.object({
  hashSha1: z.string(),
  hashSha512: z.string(),
  url: z.string(),
  filename: z.string(),
  primary: z.boolean(),
  sizeBytes: z.number().int().nonnegative(),
});

const providerDependencyRefSchema = z.object({
  projectId: z.string().nullable(),
  versionId: z.string().nullable(),
  dependencyType: z.enum(["required", "optional", "incompatible", "embedded"]),
});

const providerVersionSchema = z.object({
  provider: modProviderIdSchema.default(DEFAULT_MOD_PROVIDER),
  versionId: z.string(),
  projectId: z.string(),
  name: z.string(),
  versionNumber: z.string(),
  versionType: z.enum(["release", "beta", "alpha"]),
  loaders: z.array(z.string()),
  gameVersions: z.array(z.string()),
  changelog: z.string().nullable(),
  files: z.array(providerVersionFileSchema),
  dependencies: z.array(providerDependencyRefSchema),
  publishedAt: z.string(),
  downloads: z.number().int().nonnegative(),
});

// Catalog warnings: kept as a discriminated union via `kind` so the UI
// can render each with its own copy and tone. Mirrors `ServerModWarning`
// in server-mods-service.ts.
const serverModWarningSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unpinned"), slug: z.string() }),
  z.object({ kind: z.literal("unresolved"), slug: z.string() }),
  z.object({
    kind: z.literal("loader-mismatch"),
    slug: z.string(),
    mod: z.array(z.string()),
    target: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("version-mismatch"),
    slug: z.string(),
    mod: z.array(z.string()),
    target: z.string(),
  }),
  z.object({ kind: z.literal("server-side-unsupported"), slug: z.string() }),
  z.object({ kind: z.literal("duplicate"), slug: z.string() }),
  z.object({
    kind: z.literal("missing-dependency"),
    slug: z.string(),
    dependencyProjectId: z.string(),
  }),
  z.object({
    kind: z.literal("dependency-version-conflict"),
    slug: z.string(),
    dependencyProjectId: z.string(),
    requestedVersionIds: z.array(z.string()),
    requiredBy: z.array(z.string()),
  }),
]);

// One mod that requires a dependency, with the exact build (if any) it pins
// for it — so the reconciliation UI can show "Mod A wants 1.0, Mod C wants 2.0".
const dependencyRequirerSchema = z.object({
  slug: z.string(),
  title: z.string(),
  requestedVersionId: z.string().nullable(),
  requestedVersionNumber: z.string().nullable(),
});

// A node in the reconciled dependency graph: a project required by one or more
// mods in the selection, whether or not it's already staged. `requiredBy`
// carries every requirer + its pin; `resolution` says whether the editor can
// auto-pin a version (`resolved`, carrying `suggestedVersion`) or must surface
// it for a manual pick (`no-compatible-version`) / by id (`unresolved`).
// `inSelection` marks the dependency as already present (so it isn't re-added);
// `conflict` is non-null when the requirers disagree on an exact version and
// the resolver had to pick one. Mirrors `ServerModDependencySuggestion` in
// admin-rpc's server-mod-resolver.
const dependencySuggestionSchema = z.object({
  provider: modProviderIdSchema.default(DEFAULT_MOD_PROVIDER),
  projectId: z.string(),
  slug: z.string(),
  title: z.string(),
  iconUrl: z.string().nullable(),
  description: z.string(),
  serverSide: projectSideSchema,
  clientSide: projectSideSchema,
  requiredBy: z.array(dependencyRequirerSchema),
  resolution: z.enum(["resolved", "no-compatible-version", "unresolved"]),
  suggestedVersion: providerVersionSchema.nullable(),
  inSelection: z.boolean(),
  conflict: z
    .object({ requestedVersionIds: z.array(z.string()) })
    .nullable(),
});

// An available upgrade for a pinned selection entry: the newest compatible
// build that supersedes what's installed. Mirrors `ServerModUpdate` in
// server-mods-service.ts; powers the "Updates available" panel.
const serverModUpdateSchema = z.object({
  provider: modProviderIdSchema.default(DEFAULT_MOD_PROVIDER),
  slug: z.string(),
  projectId: z.string(),
  title: z.string(),
  iconUrl: z.string().nullable(),
  fromVersionId: z.string(),
  fromVersionNumber: z.string().nullable(),
  fromPublishedAt: z.string().nullable(),
  toVersionId: z.string(),
  toVersionNumber: z.string(),
  toVersionType: z.enum(["release", "beta", "alpha"]),
  toPublishedAt: z.string(),
  changelog: z.string().nullable(),
});

// The wire shape of one saved loadout, including its client pack. A
// single source of truth referenced by every loadout verb that returns
// one (list/save/saveCurrent/copy) so a new field is added in one place.
const loadoutWireSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  worldName: z.string(),
  env: z.record(z.string(), z.string()),
  modsEnv: z.string(),
  modConfig: loadoutModConfigSchema,
  clientMods: z.array(clientModEntrySchema),
  clientLoader: z.string(),
  clientLoaderVersion: z.string(),
  shared: z.boolean(),
  clientPackName: z.string().nullable(),
  clientPackSummary: z.string().nullable(),
  clientPackHash: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  createdByUserId: z.string().nullable(),
});

// One mod the deriver proposes for a loadout's client pack: a resolved
// `ClientModEntry` plus the metadata the editor needs to present it —
// where it came from, what Modrinth says about its client side, and
// whether it resolved cleanly. `source: "server"` mods are derived from
// the loadout's server mods; `"dependency"` is a client-side library one of
// those server mods requires (walked from the dependency closure); `"extra"`
// is reserved for client-only adds the editor stages directly (it builds those
// itself).
const proposedClientModSchema = clientModEntrySchema.extend({
  source: z.enum(["server", "dependency", "extra"]),
  clientSide: z.enum(["required", "optional", "unsupported", "unknown"]),
  // The mod's slug had no pinned version in the loadout's modsEnv, so the
  // deriver couldn't snapshot a file. The editor must resolve or drop it.
  unpinned: z.boolean(),
  // Modrinth didn't resolve the slug (deleted/yanked/unreachable).
  unresolved: z.boolean(),
});

// On-disk view of one snapshot: its manifest plus whether the heavy
// world archive is present (a config-only snapshot has none; a full
// snapshot whose archive was pruned offsite-only is "missing").
const snapshotListingSchema = z.object({
  manifest: snapshotManifestSchema,
  archivePresent: z.boolean(),
  archiveBytes: z.number().int().nonnegative(),
});

// The schedule config plus live state of both scheduler clocks: the local
// snapshot cadence (`backup.auto`) and the decoupled offsite copy
// (`backup.offsite`). Next-run fields are null when their cadence is disabled.
const scheduleStateSchema = z.object({
  schedule: backupScheduleSchema,
  lastRunAt: z.number().int().nullable(),
  lastStatus: z.string().nullable(),
  nextRunAt: z.number().int().nullable(),
  offsiteLastRunAt: z.number().int().nullable(),
  offsiteNextRunAt: z.number().int().nullable(),
});

// Mirrors UpgradeStatus in ../upgrade-status.ts.
const upgradeStatusSchema = z.object({
  schema: z.number().int(),
  target: z.string(),
  previous: z.string(),
  phase: z.enum([
    "starting",
    "pulling",
    "recreating",
    "waiting",
    "succeeded",
    "rolling-back",
    "rolledback",
    "failed",
  ]),
  done: z.boolean(),
  ok: z.boolean().nullable(),
  message: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.number().int(),
  updatedAt: z.number().int(),
  requestedByUserId: z.string().nullable(),
});

// Built-in game command metadata for the admin "Commands" panel. Custom
// commands are returned as their full `customCommandSchema` definitions.
const gameCommandDescriptorSchema = z.object({
  name: z.string(),
  aliases: z.array(z.string()),
  summary: z.string(),
  usage: z.string(),
  minRole: z.enum(["admin", "player"]),
  source: z.enum(["builtin", "custom"]),
});

export const verbs = {
  "system.ping": {
    input: z.object({ name: z.string().optional() }),
    output: z.object({ pong: z.literal(true), ts: z.number() }),
    allowedRoles: ROLES_ALL,
  },
  // Cheap snapshot of disk usage for the admin dashboard. World/data and
  // backups directories sit behind the admin-rpc privilege boundary (the
  // web container doesn't mount them), so this needs to be an RPC. Result
  // is cached server-side for ~60s to avoid hammering `du` on every
  // dashboard render. `available: false` means the path isn't mounted or
  // the scan failed: the UI surfaces this as "unknown" rather than 0.
  "system.diskUsage": {
    input: z.object({}),
    output: z.object({
      data: z.object({
        path: z.string().nullable(),
        sizeBytes: z.number().int().nonnegative().nullable(),
        available: z.boolean(),
        computedAt: z.number().int(),
      }),
      backups: z.object({
        path: z.string().nullable(),
        sizeBytes: z.number().int().nonnegative().nullable(),
        fileCount: z.number().int().nonnegative().nullable(),
        // ms epoch of most recent backup file mtime, or null when none.
        latestAt: z.number().int().nullable(),
        available: z.boolean(),
        computedAt: z.number().int(),
      }),
      host: diskFilesystemSchema,
      filesystems: z.object({
        data: diskFilesystemSchema,
        backups: diskFilesystemSchema,
      }),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Performance + health snapshot for the /admin/performance surface.
  // Tick rate + MSPT come from RCON; container memory/uptime/health from
  // the Docker socket; `minecraftReachable` from a server-list ping.
  // Both privileged sources sit behind the admin-rpc boundary, so this
  // must be an RPC. Result is cached server-side for ~5s. Each metric is
  // independently nullable: a partial read degrades to an explicit
  // "unavailable" cell rather than a fabricated number.
  "system.performance": {
    input: z.object({}),
    output: z.object({
      checkedAt: z.string(),
      consoleAvailable: z.boolean(),
      dockerAvailable: z.boolean(),
      minecraftReachable: z.boolean(),
      sleeping: z.boolean(),
      tps: z
        .object({ m1: z.number(), m5: z.number(), m15: z.number() })
        .nullable(),
      mspt: z
        .object({ avg: z.number(), min: z.number(), max: z.number() })
        .nullable(),
      resources: z.object({
        memoryUsageBytes: z.number().nonnegative().nullable(),
        memoryLimitBytes: z.number().nonnegative().nullable(),
        cpuPercent: z.number().nonnegative().nullable(),
        cpuTotalUsage: z.number().nonnegative().nullable(),
        systemCpuUsage: z.number().nonnegative().nullable(),
        onlineCpus: z.number().nonnegative().nullable(),
        networkRxBytes: z.number().nonnegative().nullable(),
        networkTxBytes: z.number().nonnegative().nullable(),
      }),
      memoryBudget: z.object({
        minecraftHeapBytes: z.number().nonnegative().nullable(),
        minecraftHeapSource: z.string().nullable(),
        minecraftHeapValue: z.string().nullable(),
        containerLimitBytes: z.number().nonnegative().nullable(),
        expectedContainerLimitBytes: z.number().nonnegative().nullable(),
        containerUsageBytes: z.number().nonnegative().nullable(),
        headroomBytes: z.number().nonnegative().nullable(),
      }),
      uptimeSeconds: z.number().int().nonnegative().nullable(),
      containerHealth: z
        .enum(["starting", "healthy", "unhealthy", "none"])
        .nullable(),
      tips: z.array(
        z.object({
          id: z.string(),
          severity: z.enum(["critical", "warning", "suggestion"]),
          title: z.string(),
          detail: z.string(),
        }),
      ),
      error: z.string().nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Persisted performance time series for the /admin/server/performance
  // console. Reads the sampler's raw + rollup tables behind the privilege
  // boundary and returns a single range bucketed to a light point count.
  // Pure DB read (no RCON/Docker round-trip), so it's cheap to poll for the
  // Live range. Every per-point metric is independently nullable: a gap is
  // an explicit "no reading", never a fabricated zero. `samples: []` means
  // the sampler has not yet written this window (fresh deploy), which the UI
  // renders as "history is still collecting".
  "system.metrics": {
    input: z.object({
      range: z.enum(METRIC_RANGES).default("live"),
    }),
    output: z.object({
      range: z.enum(METRIC_RANGES),
      resolution: z.enum(["raw", "rollup"]),
      stepMs: z.number().int().positive(),
      samples: z.array(
        z.object({
          t: z.number().int(),
          tps1: z.number().nullable(),
          tps5: z.number().nullable(),
          tps15: z.number().nullable(),
          msptAvg: z.number().nullable(),
          msptMin: z.number().nullable(),
          msptMax: z.number().nullable(),
          cpuPercent: z.number().nullable(),
          memUsedBytes: z.number().nullable(),
          memLimitBytes: z.number().nullable(),
          netRxBytesPerSec: z.number().nullable(),
          netTxBytesPerSec: z.number().nullable(),
          playersOnline: z.number().nullable(),
          playersMax: z.number().nullable(),
          pingMs: z.number().nullable(),
          entitiesTotal: z.number().nullable(),
        }),
      ),
      tpsSupported: z.boolean(),
      loaderLabel: z.string(),
      newestSampleAt: z.number().int().nullable(),
      worldLoad: z
        .object({
          at: z.number().int(),
          entitiesTotal: z.number().int().nonnegative(),
          itemsTotal: z.number().int().nonnegative(),
          byDimension: z.array(
            z.object({
              dimension: z.string(),
              entities: z.number().int().nonnegative(),
              items: z.number().int().nonnegative(),
            }),
          ),
          chunksLoaded: z.number().int().nonnegative().nullable(),
        })
        .nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Is a newer Beacon available? Reads the GitHub Releases API behind the
  // privilege boundary (optional GH_TOKEN). `available: false` => unreachable.
  "system.releaseStatus": {
    input: z.object({}),
    output: z.object({
      current: z.string().nullable(),
      tracking: z.enum(["pinned", "latest"]),
      latest: z.string().nullable(),
      updateAvailable: z.boolean(),
      checkedAt: z.number().int(),
      available: z.boolean(),
      error: z.string().nullable(),
      releases: z.array(
        z.object({
          version: z.string(),
          tag: z.string(),
          name: z.string(),
          url: z.string(),
          body: z.string(),
          prerelease: z.boolean(),
          publishedAt: z.string().nullable(),
        }),
      ),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Spawns a detached helper that runs `beacon upgrade` and outlives the stack
  // recreate. Validates the target against published releases (it becomes the
  // helper's image tag) and refuses if any op or upgrade is already in flight.
  "system.applyUpgrade": {
    input: z.object({ target: z.string().min(1).max(64) }),
    output: z.object({
      started: z.boolean(),
      status: upgradeStatusSchema.nullable(),
      reason: z.string().nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Poll target for the Updates UI. `active` folds in heartbeat staleness.
  "system.upgradeStatus": {
    input: z.object({}),
    output: z.object({
      active: z.boolean(),
      status: upgradeStatusSchema.nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Sibling beacons on this host (compose projects with an admin-rpc service)
  // plus the host-wide upgrade lock. A Beacon upgrade is host-global work —
  // one helper container at a time — so every dashboard can see who holds it.
  "system.hostFleet": {
    input: z.object({}),
    output: z.object({
      beacons: z.array(
        z.object({
          project: z.string(),
          version: z.string().nullable(),
          running: z.boolean(),
          self: z.boolean(),
        }),
      ),
      hostUpgrade: z
        .object({
          project: z.string().nullable(),
          target: z.string().nullable(),
        })
        .nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Force-releases the host upgrade lock: removes the helper container and
  // finalizes the status file. Only the beacon that started the upgrade may
  // cancel it; the stack may be left mid-upgrade (the UI warns before calling).
  "system.cancelUpgrade": {
    input: z.object({}),
    output: z.object({
      cancelled: z.boolean(),
      reason: z.string().nullable(),
      status: upgradeStatusSchema.nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Tail of the upgrade helper container's logs (running or exited). The
  // helper is kept after failure precisely so this evidence survives.
  "system.upgradeLog": {
    input: z.object({}),
    output: z.object({ log: z.string().nullable() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Which config sections a `beacon.yaml` manages. Those sections are
  // read-only in the dashboard: admin-rpc refuses their write verbs unless the
  // call comes through the config channel. `source` is where the file lives
  // (a repo URL), shown next to the lock so people know where to edit.
  "config.managed.get": {
    input: z.object({}),
    output: configManagedSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Sets the managed list. A config apply writes it; an admin can also clear
  // it from the dashboard to take a section back (the next apply re-locks it).
  "config.managed.set": {
    input: z.object({
      sections: z.array(z.enum(CONFIG_MANAGED_SECTIONS)).max(CONFIG_MANAGED_SECTIONS.length),
      source: z.string().max(500).nullable(),
    }),
    output: configManagedSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Beacon-side Atlas directory publishing. These verbs configure how this
  // hosted beacon presents itself to an external Atlas; they do not start or
  // operate the Atlas service itself.
  "atlas.listing.get": {
    input: z.object({}),
    output: z.object({
      listing: atlasListingViewSchema,
      publisher: z.object({
        lastRunAt: z.number().int().nullable(),
        lastStatus: z.string().nullable(),
      }),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "atlas.listing.set": {
    input: atlasListingPatchSchema,
    output: z.object({
      listing: atlasListingViewSchema,
      publisher: z.object({
        lastRunAt: z.number().int().nullable(),
        lastStatus: z.string().nullable(),
      }),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "allowlist.add": {
    input: z.object({ mcUsername: mcUsernameSchema }),
    output: z.object({ added: z.boolean(), message: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "allowlist.remove": {
    input: z.object({ mcUsername: mcUsernameSchema }),
    output: z.object({ removed: z.boolean(), message: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Triggers one coalesced run of the self-healing allowlist reconciler, which
  // converges the running server's whitelist to the set of approved profiles.
  // Callable by any approved user (ROLES_ALL): it takes no caller input and is
  // purely convergent (the server is made to match the DB), so it can never
  // remove another user's entry or otherwise be abused — the worst a player can
  // do is ask for a sync that was going to happen anyway. Concurrent calls
  // collapse into a single in-flight run. The web app calls this after approve
  // / revoke / rename so changes take effect immediately rather than waiting
  // for the periodic tick.
  "allowlist.reconcile": {
    input: z.object({}),
    output: z.object({
      serverReachable: z.boolean(),
      approved: z.number().int(),
      synced: z.number().int(),
      added: z.number().int(),
      removed: z.number().int(),
      invalid: z.number().int(),
      pending: z.number().int(),
    }),
    allowedRoles: ROLES_ALL,
  },
  // Reads the current Minecraft server allowlist for the admin
  // People page. Used to detect drift between approved profiles and what
  // the running server actually accepts.
  "allowlist.list": {
    input: z.object({}),
    output: z.object({ names: z.array(z.string()) }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // ---- Security console (/admin/server/security) ----
  //
  // Read-only posture summary: identity/access invariants, the stealth + query
  // toggles, network hardening, IP-logging state, and Beacon version currency.
  // DB + cached release feed only (no RCON), so it always renders.
  "security.posture": {
    input: z.object({}),
    output: z.object({
      generatedAt: z.number().int(),
      onlineMode: z.boolean(),
      whitelistEnforced: z.boolean(),
      stealth: z.boolean(),
      queryEnabled: z.boolean(),
      ipLoggingEnabled: z.boolean(),
      networkHardening: z.boolean(),
      // True when the desired hardening state hasn't been written to
      // paper-global.yml yet (no recreate since the toggle / a fresh server).
      networkHardeningPending: z.boolean(),
      rconExposed: z.boolean(),
      serverVersion: z.string().nullable(),
      beacon: z.object({
        current: z.string().nullable(),
        latest: z.string().nullable(),
        tracking: z.enum(["pinned", "latest"]),
        updateAvailable: z.boolean(),
      }),
      checks: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          status: z.enum(["pass", "warn", "risk", "info"]),
          detail: z.string(),
          hint: z.string().nullable(),
        }),
      ),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Recent connection attempts captured from the server log (admin-only; the
  // shared console stays IP-redacted). DB-only read. `ipLoggingEnabled` is
  // false when the server hides IPs (LOG_IPS=false) — nothing is captured then.
  "security.connections": {
    input: z.object({ limit: z.number().int().min(1).max(200).optional() }),
    output: z.object({
      ipLoggingEnabled: z.boolean(),
      connections: z.array(
        z.object({
          mcUsername: z.string(),
          ip: z.string(),
          lastEvent: z.enum(["login", "attempt"]),
          seenCount: z.number().int(),
          firstSeenAt: z.number().int(),
          lastSeenAt: z.number().int(),
        }),
      ),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Current server ban lists (players + IPs), read via RCON `banlist`.
  "security.banlist": {
    input: z.object({}),
    output: z.object({
      serverReachable: z.boolean(),
      players: z.array(z.string()),
      ips: z.array(z.string()),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Ban / unban a player by name. Destructive → rate-limited + audited.
  "security.ban": {
    input: z.object({
      mcUsername: playerNameSchema,
      reason: z.string().max(200).optional(),
    }),
    output: z.object({ banned: z.boolean(), message: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 30 },
  },
  "security.pardon": {
    input: z.object({ mcUsername: playerNameSchema }),
    output: z.object({ pardoned: z.boolean(), message: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 30 },
  },
  // Ban / unban a connecting IP. Destructive → rate-limited + audited.
  "security.banIp": {
    input: z.object({
      ip: ipSchema,
      reason: z.string().max(200).optional(),
    }),
    output: z.object({ banned: z.boolean(), message: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 30 },
  },
  "security.pardonIp": {
    input: z.object({ ip: ipSchema }),
    output: z.object({ pardoned: z.boolean(), message: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 30 },
  },
  // Toggle Beacon's Paper network-hardening profile, then recreate so the
  // server re-reads paper-global.yml (the file is written in the stopped
  // window). Returns the enqueued recreate operation.
  "security.setNetworkHardening": {
    input: z.object({ enabled: z.boolean() }),
    output: z.object({
      enabled: z.boolean(),
      operationId: z.string().nullable(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 10 },
  },
  // Re-runs the daily-summary generator for a specific UTC date.
  // Replaces every row for that date (DELETE-then-insert under the
  // hood) so admins can recover from outages or correct after a
  // log/stat repair without leaving stale rows behind.
  "summary.regenerate": {
    input: z.object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD"),
    }),
    output: z.object({
      date: z.string(),
      playerSummariesWritten: z.number().int().nonnegative(),
      worldSummaryWritten: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Lists recent operations newest-first. Admins use this to render the
  // /admin/lifecycle history panel and the "any restart running?" pill.
  "operations.list": {
    input: z.object({
      limit: z.number().int().min(1).max(200).optional(),
      kind: z.enum(OPERATION_KINDS).optional(),
    }),
    output: z.object({
      operations: z.array(operationSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Fetches one operation plus a tail of its log entries. `since` is the
  // monotonic seq cursor: callers reconnecting an SSE stream pass the
  // last seq they've seen and get exactly the missed entries.
  "operations.get": {
    input: z.object({
      id: z.string(),
      since: z.number().int().nonnegative().optional(),
      logLimit: z.number().int().min(1).max(2000).optional(),
    }),
    output: z.object({
      operation: operationSchema.nullable(),
      log: z.array(operationLogEntrySchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Cancels an operation while it is still in its warning phase. This is
  // intentionally narrow: once a handler has left "warning" and started
  // touching Docker/RCON state, cancellation becomes rollback-specific
  // and should not be represented as a generic abort.
  "operations.cancel": {
    input: z.object({
      id: z.string(),
      reason: z.string().max(200).optional(),
    }),
    output: z.object({
      canceled: z.boolean(),
      reason: z
        .enum(["not_found", "terminal", "not_cancelable"])
        .optional(),
      operation: operationSchema.nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 30 },
  },
  // Restarts the Minecraft container via the operations runtime. Returns
  // the operation id so the UI can navigate to the live detail page; if
  // a restart is already running, returns that one's id with
  // alreadyRunning=true.
  //
  // `delaySeconds` + `warningMessage` give the admin a heads-up window:
  // when set, the handler broadcasts the message via RCON `tellraw` on
  // a countdown schedule (T-delay, T-30s, T-10s, T-3s clamped) and only
  // then proceeds with the disruption. Skipped for `lifecycle.start`
  // since the server is offline and can't receive RCON broadcasts.
  "lifecycle.restart": {
    input: z.object({
      reason: z.string().max(200).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Stops the Minecraft container. Sends SIGTERM via docker stop with a
  // 30s grace so Paper has time to save the world before SIGKILL. The
  // operation terminates as soon as the container reports `exited`.
  "lifecycle.stop": {
    input: z.object({
      reason: z.string().max(200).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Starts a stopped Minecraft container. Healthcheck + RCON ping
  // complete the operation. No-ops the start phase if the container is
  // already running. No delay/warning here: RCON is unreachable while
  // the container is down.
  "lifecycle.start": {
    input: z.object({
      reason: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Recreates the Minecraft container with new env overrides. Required for
  // changes that the running container reads only at create time —
  // notably `VERSION` (itzg/minecraft-server resolves it during entrypoint)
  // and any `server.properties` field that the image re-applies from env
  // on each boot. The handler inspects the existing container, merges
  // `envOverrides` onto its `Config.Env`, stops + removes the old, and
  // creates a fresh container with the merged config. Volumes, network,
  // ports, healthcheck, and restart policy are carried forward verbatim
  // from the inspect: we never reconstruct them from compose. The world
  // bind-mount under `./data` survives the swap; only the container is
  // replaced.
  "lifecycle.recreate": {
    input: z.object({
      reason: z.string().max(200).optional(),
      // ENV_NAME → value pairs to merge onto the existing container.
      // Empty string deletes the variable. Keys are validated against an
      // allowlist server-side; unknown keys are rejected.
      envOverrides: z.record(z.string(), z.string()).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
      // Default safety blocks known Minecraft version downgrades before
      // touching Docker. This bypass lets an operator intentionally try
      // one while preserving the recreate rollback path if boot fails.
      allowUnsafeVersionDowngrade: z.boolean().optional(),
      // Default safety blocks a Bukkit-family → vanilla-family loader change
      // onto an existing world (a vanilla/mod server can't read a Bukkit
      // world). This bypass lets an operator try it anyway, still under the
      // recreate rollback. The reverse (vanilla → Bukkit) is supported and
      // never blocked.
      allowCrossFormatLoaderSwitch: z.boolean().optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 10 },
  },
  // Enqueues a snapshot as an operation. `kind: "full"` captures the
  // world (`save-off` + `save-all flush` → tar of `world/` + `config/`
  // → `save-on`) plus the config manifest; `kind: "config"` captures
  // only the manifest and is instant. Returns the operation id so the
  // UI can stream phase progress; `alreadyRunning` means another
  // operation is already in flight (the executor is serial).
  "snapshot.create": {
    input: z.object({
      kind: z.enum(["full", "config"]).optional(),
      reason: z.string().max(200).optional(),
      name: z.string().max(120).optional(),
      note: z.string().max(2000).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Lists every snapshot in `BACKUPS_DIR`, newest first: manifest-backed
  // snapshots plus synthesized legacy bare tarballs. `dir` is null when
  // `BACKUPS_DIR` is unconfigured.
  "snapshot.list": {
    input: z.object({}),
    output: z.object({
      dir: z.string().nullable(),
      snapshots: z.array(snapshotListingSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reads one snapshot by id. `snapshot` is null when it no longer
  // exists on disk.
  "snapshot.get": {
    input: z.object({ id: z.string().min(1) }),
    output: z.object({ snapshot: snapshotListingSchema.nullable() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Enqueues a restore: "switch to this snapshot". The scope picker:
  // `restoreWorld` swaps the map, `restoreConfig` swaps loader + mods +
  // settings; at least one is required. `safetySnapshot` (default true)
  // takes a `pre-restore` snapshot of the current server first so the
  // switch is reversible.
  "snapshot.restore": {
    input: z.object({
      snapshotId: z.string().min(1),
      restoreWorld: z.boolean(),
      restoreConfig: z.boolean(),
      safetySnapshot: z.boolean().default(true),
      // After a config restore, update the active loadout to match the restored
      // state so it doesn't show as drifted ("not applied"). Default on; the
      // old behavior (leave the loadout, reconcile manually) is reconcile=false.
      reconcileLoadout: z.boolean().default(true),
      // Operator override for the version-downgrade guard's string-based
      // heuristics. A restore whose world is physically newer than the version
      // it would boot is refused regardless (it cannot load).
      allowUnsafeVersionDowngrade: z.boolean().optional(),
      reason: z.string().max(200).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Sets a snapshot's admin-editable name and/or note. An omitted field
  // is left unchanged; an empty string clears it.
  "snapshot.rename": {
    input: z.object({
      id: z.string().min(1),
      name: z.string().max(120).nullable().optional(),
      note: z.string().max(2000).nullable().optional(),
    }),
    output: z.object({ snapshot: snapshotManifestSchema }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Pins / unpins a snapshot. Pinned snapshots are exempt from retention
  // pruning: the admin's curated library of saved servers.
  "snapshot.pin": {
    input: z.object({ id: z.string().min(1), pinned: z.boolean() }),
    output: z.object({ snapshot: snapshotManifestSchema }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Deletes a snapshot's on-disk files (archive + manifest). A pinned
  // snapshot must be unpinned first.
  "snapshot.delete": {
    input: z.object({ id: z.string().min(1) }),
    output: z.object({ deleted: z.boolean() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 30 },
  },
  // Lists the configured offsite backup remotes (S3-compatible object
  // storage: AWS, Cloudflare R2, Backblaze B2, Wasabi, MinIO). The
  // secret key is redacted to a presence boolean: it never leaves
  // admin-rpc.
  "snapshot.remotes.list": {
    input: z.object({}),
    output: z.object({
      remotes: z.array(redactedRemoteSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Creates or updates a backup remote. Absent `id` creates; an empty
  // secret field on an edit keeps the stored credential so an admin can
  // tweak a label or bucket without re-pasting secrets.
  "snapshot.remotes.save": {
    input: saveRemoteInputSchema,
    output: z.object({
      remote: redactedRemoteSchema,
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Removes a backup remote. Local backups are untouched: this only
  // stops future uploads to that destination.
  "snapshot.remotes.delete": {
    input: z.object({ id: z.string().min(1) }),
    output: z.object({ deleted: z.boolean() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Verifies a saved remote's credentials with a one-object S3 list.
  // `ok` false carries a human-readable `message` (bad key, wrong
  // bucket, etc.) so the admin can fix the config without server logs.
  "snapshot.remotes.test": {
    input: z.object({ id: z.string().min(1) }),
    output: z.object({ ok: z.boolean(), message: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Disaster recovery — browse the snapshots stored in an S3 bucket from a bare
  // connection (no saved remote, no repo password needed). Reads the manifest
  // sidecar objects, so a fresh host can see what's recoverable before
  // committing the repository password.
  "snapshot.remotes.browse": {
    input: remoteConnectionSchema,
    output: z.object({ snapshots: z.array(snapshotManifestSchema) }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 20 },
  },
  // Disaster recovery — restore a snapshot that lives in a remote bucket onto
  // this (possibly fresh) host. Saves the remote + repository password into
  // settings (configuring the beacon going forward), then enqueues a restore
  // that materializes the world from the remote restic repo, resolved by its
  // beacon tag (restic copy re-IDs snapshots, so the stored id is meaningless
  // cross-repo). The world bytes live in the bucket; only the small manifest is
  // carried inline.
  "snapshot.restoreFromRemote": {
    input: remoteConnectionSchema.extend({
      repoPassword: z.string(),
      encrypted: z.boolean().default(true),
      snapshotId: z.string().min(1),
      restoreWorld: z.boolean(),
      restoreConfig: z.boolean(),
      safetySnapshot: z.boolean().default(true),
      reconcileLoadout: z.boolean().default(true),
      reason: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 10 },
  },
  // Browse the snapshots in an *already-configured* remote by its id. The
  // secret key stays on the server (it's redacted client-side), so this is the
  // only way the UI can list a saved remote's bucket without re-entering
  // credentials. Mirrors `snapshot.remotes.browse` for the saved-remote case.
  "snapshot.remotes.browseSaved": {
    input: z.object({ id: z.string().min(1) }),
    output: z.object({ snapshots: z.array(snapshotManifestSchema) }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 20 },
  },
  // Restore a snapshot from an already-configured remote. Unlike
  // `restoreFromRemote`, no connection or repository password is re-entered:
  // the remote (with its secret) is loaded by id, and the repository password
  // is the local engine config's — an own-bucket restore shares it. Nothing is
  // re-saved and the engine config is left untouched.
  "snapshot.restoreFromSaved": {
    input: z.object({
      remoteId: z.string().min(1),
      snapshotId: z.string().min(1),
      restoreWorld: z.boolean(),
      restoreConfig: z.boolean(),
      safetySnapshot: z.boolean().default(true),
      reconcileLoadout: z.boolean().default(true),
      reason: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 10 },
  },
  // Reads the automatic-backup schedule plus the live clock state of both
  // cadences: `lastRunAt`/`lastStatus`/`nextRunAt` for the local snapshot clock
  // (`backup.auto`), and `offsiteLastRunAt`/`offsiteNextRunAt` for the decoupled
  // offsite-copy clock (`backup.offsite`). Next-run fields are null when the
  // relevant cadence is disabled.
  "snapshot.schedule.get": {
    input: z.object({}),
    output: scheduleStateSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Persists the automatic-backup schedule. Saving re-arms both clocks so an
  // edit never triggers a catch-up backup for a past slot. Returns the same
  // shape as `snapshot.schedule.get`.
  "snapshot.schedule.set": {
    input: backupScheduleSchema,
    output: scheduleStateSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reads the in-game backup-announcement config (whether a backup
  // posts a chat message when it starts / finishes).
  "snapshot.announce.get": {
    input: z.object({}),
    output: backupAnnounceSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Persists the in-game backup-announcement config.
  "snapshot.announce.set": {
    input: backupAnnounceSchema,
    output: backupAnnounceSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reads the world-storage engine config: which engine is active, whether the
  // restic repo is encrypted, and whether a password exists. The password
  // itself is redacted to a boolean — reveal it explicitly below.
  "snapshot.engine.get": {
    input: z.object({}),
    output: redactedEngineConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Sets the engine (restic | tar) and encryption toggle. Switching engines is
  // always allowed (new snapshots use it; existing ones stay restorable).
  // Changing encryption after the repo exists is refused — that needs a re-key,
  // not a setting flip. Enabling encryption mints a password, revealed once in
  // the response.
  "snapshot.engine.set": {
    input: z.object({
      engine: z.enum(BACKUP_ENGINES),
      encrypted: z.boolean(),
    }),
    output: redactedEngineConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reveals the restic repository password so the admin can store it for
  // disaster recovery (without it, an encrypted repo is unrecoverable). Mints
  // one if encryption is on and none exists yet. Audited like every verb.
  "snapshot.engine.revealPassword": {
    input: z.object({}),
    output: z.object({ encrypted: z.boolean(), password: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Repairs local restic repository access after the saved engine config was
  // lost or poisoned. admin-rpc verifies the supplied settings unlock the
  // existing repo before persisting them.
  "snapshot.engine.repairAccess": {
    input: z.object({
      encrypted: z.boolean(),
      password: z.string(),
    }),
    output: redactedEngineConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reads the world-capture policy: whether snapshots skip regenerable,
  // non-save caches (e.g. the Distant Horizons LOD database). The catalog of
  // what gets skipped is a static code constant the web app imports directly.
  "snapshot.capture.get": {
    input: z.object({}),
    output: backupCaptureConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Sets the world-capture policy. Never affects real save data: the excludes
  // are filename-anchored regenerable caches, guarded server-side against
  // matching region/player/scoreboard/etc. data.
  "snapshot.capture.set": {
    input: z.object({ skipRegenerableCaches: z.boolean() }),
    output: backupCaptureConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Returns the managed env overrides currently persisted in sqlite plus
  // a snapshot of the live container's env (so the UI can show "current
  // value" vs "managed override"). Read-only: admins write via
  // `lifecycle.recreate`.
  "system.managedEnv": {
    input: z.object({}),
    output: z.object({
      overrides: z.record(z.string(), z.string()),
      containerEnv: z.record(z.string(), z.string()),
      containerAvailable: z.boolean(),
      // The server loader the container is effectively configured for
      // (managed `TYPE` override applied over the live container env).
      // A `ServerLoader.id` from `@beacon/shared/server-loader`.
      activeLoaderId: z.string(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Returns the installed server-side mods catalog (parsed from the
  // managed `MODRINTH_PROJECTS` env, or the live container env when no
  // managed override exists) enriched with Modrinth metadata. Used by
  // the admin /admin/mods page to render the "installed" list. Catalog
  // entries with `project: null` are unresolved: usually a typo'd slug
  // or a yanked project; the env value is still load-bearing so the row
  // stays visible with an "Unresolved" badge.
  "mods.getCatalog": {
    input: z.object({
      // Resolve against a specific loadout's saved mod set + its loader/MC
      // target instead of the live container. Omitted ⇒ the live/active
      // running config (the default the standalone page used).
      loadoutId: z.string().max(40).optional(),
    }),
    output: z.object({
      entries: z.array(
        z.object({
          entry: z.object({
            provider: modProviderIdSchema.default(DEFAULT_MOD_PROVIDER),
            slug: z.string(),
            versionId: z.string().nullable(),
          }),
          project: providerProjectSchema.nullable(),
          version: providerVersionSchema.nullable(),
        }),
      ),
      source: z.string(),
      target: z.object({
        mcVersion: z.string(),
        // Active loader resolved from the container `TYPE`: a
        // `ServerLoader` id/label/kind from @beacon/shared/server-loader.
        loaderId: z.string(),
        loaderLabel: z.string(),
        loaderKind: z.enum(["plugin", "mod", "vanilla", "native"]),
        installDir: z.enum(["plugins", "mods"]).nullable(),
        loaders: z.array(z.string()),
      }),
      validation: z.object({
        ok: z.boolean(),
        warnings: z.array(serverModWarningSchema),
      }),
      // Available upgrades for the pinned entries: the newest compatible build
      // beyond each current pin. Empty when everything is current (or Modrinth
      // was unreachable). Drives the "Updates available" panel.
      updates: z.array(serverModUpdateSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Which mod providers this beacon can search right now. Registration
  // is static (the shared registry) but availability is runtime state:
  // CurseForge needs a `CF_API_KEY` on the beacon. The web picker renders
  // unavailable providers disabled with the hint.
  "mods.providers": {
    input: z.object({}),
    output: z.object({
      providers: z.array(
        z.object({
          id: modProviderIdSchema,
          label: z.string(),
          available: z.boolean(),
          // Operator-facing setup hint when unavailable.
          hint: z.string().nullable(),
        }),
      ),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Searches a provider for server-side plugins compatible with the
  // server's loader+version snapshot. The result is the raw hits: UI
  // filters/sorts client-side. Server-side rate-limit + cache live in
  // the admin-rpc provider singletons so a search storm from the catalog
  // page never trips an upstream rate cap.
  "mods.search": {
    input: z.object({
      // Which registered provider to search. Omitted ⇒ Modrinth.
      provider: modProviderIdSchema.optional(),
      // Empty is only meaningful for a provider that lists without a query
      // (the custom library); registries answer it with no hits.
      query: z.string().max(120),
      limit: z.number().int().min(1).max(50).optional(),
      // Override the implicit loader/version filter when the admin wants
      // to browse beyond the server's current stack: e.g., previewing
      // mods that need a Paper bump first.
      gameVersions: z.array(z.string()).optional(),
      loaders: z.array(z.string()).optional(),
      // Optional result ordering and content-category facets, surfaced as
      // the catalog's sort dropdown + category chips.
      sort: providerSearchSortSchema.optional(),
      categories: z.array(z.string()).optional(),
      // Drop the server_side facet so client-only mods surface too. The "Show
      // all" override: Beacon's side filter is a default, not a wall — an
      // operator who knows what they're doing can stage anything.
      includeAllSides: z.boolean().optional(),
    }),
    output: z.object({
      hits: z.array(providerProjectSchema),
      total: z.number().int().nonnegative(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Returns a single project + its versions, filtered to the server's
  // loader/version stack. UI uses this to render the version picker and
  // the project body (description, dependencies). Pass `loaders: []` and
  // `gameVersions: []` to drop the filters and see every version the
  // project ships.
  "mods.getProject": {
    input: z.object({
      // Which registered provider owns `idOrSlug`. Omitted ⇒ Modrinth.
      provider: modProviderIdSchema.optional(),
      idOrSlug: z.string().min(1).max(120),
      loaders: z.array(z.string()).optional(),
      gameVersions: z.array(z.string()).optional(),
    }),
    output: z.object({
      project: providerProjectSchema,
      // Versions sorted newest-first by the Modrinth API. UI pins the
      // first one by default but the admin can pick any.
      versions: z.array(providerVersionSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Resolves a server-mod selection against Modrinth: enriches each entry
  // with project + version metadata, validates loader/MC/side compatibility,
  // and walks the required-dependency closure — returning the dependencies
  // the selection is missing, each pre-resolved to a version to pin when we
  // can. Drives the editor's dependency auto-select + live compatibility
  // surface. Read-only; `loaderId`/`mcVersion` override the live target so a
  // Fabric loadout authored from a Paper server resolves against Fabric.
  "mods.resolveSelection": {
    input: z.object({
      modsEnv: z.string().max(4000),
      loaderId: z.string().max(40).optional(),
      mcVersion: z.string().max(40).optional(),
    }),
    output: z.object({
      target: z.object({
        mcVersion: z.string(),
        loaderId: z.string(),
        loaderLabel: z.string(),
        loaderKind: z.enum(["plugin", "mod", "vanilla", "native"]),
        installDir: z.enum(["plugins", "mods"]).nullable(),
        loaders: z.array(z.string()),
      }),
      entries: z.array(
        z.object({
          entry: z.object({
            provider: modProviderIdSchema.default(DEFAULT_MOD_PROVIDER),
            slug: z.string(),
            versionId: z.string().nullable(),
          }),
          project: providerProjectSchema.nullable(),
          version: providerVersionSchema.nullable(),
        }),
      ),
      warnings: z.array(serverModWarningSchema),
      dependencies: z.array(dependencySuggestionSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Applies a reviewed server-side Modrinth selection as one auditable
  // operation: backup first, then recreate Minecraft with the new
  // `MODRINTH_PROJECTS` env override. The verb validates compatibility
  // before enqueue so incompatible loader/version/side picks do not
  // reach the restart path unless the admin explicitly forces them.
  "mods.apply": {
    input: z.object({
      envValue: z.string().max(4000),
      reason: z.string().max(200).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
      force: z.boolean().optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Read-only history of prior `mods.apply` operations: the selection
  // each one set, the backup it captured, who ran it, and its outcome.
  // Powers the /admin/mods apply-history panel and one-click rollback —
  // "restore" just re-stages a prior selection; `mods.apply` is still
  // the verb that mutates anything.
  "mods.history": {
    input: z.object({
      limit: z.number().int().min(1).max(50).optional(),
    }),
    output: z.object({
      applies: z.array(
        z.object({
          operationId: z.string(),
          status: z.enum(OPERATION_STATUSES),
          envValue: z.string(),
          entries: z.array(
            z.object({
              provider: modProviderIdSchema.default(DEFAULT_MOD_PROVIDER),
              slug: z.string(),
              versionId: z.string().nullable(),
            }),
          ),
          reason: z.string().nullable(),
          requestedBy: z.string().nullable(),
          backup: z
            .object({
              fileName: z.string(),
              sizeBytes: z.number().int().nonnegative(),
            })
            .nullable(),
          createdAt: z.number().int(),
          endedAt: z.number().int().nullable(),
        }),
      ),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // ---- Custom server mods (see custom-mods.ts) ----
  //
  // The operator's own library of jars from direct URLs and GitHub release
  // assets, public or private. Sources hold no secrets (credentials are
  // separate and cross this boundary redacted), so they're returned whole.
  // Fetching happens only here, never on catalog reads: `add` and `refresh`
  // download, verify, and hash a new version; staging/applying a pinned
  // version goes through the normal mods/loadouts verbs as `custom:` entries.
  "customMods.list": {
    input: z.object({}),
    output: z.object({
      sources: z.array(customModSourceSchema),
      credentials: z.array(redactedCustomModCredentialSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Registers a source and fetches its newest file as the first version.
  // Nothing is stored if the fetch or jar verification fails.
  "customMods.add": {
    input: z.object({
      // Blank ⇒ the jar's own name, else the repo/file name.
      name: z.string().trim().max(80).optional(),
      spec: customModSpecSchema,
      credentialId: z.string().max(80).nullable().optional(),
    }),
    output: z.object({
      source: customModSourceSchema,
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Checks a source for a newer file. For GitHub, the newest matching
  // release; for a URL, whatever it serves now. A file whose hash is already
  // a known version adds nothing (`newVersionId` null).
  "customMods.refresh": {
    input: z.object({ id: z.string().min(1).max(80) }),
    output: z.object({
      source: customModSourceSchema,
      newVersionId: z.string().nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Renames a source or re-links its credential (no refetch).
  "customMods.update": {
    input: z.object({
      id: z.string().min(1).max(80),
      name: z.string().trim().min(1).max(80).optional(),
      credentialId: z.string().max(80).nullable().optional(),
    }),
    output: z.object({ source: customModSourceSchema }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Deletes a source and its cached jars. Refused while any loadout or the
  // running config still pins it.
  "customMods.remove": {
    input: z.object({ id: z.string().min(1).max(80) }),
    output: z.object({ removed: z.boolean() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Creates or edits a host-bound token. Empty `token` on edit keeps the
  // stored one. The token is write-only: no verb ever returns it.
  "customMods.saveCredential": {
    input: saveCustomModCredentialInputSchema,
    output: z.object({ credential: redactedCustomModCredentialSchema }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Deletes a credential. Refused while a source uses it.
  "customMods.deleteCredential": {
    input: z.object({ id: z.string().min(1).max(80) }),
    output: z.object({ deleted: z.boolean() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reads Beacon's Bedrock crossplay state. Crossplay is the
  // BEACON_BEDROCK_CROSSPLAY pseudo-key on the active loadout's env; the
  // recreate turns it into Geyser + Floodgate plugin downloads and the
  // container always publishes the Bedrock UDP port.
  "bedrock.get": {
    input: z.object({}),
    output: z.object({
      // On in the active loadout (desired state).
      enabled: z.boolean(),
      // On in the running server (applied snapshot); false mid-apply.
      applied: z.boolean(),
      // The next boot's loader can run Geyser (Paper / Purpur).
      compatible: z.boolean(),
      reason: z.string().nullable(),
      loaderLabel: z.string(),
      // The host Bedrock players dial, when known (MC_PUBLIC_HOST).
      publicHost: z.string().nullable(),
      // Public UDP port (MC_BEDROCK_HOST_PORT) and the in-container port.
      bedrockPort: z.number().int().min(1).max(65535),
      internalPort: z.number().int().min(1).max(65535),
      operationInFlight: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Turns Bedrock crossplay on or off: folds the pseudo-key into the active
  // loadout through the same audited backup + recreate flow as a settings
  // apply. A no-op (already in the requested state) returns
  // `changed: false` with no operation.
  "bedrock.apply": {
    input: z.object({
      enabled: z.boolean(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      changed: z.boolean(),
      operationId: z.string().nullable(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reads Beacon's proximity voice-chat state. Voice is modeled as the
  // `simple-voice-chat` Modrinth project carried in the active loadout's
  // server mods, plus a published UDP port; the matching client mod rides
  // the loadout's client pack (Fabric, even on a Paper server) so every
  // play path installs it. Resolves from the active loadout when one exists,
  // else the live/compose env so a bare server still reports compatibility.
  "voice.get": {
    input: z.object({}),
    output: z.object({
      // Voice is in the active loadout's desired server-mod set.
      enabled: z.boolean(),
      // The running server already has it (applied snapshot) — false while a
      // toggle is mid-apply.
      applied: z.boolean(),
      // Typed Simple Voice Chat server settings carried on the active loadout.
      settings: voiceChatSettingsSchema,
      settingsConfigured: z.boolean(),
      appliedSettings: voiceChatSettingsSchema,
      settingsApplied: z.boolean(),
      // The server loader exposes a plugin/mod surface (vanilla can't).
      compatible: z.boolean(),
      reason: z.string().nullable(),
      loaderId: z.string(),
      loaderLabel: z.string(),
      loaderKind: z.enum(["plugin", "mod", "vanilla", "native"]),
      // The loader players install (a Paper server serves a Fabric pack).
      clientLoader: z.enum(CLIENT_PACK_LOADERS),
      mcVersion: z.string(),
      // The reachable host players' clients dial for voice, when known.
      publicHost: z.string().nullable(),
      // Public UDP port (MC_VOICE_HOST_PORT) and the in-container port.
      voicePort: z.number().int().min(1).max(65535),
      internalPort: z.number().int().min(1).max(65535),
      // An apply (recreate) is already running, so the toggle should wait.
      operationInFlight: z.boolean(),
      // False on a bare beacon never configured — enabling voice materialises
      // the first loadout, so the card can explain that.
      hasActiveLoadout: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Updates the typed Simple Voice Chat settings carried by the active loadout.
  // Beacon still owns the networking keys (`port`, `bind_address`,
  // `voice_host`); these settings map to safe SVC server options and are
  // materialized on the next recreate. If voice is already running this verb
  // enqueues that recreate immediately.
  "voice.configure": {
    input: z.object({
      settings: voiceChatSettingsSchema,
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      changed: z.boolean(),
      operationId: z.string().nullable(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Enables/disables proximity voice by editing the active loadout's desired
  // state — adds/removes the `simple-voice-chat` server mod and the matching
  // client mod (a Fabric pack on a Paper server) — then applies it through
  // the same audited backup + recreate flow as a loadout activation. The
  // recreate writes `voicechat-server.properties`. A no-op (already in the
  // requested state) returns `changed: false` with no operation.
  "voice.apply": {
    input: z.object({
      enabled: z.boolean(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      changed: z.boolean(),
      operationId: z.string().nullable(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Server-side voice health check. Read-only: inspects the running container
  // (state, the `<n>/udp` port binding, recent logs) and the on-disk
  // `voicechat-server.properties`, then returns ordered pass/warn/fail checks
  // that pinpoint where the voice pipeline breaks. The external UDP path
  // (firewall / cloud security group / router) can't be probed from inside the
  // host, so it's reported as a manual verify step, never a fake green check.
  "voice.diagnose": {
    input: z.object({}),
    output: z.object({
      // No check came back `fail`. Warnings/unknowns don't flip this.
      ok: z.boolean(),
      // Voice is meant to be running (in the applied or desired set).
      expected: z.boolean(),
      dockerAvailable: z.boolean(),
      containerRunning: z.boolean(),
      checks: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          status: z.enum(["pass", "warn", "fail", "unknown"]),
          detail: z.string(),
          hint: z.string().nullable(),
        }),
      ),
      // Plain-words summary of what a client actually dials.
      effectiveVoiceHost: z.string(),
      // The `voicechat-server.properties` Beacon found on disk (ground truth).
      config: z.object({
        found: z.boolean(),
        path: z.string().nullable(),
        port: z.string().nullable(),
        bindAddress: z.string().nullable(),
        // "" = present but auto-detect; null = key never written.
        voiceHost: z.string().nullable(),
      }),
      // Verbatim Simple Voice Chat log lines, oldest → newest.
      logLines: z.array(z.string()),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Optional spark profiler integration. Read-only readiness for the
  // Performance page's profiler card. spark's delivery is LOADER-DEPENDENT
  // (the Modrinth `spark` project has only mod-loader builds), so the shape
  // carries how it's sourced:
  //   `delivery`   "modrinth" (a mod loader — Beacon manages a pinned mod in
  //                the loadout), "plugin" (Paper/Purpur/Folia — bundled or a
  //                manual plugin, detected live), "none" (vanilla).
  //   `manageable` Beacon can toggle it via the loadout (mod loaders only).
  //   `bundled`    ships with the server (Paper/Purpur 1.21+) — copy only.
  //   `ready`      spark is usable now: a mod loader's desired loadout carries
  //                it, or the plugin family's live `/spark` answered.
  //   `applied`    (mod loaders) on the running server; mirrors `ready` for the
  //                plugin family.
  //   `serverReachable` the live RCON probe reached the server (plugin family).
  "spark.get": {
    input: z.object({}),
    output: z.object({
      compatible: z.boolean(),
      delivery: z.enum(["modrinth", "plugin", "none"]),
      manageable: z.boolean(),
      bundled: z.boolean(),
      ready: z.boolean(),
      applied: z.boolean(),
      serverReachable: z.boolean(),
      reason: z.string().nullable(),
      loaderId: z.string(),
      loaderLabel: z.string(),
      loaderKind: z.enum(["plugin", "mod", "vanilla", "native"]),
      hasActiveLoadout: z.boolean(),
      operationInFlight: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Runs a short CPU profile via spark over RCON (start → wait → stop) and
  // returns the uploaded report link. Blocks for ~`durationSeconds` while spark
  // samples, so the duration is clamped short server-side; deeper profiles use
  // the in-game `/spark profiler` command. `status` distinguishes the not-ready
  // cases the card explains (spark missing, a vanilla loader, RCON down, or no
  // link in the reply) from a usable `reportUrl`.
  "spark.profile": {
    input: z.object({
      durationSeconds: z.number().int().min(1).max(120).optional(),
    }),
    output: z.object({
      status: z.enum([
        "ok",
        "not-installed",
        "unsupported-loader",
        "unavailable",
        "no-report",
      ]),
      reportUrl: z.string().nullable(),
      durationSeconds: z.number().int().nonnegative(),
      detail: z.string(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Adds/removes spark from the ACTIVE loadout's server mods and applies it
  // through the same audited recreate the editor's "Apply" uses — the loadout
  // stays the source of truth. Only valid on a MOD loader, where spark is a
  // Modrinth mod: it's added PINNED to a build resolved against the loader + MC
  // version (throws if none exists), so the loadout stays verified. On the
  // plugin family / Vanilla the verb refuses (spark isn't on Modrinth there —
  // it's bundled or a manual plugin). A no-op returns `changed: false`.
  "spark.setEnabled": {
    input: z.object({
      enabled: z.boolean(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      changed: z.boolean(),
      operationId: z.string().nullable(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Switches the server loader (Paper ↔ a mod loader ↔ Vanilla). A
  // destructive operation, kept separate from the per-field settings
  // save: it enqueues a `loader.switch` operation that backs up the
  // world, then recreates the container with the new `TYPE`, a cleared
  // + reseeded mod set, and the old loader's version keys removed. The
  // old → new loader pair is recorded on the operation. `targetLoaderId`
  // is a `ServerLoader.id` from @beacon/shared/server-loader; the verb
  // rejects an unknown id or a switch to the loader already running.
  "loader.switch": {
    input: z.object({
      targetLoaderId: z.string().min(1).max(40),
      reason: z.string().max(200).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
      // Opt in to a Bukkit-family → vanilla-family switch onto an existing
      // world (the only unsafe direction). Without it the verb rejects that
      // switch before the backup + recreate, because the world can't load on
      // the new loader. The reverse (vanilla → Bukkit) is a supported
      // conversion and is never blocked.
      allowCrossFormatLoaderSwitch: z.boolean().optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Which Minecraft releases the given loader can run, newest first, so the
  // version pickers can suggest one instead of asking for a number. Defaults
  // to the live loader. `recommended` is the newest release with a stable
  // build; `newer` lists the releases above it and what's wrong with each.
  // Best effort: when a metadata API is unreachable, `releases` is empty or
  // `recommended` is null and the operator types a version as before.
  "loader.versions": {
    input: z.object({ loaderId: z.string().min(1).max(40).optional() }),
    output: z.object({
      loaderLabel: z.string(),
      releases: z.array(z.string()),
      recommended: z.string().nullable(),
      newer: z.array(z.object({ version: z.string(), note: z.string() })),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 60_000, max: 60 },
  },
  // Derives a proposed client pack for a loadout: resolves the loadout's
  // server mods against Modrinth and proposes the ones that run on the
  // client (clientSide != unsupported), each snapshotted as a downloadable
  // `ClientModEntry`. The editor merges this proposal with the operator's
  // saved choices. `supported: false` means the loadout's loader has no
  // client equivalent (Paper/Vanilla) — players just connect, no pack.
  "loadout.deriveClientPack": {
    input: z.object({ loadoutId: z.string().min(1).max(64) }),
    output: z.discriminatedUnion("supported", [
      z.object({ supported: z.literal(false) }),
      z.object({
        supported: z.literal(true),
        loader: z.enum(CLIENT_PACK_LOADERS),
        mcVersion: z.string(),
        proposed: z.array(proposedClientModSchema),
      }),
    ]),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Searches Modrinth for client-side mods compatible with the given
  // loader + Minecraft version. Distinct from `mods.search`,
  // which filters to server-runnable Paper plugins; this filters to
  // client-side mods, for staging client-only extras (shaders, minimaps).
  "clientMods.search": {
    input: z.object({
      // Which registered provider to search. Omitted ⇒ Modrinth.
      provider: playerModProviderIdSchema.optional(),
      query: z.string().min(1).max(120),
      limit: z.number().int().min(1).max(50).optional(),
      loader: z.enum(CLIENT_PACK_LOADERS).optional(),
      mcVersion: z.string().max(40).optional(),
      sort: providerSearchSortSchema.optional(),
      categories: z.array(z.string()).optional(),
      // Drop the client_side facet so server-only mods surface too — the "Show
      // all" override for the client pack (e.g. to add a loader-required library
      // the client search would otherwise hide).
      includeAllSides: z.boolean().optional(),
    }),
    output: z.object({
      hits: z.array(providerProjectSchema),
      total: z.number().int().nonnegative(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Returns one Modrinth project plus its versions filtered to the given
  // client loader. UI uses this to resolve a mod's downloadable file
  // (URL + hashes) when an admin stages a client-only extra.
  "clientMods.getProject": {
    input: z.object({
      // Which registered provider owns `idOrSlug`. Omitted ⇒ Modrinth.
      provider: playerModProviderIdSchema.optional(),
      idOrSlug: z.string().min(1).max(120),
      loader: z.enum(CLIENT_PACK_LOADERS).optional(),
    }),
    output: z.object({
      project: providerProjectSchema,
      versions: z.array(providerVersionSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Resolves the required-dependency closure of a client-pack selection against
  // the client loader + Minecraft version. The mirror of `mods.resolveSelection`
  // for the client side: it returns every required dependency a staged mod pulls
  // in that isn't yet in the pack, so the editor can stage it. This INCLUDES
  // loader-required libraries with no client function (e.g. Lithostitched, which
  // Tectonic's NeoForge build hard-requires) — leaving them out is exactly what
  // makes a pack fail to launch with "missing <dependency>".
  "clientMods.resolveDependencies": {
    input: z.object({
      modsEnv: z.string().max(8192),
      loader: z.enum(CLIENT_PACK_LOADERS),
      mcVersion: z.string().min(1).max(40),
    }),
    output: z.object({
      // Required dependencies not yet in the selection, each snapshotted as a
      // downloadable `ClientModEntry` ready to stage.
      dependencies: z.array(proposedClientModSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Returns the admin-managed Vantage renderer config persisted in
  // sqlite. Read-only: admins write via `map.applyConfig`. Existing installs
  // inherit VANTAGE_VERSION until the first explicit version preference is
  // saved from the admin map panel.
  "map.getConfig": {
    input: z.object({}),
    output: z.object({
      // How the map serves: "live" runs the continuous `vantage server`
      // sidecar (tiles bake on demand, world changes stream to the viewer);
      // "scheduled" runs classic batch render passes over the whole explored
      // world. Both produce the low-res overview pyramid for far zoom-outs.
      mapMode: z.enum(["live", "scheduled"]),
      // Which dimensions the map covers: "all" adds the nether and the end
      // wherever the save has them, "overworld" keeps the map to one.
      mapDimensions: z.enum(["all", "overworld"]),
      // Whether the online players' live positions are published to the map.
      mapLivePlayers: z.boolean(),
      // Whether third-party Vantage clients may connect to this beacon's map
      // protocol directly with a per-player token.
      mapDesktopClients: z.boolean(),
      // The nether's roof cut in world Y; null renders its full column.
      netherCeiling: z.number().int().nullable(),
      renderThreadCount: z.number().int(),
      // Hard cap for concurrent native tile working sets. Unlike Vantage's
      // host-RAM-derived default, this leaves room for Minecraft and Beacon.
      vantageMemoryMiB: z.number().int(),
      renderIntervalSeconds: z.number().int(),
      // Live-mode world change scan cadence, in seconds.
      vantageScanIntervalSeconds: z.number().int(),
      // Whether the overworld spends idle bake capacity warming nearby tiles.
      vantagePrebake: z.boolean(),
      flushBeforeRender: z.boolean(),
      renderCaves: z.boolean(),
      ambientLight: z.number(),
      defaultFlatView: z.boolean(),
      defaultResolution: z.number(),
      vantageTileChunks: z.number().int(),
      vantageRadiusChunks: z.number().int(),
      vantageLightQuality: z.enum(["flat", "smooth"]),
      vantageBiomeBlend: z.boolean(),
      vantageCaveY: z.number().int().nullable(),
      vantageGzipLevel: z.number().int(),
      vantageVersion: z.string().regex(VANTAGE_VERSION_PATTERN),
      vantageInstalledVersion: z.string(),
      vantageCustomBinary: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Persists the Vantage renderer config and restarts the embedded CLI
  // subprocess so the change takes effect within seconds. `reloaded:
  // false` means the value was persisted but the live subprocess didn't
  // restart cleanly (not running yet, or the restart errored) — the
  // value still applies on the next admin-rpc boot.
  "map.applyConfig": {
    input: z.object({
      mapMode: z.enum(["live", "scheduled"]),
      mapDimensions: z.enum(["all", "overworld"]),
      mapLivePlayers: z.boolean(),
      mapDesktopClients: z.boolean(),
      netherCeiling: z.number().int().min(0).max(255).nullable(),
      renderThreadCount: z.number().int().min(1).max(6),
      vantageMemoryMiB: z.number().int().min(64).max(8192),
      renderIntervalSeconds: z.number().int().min(15).max(3600),
      vantageScanIntervalSeconds: z.number().int().min(1).max(300),
      vantagePrebake: z.boolean(),
      flushBeforeRender: z.boolean(),
      renderCaves: z.boolean(),
      ambientLight: z.number().min(0).max(1),
      defaultFlatView: z.boolean(),
      defaultResolution: z.number(),
      vantageTileChunks: z.number().int().min(1).max(32),
      vantageRadiusChunks: z.number().int().min(0).max(1_000_000),
      vantageLightQuality: z.enum(["flat", "smooth"]),
      vantageBiomeBlend: z.boolean(),
      vantageCaveY: z.number().int().min(-2048).max(2048).nullable(),
      vantageGzipLevel: z.number().int().min(1).max(12),
      vantageVersion: z.string().regex(VANTAGE_VERSION_PATTERN),
    }),
    output: z.object({
      mapMode: z.enum(["live", "scheduled"]),
      mapDimensions: z.enum(["all", "overworld"]),
      mapLivePlayers: z.boolean(),
      mapDesktopClients: z.boolean(),
      netherCeiling: z.number().int().nullable(),
      renderThreadCount: z.number().int(),
      vantageMemoryMiB: z.number().int(),
      renderIntervalSeconds: z.number().int(),
      vantageScanIntervalSeconds: z.number().int(),
      vantagePrebake: z.boolean(),
      flushBeforeRender: z.boolean(),
      renderCaves: z.boolean(),
      ambientLight: z.number(),
      defaultFlatView: z.boolean(),
      defaultResolution: z.number(),
      vantageTileChunks: z.number().int(),
      vantageRadiusChunks: z.number().int(),
      vantageLightQuality: z.enum(["flat", "smooth"]),
      vantageBiomeBlend: z.boolean(),
      vantageCaveY: z.number().int().nullable(),
      vantageGzipLevel: z.number().int(),
      vantageVersion: z.string().regex(VANTAGE_VERSION_PATTERN),
      vantageInstalledVersion: z.string(),
      vantageCustomBinary: z.boolean(),
      reloaded: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Snapshot of the embedded Vantage renderer's runtime state. Drives
  // the /map status surfaces: tells the user whether the world is
  // streaming or rendering, whether the renderer is idle/healthy, or
  // whether something needs attention (MC version Vantage doesn't
  // support, sidecar/pass crashed, resources not yet downloaded).
  // Read-mostly: re-fetched on `/map` open and every ~5s while the
  // page is focused.
  "map.status": {
    input: z.object({}),
    output: z.object({
      // High-level renderer state the UI branches on. `binary-missing`
      // means the Vantage generator binary isn't installed in this
      // admin-rpc image (and couldn't be fetched).
      state: z.enum([
        "disabled",
        "initializing",
        "rendering",
        "ready",
        "world-load-failed",
        "missing-resources",
        "binary-missing",
        "crashed",
      ]),
      // The serving mode the supervisor is actually running: "live" when the
      // continuous sidecar streams the world, "scheduled" for batch passes
      // (including the automatic fallback when the installed Vantage predates
      // the server data plane). The /map page picks its manifest URL by this.
      mode: z.enum(["live", "scheduled"]),
      // The pinned renderer version embedded in this admin-rpc image
      // (Vantage CLI version, or the Vantage build when active).
      version: z.string(),
      // Last process exit code if the JVM has exited; null while running.
      lastExitCode: z.number().int().nullable(),
      // Map IDs the renderer is configured for (overworld + sibling dimensions).
      mapIds: z.array(z.string()),
      // The last actionable line scraped from Vantage's stderr/stdout —
      // surfaced in the banner so operators can act on it. May be empty
      // when state is healthy.
      lastMessage: z.string(),
      // Epoch ms the state was last refreshed by the supervisor. UI
      // shows a "stale" hint if this is too old.
      updatedAt: z.number().int(),
      // Current Vantage task progress, parsed from Vantage CLI's own
      // status line (`<task>: <percent>% (ETA: <duration>)`). This is
      // task-level progress, not an invented whole-pass percentage.
      renderProgress: z
        .object({
          task: z.string(),
          percent: z.number().min(0).max(100),
          eta: z.string().nullable(),
          updatedAt: z.number().int(),
        })
        .nullable(),
      // Epoch ms of the last successful render pass, or null if none has
      // completed since boot. UI shows "updated N min ago".
      lastRenderedAt: z.number().int().nullable(),
      // Epoch ms of the currently running render pass, or null when idle.
      renderStartedAt: z.number().int().nullable(),
      // Duration of the most recent successful render pass.
      lastRenderDurationMs: z.number().int().nullable(),
    }),
    // Any logged-in user gets to see the banner on /map. Renderer
    // state isn't admin-secret info, and an approved player who hits
    // a "Vantage doesn't support this MC version" state benefits from
    // the same context an admin would see.
    allowedRoles: ROLES_ALL,
  },
  // Connection material for web's session-gated live-map proxy: one entry per
  // dimension the map is serving, each with the sidecar port on the admin-rpc
  // container and the per-boot internal bearer web must attach after
  // validating the player's session. Protocol v1 streams one dimension per
  // process, so "the nether" is a second sidecar on a second port with its
  // own token, not a parameter on the first. Tokens are minted fresh each
  // time the supervisor (re)starts a sidecar and never reach the browser —
  // web holds them server-side only. `enabled: false` (no dimensions) means
  // nothing is streaming: scheduled mode, still starting, or crashed.
  "map.liveAccess": {
    input: z.object({}),
    output: z.object({
      enabled: z.boolean(),
      // Opaque world id on the sidecar. Protocol v1 exposes `default`.
      worldId: z.string(),
      dimensions: z.array(
        z.object({
          // Vantage's render/world-index key: "overworld", "the_nether",
          // "the_end". Web routes `/map-app/live/<world>/<slug>/…` on it.
          slug: z.string(),
          id: z.string(),
          label: z.string(),
          kind: z.enum(["overworld", "nether", "end"]),
          port: z.number().int(),
          token: z.string(),
        }),
      ),
    }),
    // Same audience as `map.status`: the web server calls this on behalf of
    // any signed-in session before proxying tile requests. The response
    // never leaves the web server process.
    allowedRoles: ROLES_ALL,
  },
  // Pushes a web-authored chat message into Minecraft via RCON `tellraw`.
  // Chosen over `/say` because Paper logs `[Rcon]` broadcasts back into
  // `latest.log`: the chat ingester would then double-insert the message.
  // `tellraw` is silent in the log.
  // Lists every world the beacon knows about: on-disk worlds (folders under
  // DATA_DIR with a level.dat), plus staged worlds (admin-created via the
  // form but not yet activated). The active world is whichever LEVEL the
  // managed-env resolves to. `dimensions` reflects sibling Paper folders
  // (`<name>_nether`, `<name>_the_end`) and is empty for staged worlds that
  // haven't generated yet.
  "worlds.list": {
    input: z.object({}),
    output: z.object({
      activeName: z.string(),
      dataDir: z.string().nullable(),
      worlds: z.array(
        z.object({
          name: z.string(),
          active: z.boolean(),
          // "ondisk" — folder exists, optionally has staged metadata.
          // "staged" — declared via the create form, not yet generated.
          status: z.enum(["ondisk", "staged"]),
          dimensions: z.array(z.enum(["overworld", "nether", "end"])),
          sizeBytes: z.number().int().nonnegative().nullable(),
          lastModifiedMs: z.number().int().nonnegative().nullable(),
          staged: z
            .object({
              seed: z.string().nullable(),
              levelType: z.enum(WORLD_LEVEL_TYPES),
              hardcore: z.boolean(),
              generateStructures: z.boolean(),
              generatorSettings: z.string(),
              createdAt: z.number().int(),
              createdByUserId: z.string().nullable(),
            })
            .nullable(),
          metadata: worldMetadataViewSchema,
        }),
      ),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Sets (or clears) a world's description and custom fields. Empty
  // description + empty fields removes the entry entirely so the stored
  // map doesn't accrete blank rows.
  "worlds.metadata.set": {
    input: z.object({
      name: z.string().max(48),
      description: worldMetadataInputSchema.shape.description,
      fields: worldMetadataInputSchema.shape.fields,
    }),
    output: z.object({
      metadata: worldMetadataViewSchema,
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Stages a new world: records seed/type/gamemode/difficulty without
  // touching the disk or the container. The world isn't generated until
  // `worlds.activate` swaps `LEVEL` and recreates: first boot of the new
  // container is what actually creates the folder.
  "worlds.create": {
    input: z.object({
      name: z
        .string()
        .regex(STAGED_WORLD_NAME_PATTERN, "lowercase letters, digits, _, -")
        .max(48),
      seed: z.string().max(64).optional(),
      levelType: z.enum(WORLD_LEVEL_TYPES),
      hardcore: z.boolean().optional(),
      generateStructures: z.boolean().optional(),
      generatorSettings: z.string().max(2048).optional(),
      // Optional admin-curated details saved alongside the staged
      // entry: same shape as worlds.metadata.set, just folded into the
      // create step so admins can describe a world in one flow.
      description: worldMetadataInputSchema.shape.description.optional(),
      fields: worldMetadataInputSchema.shape.fields.optional(),
    }),
    output: z.object({
      name: z.string(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Switches the active world by setting `LEVEL` (and, for a staged world,
  // SEED/LEVEL_TYPE/MODE/DIFFICULTY) as managed-env overrides, snapshotting
  // the current world first, then recreating the container. The operation
  // streams its phases; the UI navigates to the operation detail page.
  "worlds.activate": {
    input: z.object({
      name: z.string().max(48),
      reason: z.string().max(200).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Renames a world. Refused for the active world (would desync `LEVEL`
  // from the on-disk folder mid-flight). Renames every dimension folder
  // (`<name>_nether`, `<name>_the_end`) and updates any staged metadata.
  "worlds.rename": {
    input: z.object({
      from: z.string().max(48),
      to: z
        .string()
        .regex(STAGED_WORLD_NAME_PATTERN, "lowercase letters, digits, _, -")
        .max(48),
    }),
    output: z.object({ renamed: z.boolean() }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Deletes a world's on-disk folders and removes any staged metadata.
  // Refused for the active world: the admin must activate a different
  // world first. Uses a stage-then-rm pattern so a crash mid-delete
  // leaves a clean `.deleting.<ts>` trail rather than half a world.
  "worlds.delete": {
    input: z.object({
      name: z.string().max(48),
    }),
    output: z.object({ deleted: z.boolean() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 10 },
  },
  // Lists every saved loadout plus the id of the most recently
  // activated one (or null if none). `current` is the live state
  // (managed env / mods env / world name) so the UI can render drift
  // badges without another round-trip.
  "loadouts.list": {
    input: z.object({}),
    output: z.object({
      activeLoadoutId: z.string().nullable(),
      current: z.object({
        managedEnv: z.record(z.string(), z.string()),
        // The live container's resolved env, for out-of-band drift detection
        // against the last-applied cache. Empty when the inspect failed —
        // mirrored by `containerAvailable` so the UI can stay quiet rather
        // than reporting drift it can't verify.
        liveEnv: z.record(z.string(), z.string()),
        containerAvailable: z.boolean(),
        modsEnv: z.string(),
        worldName: z.string(),
        // The last-applied per-mod config snapshot, so drift against the
        // declared loadout's modConfig surfaces in the same apply gate as
        // env/world/mods (these files are written only on recreate).
        appliedModConfig: loadoutModConfigSchema,
        // Where data/server.properties disagrees with the declared env —
        // the file is a third state layer itzg only rewrites for SET env
        // keys, so out-of-band edits (or pre-ledger leftovers) hide there.
        // Empty when the file can't be read.
        propertiesDrift: z.array(
          z.object({
            envKey: z.string(),
            property: z.string(),
            declared: z.string(),
            file: z.string(),
          }),
        ),
      }),
      loadouts: z.array(loadoutWireSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Creates or replaces a loadout. Absent `id` creates; present `id`
  // updates the matching row. Validates env via validateEnvOverrides
  // and rejects LEVEL/MODRINTH_PROJECTS in the env map (those live on
  // the loadout's own worldName/modsEnv fields). The client-pack fields
  // are optional: omitted means "leave the saved pack unchanged" (the
  // service carries it forward), so non-client saves never wipe it.
  "loadouts.save": {
    input: z.object({
      id: z.string().min(1).max(64).optional(),
      name: z.string().min(1).max(80),
      description: z.string().max(500).nullable(),
      worldName: z.string().min(1).max(48),
      env: z.record(z.string(), z.string()),
      modsEnv: z.string().max(4000),
      // Per-mod config. Optional like the client-pack fields: omitted means
      // "leave the saved config unchanged" (the service carries it forward).
      modConfig: z.array(modConfigFileSchema).max(200).optional(),
      clientMods: z.array(clientModEntrySchema).max(100).optional(),
      clientLoader: z.enum(CLIENT_PACK_LOADERS).or(z.literal("")).optional(),
      clientLoaderVersion: z.string().max(40).optional(),
      shared: z.boolean().optional(),
      clientPackName: z.string().max(80).nullable().optional(),
      clientPackSummary: z.string().max(300).nullable().optional(),
    }),
    output: z.object({
      loadout: loadoutWireSchema,
      // Apply-time problems worth knowing at save time (e.g. the active
      // loadout now pins a VERSION its own Apply would block as an unsafe
      // downgrade). The save succeeded; these are heads-ups, not errors.
      warnings: z.array(z.string()),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Snapshots the current live state (managed env + mods + LEVEL) into
  // a fresh loadout. Convenience for "save the world I have configured
  // right now as something I can swap back to".
  "loadouts.saveCurrent": {
    input: z.object({
      name: z.string().min(1).max(80),
      description: z.string().max(500).nullable(),
    }),
    output: z.object({ loadout: loadoutWireSchema }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Duplicates a saved loadout under a new name. The copy gets a fresh
  // id and the caller as `createdByUserId`; everything else is carried
  // forward verbatim.
  "loadouts.copy": {
    input: z.object({
      id: z.string().min(1).max(64),
      newName: z.string().min(1).max(80),
    }),
    output: z.object({ loadout: loadoutWireSchema }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Deletes a saved loadout. If it was the active one, the active
  // pointer is cleared too (the live container is unaffected).
  "loadouts.delete": {
    input: z.object({ id: z.string().min(1).max(64) }),
    output: z.object({ deleted: z.boolean() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 5 * 60_000, max: 30 },
  },
  // Activates a saved loadout: backs up, then recreates the container
  // with the loadout's merged env (LEVEL + MODRINTH_PROJECTS +
  // curated managed-env subset). Same operation envelope as
  // worlds.activate + mods.apply, one auditable row.
  "loadouts.activate": {
    input: z.object({
      id: z.string().min(1).max(64),
      reason: z.string().max(200).optional(),
      delaySeconds: z.number().int().min(0).max(1800).optional(),
      warningMessage: z.string().max(200).optional(),
    }),
    output: z.object({
      operationId: z.string(),
      alreadyRunning: z.boolean(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "chat.bridgeSay": {
    input: z.object({
      body: z.string().min(1).max(CHAT_BODY_MAX),
      authorDisplayName: displayNameSchema,
      authorMcUsername: optionalMcUsername,
    }),
    output: z.object({
      bridged: z.boolean(),
      // `unavailable` (RCON down), `internal` (unexpected error). Absent on
      // success. Rate limiting lives in `web` so it doesn't appear here.
      reason: z.enum(["unavailable", "internal"]).optional(),
    }),
    allowedRoles: ROLES_ALL,
  },
  "chat.announcer.get": {
    input: z.object({}),
    output: chatAnnouncerConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "chat.announcer.set": {
    input: chatAnnouncerConfigSchema,
    output: chatAnnouncerConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // In-game chat command system. The dispatcher (admin-rpc) consumes this
  // config + the custom-command list; these verbs are the admin editor. All
  // admin-only: a custom command can run a server command as the console, so
  // authoring one is a privileged, audited operation.
  "game.commands.get": {
    input: z.object({}),
    output: z.object({
      config: gameCommandConfigSchema,
      builtins: z.array(gameCommandDescriptorSchema),
      custom: z.array(customCommandSchema),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "game.config.set": {
    input: gameCommandConfigSchema,
    output: gameCommandConfigSchema,
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "game.commands.upsert": {
    input: customCommandSchema,
    output: z.object({ custom: z.array(customCommandSchema) }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "game.commands.delete": {
    input: z.object({ name: z.string().min(1) }),
    output: z.object({ custom: z.array(customCommandSchema) }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // The world's game rules, read from and written to the running server. They
  // aren't container env, so a change applies at once with no restart. `rules`
  // holds only what this server knows; ids are `GameRule.id`s from
  // @beacon/shared/game-rules and values are "true" / "false" / an integer.
  // `unavailable` says why nothing could be read (server offline, or a runtime
  // whose console doesn't answer).
  "game.rules.get": {
    input: z.object({}),
    output: z.object({
      unavailable: z.enum(["offline", "unsupported"]).nullable(),
      rules: z.array(z.object({ id: z.string(), value: z.string() })),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  "game.rules.set": {
    input: z.object({
      id: z.string().refine((id) => getGameRule(id) !== undefined, "unknown game rule"),
      value: z.string().max(16),
    }),
    output: z.object({ id: z.string(), value: z.string() }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 60_000, max: 120 },
  },
  // Runs one arbitrary command on the Minecraft server over RCON and returns
  // its reply. This is the single most powerful verb in the contract — a true
  // server console — so it is admin-only, re-checked against the DB at the
  // boundary, rate-limited, and (like every verb) audited with the full command
  // text in `audit_log`. RCON is confined to the Minecraft command interface:
  // it cannot reach the Docker socket or host, so even this does not widen the
  // two-process security boundary beyond "operate the MC server".
  //
  // The command and its reply are also appended to `console_log` (attributed to
  // the caller) so every operator watching the live console sees who ran what.
  // `unavailable` is the clean "server is offline" path (no 500); `seq` is the
  // console-feed cursor of the last row written so the UI can resume its stream.
  "console.execute": {
    input: z.object({
      command: z.string().min(1).max(CONSOLE_COMMAND_MAX),
    }),
    output: z.object({
      reply: z.string(),
      unavailable: z.boolean(),
      seq: z.number().int(),
      executedAt: z.number().int(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 60_000, max: 60 },
  },
  // Read-only metadata that powers the console's autocomplete. Returns the live
  // command vocabulary harvested from the server over RCON (`/help`, paginated)
  // — which includes plugin/mod commands, the "even for mods" part — plus the
  // current player roster (for target args) and the active version/loader.
  // The harvest is cached in admin-rpc so polling many tabs never re-hits the
  // server; `consoleAvailable: false` means the live bits are best-effort/stale and
  // the client should lean on its static catalog. Cannot mutate anything.
  "console.catalog": {
    input: z.object({}),
    output: z.object({
      version: z.string().nullable(),
      loaderId: z.string(),
      loaderKind: z.string(),
      serverCommands: z.array(z.string()),
      onlinePlayers: z.array(z.string()),
      recentPlayers: z.array(z.string()),
      consoleAvailable: z.boolean(),
      harvestedAt: z.number().int().nullable(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
    rateLimit: { windowMs: 60_000, max: 120 },
  },
  // Triggers one coalesced run of the self-healing operator reconciler, which
  // converges the server's op list (`ops.json`, via RCON op/deop) to the set of
  // intended operators — approved admins with a verified Minecraft identity who
  // haven't opted out. Convergent and caller-input-free; admin-only because op
  // state is sensitive. The web app calls this after promote/demote/approve and
  // after an admin toggles their in-game op opt-out.
  "ops.reconcile": {
    input: z.object({}),
    output: z.object({
      // False when RCON was unreachable: no changes made, will retry next tick.
      serverReachable: z.boolean(),
      intended: z.number().int(),
      opped: z.number().int(),
      added: z.number().int(),
      removed: z.number().int(),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
  // Reads the running server's current operator list from `ops.json` for the
  // admin People page, so admins can see drift between intended operators and
  // what the server actually grants. `available: false` means the data dir
  // isn't mounted or the file couldn't be read.
  "ops.list": {
    input: z.object({}),
    output: z.object({
      available: z.boolean(),
      ops: z.array(
        z.object({
          name: z.string(),
          uuid: z.string().nullable(),
          level: z.number().int(),
        }),
      ),
    }),
    allowedRoles: ROLES_ADMIN_ONLY,
  },
} as const;

export type VerbName = keyof typeof verbs;
export type VerbInput<V extends VerbName> = z.infer<(typeof verbs)[V]["input"]>;
export type VerbOutput<V extends VerbName> = z.infer<
  (typeof verbs)[V]["output"]
>;

export function isVerbName(value: string): value is VerbName {
  return value in verbs;
}
