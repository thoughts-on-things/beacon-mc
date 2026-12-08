// Self-healing allowlist reconciler.
//
// The Minecraft server's whitelist is a *projection* of the DB: every approved
// user_profile with a verified Minecraft login should be on the server, and nothing
// else should be. Operators never sync by hand — they approve/invite/revoke in
// the web app and this reconciler converges the running server to match,
// healing transient failures (server down, Mojang unreachable) on the next
// tick.
//
// It is the sole writer of the reconciler-owned columns on user_profile
// (mc_sync_status / mc_sync_detail / mc_sync_checked_at). The web app may only
// ever reset mc_sync_status to "pending" after Minecraft sign-in — it never asserts
// "synced" or "invalid", because only this code has confirmed the server's
// actual state.
//
// Honest state, never a false positive:
//   - If the server is unreachable, we change nothing and retry next tick.
//   - "synced" is written only when the name is confirmed present on the
//     server allowlist.
//   - "invalid" is written only when Mojang authoritatively has no such
//     account (online-mode only); we then stop hammering Mojang for it until a
//     backoff window elapses or the name changes.
//   - Everything else stays "pending" and silently retries.
//
// Bedrock players (Geyser + Floodgate crossplay) have no Mojang account, so
// vanilla `whitelist add <name>` can't resolve them. They are added by their
// Floodgate UUID with `fwhitelist add <uuid>` and never checked against
// Mojang. Floodgate stores such an entry under the placeholder name "unknown"
// until the player joins, so Bedrock entries are confirmed and removed by UUID,
// read from whitelist.json (falling back to the Floodgate name when the file
// can't be read).
//
// Scope caveat: this reconciles names. It cannot see UUID-level staleness in
// Paper's in-memory profile cache — a name can be correctly on the allowlist
// yet still be denied if Paper cached a failed lookup during a Mojang outage.
// Clearing that requires a server restart (which the lifecycle handlers do).

import { eq } from "drizzle-orm";
import { scheduledJobs, userProfile } from "@beacon/shared/db";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import {
  COMMAND_SAFE_PLAYER_NAME_RE,
  resolveMcIdentity,
  type McIdentityResult,
} from "@thoughts-on-things/beacon-minecraft/mc-identity";
import {
  FLOODGATE_USERNAME_PREFIX,
  isFloodgateUuid,
} from "@beacon/shared/bedrock-crossplay";
import type { DB } from "../db/client.js";
import {
  converged,
  gameServer,
  ServerUnavailableError,
  type ChangeOutcome,
  type ServerConnection,
} from "./server/index.js";
import { createFloodgateAllowlist, type FloodgateAllowlist } from "./server/floodgate.js";
import { isUnknownCommandReply } from "./server/vanilla-control.js";
import { normalizeUuid } from "./ops-file.js";
import { readServerWhitelist, type WhitelistEntry } from "./whitelist-file.js";
import { isSmartSleepActive } from "./smart-sleep.js";

const RECONCILE_JOB = "allowlist_reconcile";
// Steady-state cadence. Friends-and-family scale: a couple of minutes is plenty
// to feel instant in practice, and event-driven triggers (approve, rename,
// server boot) make the common cases immediate anyway.
const TICK_MS = 2 * 60 * 1000;
// A short post-boot tick so a server that came up with stale state converges
// promptly rather than waiting a full interval.
const BOOT_TICK_MS = 10 * 1000;
// Don't re-query Mojang for a name we already judged invalid more often than
// this. A genuinely dead name (typo) shouldn't generate a Mojang request every
// tick forever; renaming clears it to "pending" and forces an immediate
// re-check regardless.
const INVALID_RECHECK_MS = 60 * 60 * 1000;

export type ReconcileSummary = {
  // False when the server was unreachable: we made no changes and will retry.
  serverReachable: boolean;
  approved: number;
  synced: number;
  added: number;
  removed: number;
  invalid: number;
  pending: number;
};

const EMPTY_UNREACHABLE: ReconcileSummary = {
  serverReachable: false,
  approved: 0,
  synced: 0,
  added: 0,
  removed: 0,
  invalid: 0,
  pending: 0,
};

export type ReconcilerDeps = {
  db: DB;
  // The server to converge. Defaults to the live connection.
  server?: ServerConnection;
  // Mojang resolver, injectable for tests.
  resolveIdentity?: (username: string) => Promise<McIdentityResult>;
  // Whether the server enforces Mojang auth. In offline mode any syntactically
  // valid name is joinable, so we never flag names invalid.
  isOnlineMode?: () => boolean;
  // whitelist.json entries, or null when unreadable. Injectable for tests.
  readWhitelist?: () => WhitelistEntry[] | null;
  now?: () => Date;
  log?: (level: "info" | "warn" | "error", message: string) => void;
};

type ResolvedDeps = Required<Omit<ReconcilerDeps, "server">> & {
  allowlist: ServerConnection["control"]["allowlist"];
  floodgate: FloodgateAllowlist;
};

function resolveDeps(deps: ReconcilerDeps): ResolvedDeps {
  const server = deps.server ?? gameServer();
  return {
    db: deps.db,
    allowlist: server.control.allowlist,
    floodgate: createFloodgateAllowlist(server.console.run),
    resolveIdentity:
      deps.resolveIdentity ?? ((u: string) => resolveMcIdentity(u)),
    isOnlineMode: deps.isOnlineMode ?? (() => readOnlineMode(deps.db)),
    readWhitelist: deps.readWhitelist ?? (() => readServerWhitelist()),
    now: deps.now ?? (() => new Date()),
    log: deps.log ?? defaultLog,
  };
}

function defaultLog(level: "info" | "warn" | "error", message: string): void {
  const line = `[allowlist-reconciler] ${message}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

// Default-to-online: the stock compose pins ONLINE_MODE=TRUE and only an
// explicit managed override of FALSE flips it. Being wrong toward "online"
// only ever means we double-check a name against Mojang, never that we wrongly
// flag a valid offline name as invalid.
function readOnlineMode(db: DB): boolean {
  const env = getManagedEnv(db);
  const raw = env.ONLINE_MODE;
  if (raw == null) return true;
  return raw.trim().toUpperCase() !== "FALSE";
}

type ProfileRow = {
  userId: string;
  mcUsername: string | null;
  mcUuid: string | null;
  mcEdition: string;
  status: string;
  mcSyncStatus: string;
  mcSyncCheckedAt: Date | null;
};

// One reconciliation pass. Exported for tests. Mutates user_profile sync
// columns and the running server allowlist; never touches status or identity.
export async function reconcileAllowlistOnce(
  deps: ReconcilerDeps,
): Promise<ReconcileSummary> {
  const { db, allowlist, floodgate, resolveIdentity, isOnlineMode, readWhitelist, now, log } =
    resolveDeps(deps);

  // 1. Read the live server allowlist. If the server is down, do nothing and
  //    leave every row as-is for the next tick.
  let serverNames: string[];
  try {
    serverNames = await allowlist.list();
  } catch (err) {
    if (err instanceof ServerUnavailableError) {
      log("info", "server unreachable; deferring reconcile to next tick");
      return EMPTY_UNREACHABLE;
    }
    throw err;
  }
  const serverExtras = new Map<string, string>(
    serverNames.map((n) => [n.toLowerCase(), n]),
  );

  // Floodgate (Bedrock) entries on the server by normalized UUID, or null when
  // whitelist.json is unreadable. Their names ("unknown" or ".Gamertag") are
  // handled by UUID, so they leave the name-based extras unless a Java entry
  // shares the name. Approved rows consume their entry; what's left is removed.
  const fileEntries = readWhitelist();
  let floodgateOnServer: Map<string, string> | null = null;
  if (fileEntries) {
    floodgateOnServer = new Map();
    const javaNames = new Set(
      fileEntries
        .filter((e) => !isFloodgateUuid(e.uuid))
        .map((e) => e.name.toLowerCase()),
    );
    for (const entry of fileEntries) {
      if (!isFloodgateUuid(entry.uuid)) continue;
      floodgateOnServer.set(normalizeUuid(entry.uuid), entry.uuid.toLowerCase());
      const lower = entry.name.toLowerCase();
      if (!javaNames.has(lower)) serverExtras.delete(lower);
    }
  }

  // 2. Desired set: approved profiles with a verified Minecraft login.
  const rows = db
    .select({
      userId: userProfile.userId,
      mcUsername: userProfile.mcUsername,
      mcUuid: userProfile.mcUuid,
      mcEdition: userProfile.mcEdition,
      status: userProfile.status,
      mcSyncStatus: userProfile.mcSyncStatus,
      mcSyncCheckedAt: userProfile.mcSyncCheckedAt,
    })
    .from(userProfile)
    .all() as ProfileRow[];
  const approved = rows.filter(
    (r) => r.status === "approved" && !!r.mcUsername && !!r.mcUuid,
  );
  // Every Bedrock profile by in-game name, approved or not, so a revoked
  // Bedrock player's server entry can be removed by UUID.
  const bedrockByLower = new Map(
    rows
      .filter((r) => r.mcEdition === "bedrock" && !!r.mcUsername && !!r.mcUuid)
      .map((r) => [(r.mcUsername as string).toLowerCase(), r]),
  );
  const legacyApprovedByLower = new Map(
    rows
      .filter((r) => r.status === "approved" && !!r.mcUsername && !r.mcUuid)
      .map((r) => [(r.mcUsername as string).toLowerCase(), r]),
  );

  const online = isOnlineMode();
  const summary: ReconcileSummary = {
    serverReachable: true,
    approved: approved.length,
    synced: 0,
    added: 0,
    removed: 0,
    invalid: 0,
    pending: 0,
  };

  // 3. Converge each approved profile toward "on the server".
  for (const row of approved) {
    const name = row.mcUsername as string;
    const lower = name.toLowerCase();

    if (row.mcEdition === "bedrock") {
      await reconcileBedrockRow(row, name, serverExtras, floodgateOnServer, summary, {
        db,
        floodgate,
        now,
        log,
      });
      continue;
    }

    // A Java name must be a real Java name. It was validated when the profile
    // was written; a malformed row is flagged here rather than sent to the
    // server (whose control layer would refuse it anyway).
    if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) {
      summary.invalid++;
      recordState(db, row.userId, "invalid", "Invalid Minecraft username", now());
      continue;
    }

    if (serverExtras.has(lower)) {
      // Already on the server — confirmed synced. Consume it so it isn't
      // treated as an extra to remove.
      serverExtras.delete(lower);
      summary.synced++;
      if (row.mcSyncStatus !== "synced") {
        recordState(db, row.userId, "synced", null, now());
      }
      continue;
    }

    // Not on the server yet. In online mode, classify the name first so we
    // don't keep trying to add an account that doesn't exist.
    if (online) {
      if (
        row.mcSyncStatus === "invalid" &&
        isRecent(row.mcSyncCheckedAt, INVALID_RECHECK_MS, now())
      ) {
        // Backoff: already judged invalid recently, don't re-hit Mojang.
        summary.invalid++;
        continue;
      }
      const identity = await resolveIdentity(name);
      if (identity.status === "unknown") {
        summary.invalid++;
        recordState(
          db,
          row.userId,
          "invalid",
          "No Minecraft account found for that username",
          now(),
        );
        continue;
      }
      if (identity.status === "unverified") {
        // Transient (Mojang down/rate-limited). Keep pending, retry later.
        summary.pending++;
        recordState(db, row.userId, "pending", null, now());
        continue;
      }
      // "found": fall through and add it.
    }

    // Push onto the server allowlist.
    const outcome = await allowlist.add(name);
    if (converged(outcome)) {
      summary.added++;
      summary.synced++;
      recordState(db, row.userId, "synced", null, now());
    } else {
      // Server refused for a reason Mojang didn't explain (offline-mode bad
      // name, or a transient hiccup). Keep pending and retry; record the reply
      // for diagnostics.
      summary.pending++;
      recordState(db, row.userId, "pending", outcome.message || null, now());
      log("warn", `add for "${name}" not confirmed: ${outcome.message}`);
    }
  }

  // 4. Remove server entries with no matching approved profile (revoked users,
  //    renamed-away names, old pre-Minecraft-login rows, manual console
  //    additions). The DB is the authority.
  //
  //    Safety valve: never converge a populated server down to nothing just
  //    because the approved set is empty. An empty desired-set against a
  //    non-empty server almost always means bad state — a fresh or restored DB,
  //    a migration mid-flight — not a deliberate "remove everyone". Refusing the
  //    mass-removal keeps the automation from locking out a whole server on the
  //    10s boot tick; the next reconcile heals normally once the DB is sane.
  for (const [lower, row] of legacyApprovedByLower) {
    if (row.mcSyncStatus !== "invalid") {
      recordState(db, row.userId, "invalid", "Minecraft login required", now());
    }
    const original = serverExtras.get(lower);
    if (!original) continue;
    const outcome = await allowlist.remove(original);
    if (converged(outcome)) {
      summary.removed++;
      serverExtras.delete(lower);
      recordState(
        db,
        row.userId,
        "invalid",
        "Minecraft login required",
        now(),
      );
    } else {
      summary.pending++;
      log("warn", `remove for "${original}" not confirmed: ${outcome.message}`);
    }
  }

  // Floodgate entries no approved Bedrock profile claimed (revoked players,
  // manual additions), removed by UUID. The approved loop consumed its own.
  const unclaimedFloodgate = [...(floodgateOnServer?.values() ?? [])];
  if (approved.length === 0 && serverExtras.size + unclaimedFloodgate.length > 0) {
    const count = serverExtras.size + unclaimedFloodgate.length;
    log(
      "warn",
      `refusing to clear ${count} server allowlist entr${
        count === 1 ? "y" : "ies"
      }: no approved profiles in the DB (likely stale or restoring state)`,
    );
  } else {
    for (const uuid of unclaimedFloodgate) {
      const outcome = await floodgate.remove(uuid);
      if (outcome.status === "changed") summary.removed++;
      else log("warn", `fwhitelist remove for ${uuid} not confirmed: ${outcome.message}`);
    }
    for (const original of serverExtras.values()) {
      // Never put a malformed name on the wire; leave it for an operator.
      if (!COMMAND_SAFE_PLAYER_NAME_RE.test(original)) {
        log("warn", `not removing malformed allowlist entry ${JSON.stringify(original)}`);
        continue;
      }
      const outcome = await removeExtra(original, bedrockByLower, { allowlist, floodgate });
      if (outcome.status === "changed") summary.removed++;
      else log("warn", `remove for "${original}" not confirmed: ${outcome.message}`);
    }
  }

  log(
    "info",
    `reconciled: ${summary.synced} synced, +${summary.added} -${summary.removed}, ${summary.invalid} invalid, ${summary.pending} pending`,
  );
  return summary;
}

// A Bedrock profile: confirmed by its Floodgate UUID in whitelist.json (or its
// Floodgate name when the file is unreadable), added through Floodgate by
// UUID. No Mojang lookup: Mojang has no record of Bedrock players.
async function reconcileBedrockRow(
  row: ProfileRow,
  name: string,
  serverExtras: Map<string, string>,
  floodgateOnServer: Map<string, string> | null,
  summary: ReconcileSummary,
  { db, floodgate, now, log }: Pick<ResolvedDeps, "db" | "floodgate" | "now" | "log">,
): Promise<void> {
  const uuid = (row.mcUuid as string).toLowerCase();
  if (!COMMAND_SAFE_PLAYER_NAME_RE.test(name) || !isFloodgateUuid(uuid)) {
    summary.invalid++;
    recordState(db, row.userId, "invalid", "Invalid Bedrock identity", now());
    return;
  }
  const lower = name.toLowerCase();
  const key = normalizeUuid(uuid);
  const listed = floodgateOnServer
    ? floodgateOnServer.has(key)
    : serverExtras.has(lower);
  if (listed) {
    floodgateOnServer?.delete(key);
    serverExtras.delete(lower);
    summary.synced++;
    if (row.mcSyncStatus !== "synced") {
      recordState(db, row.userId, "synced", null, now());
    }
    return;
  }

  const outcome = await floodgate.add(uuid);
  if (converged(outcome)) {
    summary.added++;
    summary.synced++;
    recordState(db, row.userId, "synced", null, now());
    return;
  }
  summary.pending++;
  const detail = isUnknownCommandReply(outcome.message)
    ? "Bedrock crossplay is off on the server"
    : outcome.message || null;
  recordState(db, row.userId, "pending", detail, now());
  if (outcome.message) {
    log("warn", `fwhitelist add for "${name}" not confirmed: ${outcome.message}`);
  }
}

// Takes an unwanted entry off the server list. A Floodgate name can't be
// resolved by vanilla `whitelist remove`, so it goes through Floodgate: by
// UUID when Beacon knows the player, else by gamertag.
function removeExtra(
  original: string,
  bedrockByLower: Map<string, ProfileRow>,
  { allowlist, floodgate }: Pick<ResolvedDeps, "allowlist" | "floodgate">,
): Promise<ChangeOutcome> {
  if (!original.startsWith(FLOODGATE_USERNAME_PREFIX)) {
    return allowlist.remove(original);
  }
  const known = bedrockByLower.get(original.toLowerCase());
  const uuid = known?.mcUuid?.toLowerCase();
  if (uuid && isFloodgateUuid(uuid)) return floodgate.remove(uuid);
  return floodgate.remove(original.slice(FLOODGATE_USERNAME_PREFIX.length));
}

function recordState(
  db: DB,
  userId: string,
  status: "pending" | "synced" | "invalid",
  detail: string | null,
  at: Date,
): void {
  // Note: deliberately does NOT touch updatedAt — a reconcile is not a
  // user-facing edit of the profile.
  db.update(userProfile)
    .set({ mcSyncStatus: status, mcSyncDetail: detail, mcSyncCheckedAt: at })
    .where(eq(userProfile.userId, userId))
    .run();
}

function isRecent(at: Date | null, withinMs: number, now: Date): boolean {
  if (!at) return false;
  return now.getTime() - at.getTime() < withinMs;
}

// ---- scheduler + singleflight ----

export type AllowlistReconciler = {
  // Coalescing trigger: a run already in flight absorbs new triggers and is
  // followed by exactly one trailing run. Returns the in-flight run's summary.
  trigger: () => Promise<ReconcileSummary>;
  stop: () => void;
};

export function startAllowlistReconciler(
  deps: ReconcilerDeps,
): AllowlistReconciler {
  const { db, log, now } = resolveDeps(deps);
  let stopped = false;
  let inFlight: Promise<ReconcileSummary> | null = null;
  let queued = false;

  const runAndRecord = async (): Promise<ReconcileSummary> => {
    let status = "ok";
    try {
      const summary = await reconcileAllowlistOnce(deps);
      if (!summary.serverReachable) status = "server-unreachable";
      return summary;
    } catch (err) {
      status = "error";
      log(
        "error",
        `reconcile failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    } finally {
      recordJobRun(db, status, now());
    }
  };

  const trigger = (): Promise<ReconcileSummary> => {
    if (stopped) return Promise.resolve(EMPTY_UNREACHABLE);
    if (inFlight) {
      // Absorb into a single trailing run so a burst of triggers collapses.
      queued = true;
      return inFlight;
    }
    inFlight = runAndRecord().finally(() => {
      inFlight = null;
      if (queued && !stopped) {
        queued = false;
        void trigger();
      }
    });
    return inFlight;
  };

  // Scheduled housekeeping must not become a synthetic player. Explicit
  // event-driven triggers (approval/revocation/lifecycle) still call trigger()
  // directly and intentionally wake the server.
  const scheduledTrigger = () => {
    if (!isSmartSleepActive()) void trigger();
  };
  const bootTimer = setTimeout(scheduledTrigger, BOOT_TICK_MS);
  const interval = setInterval(scheduledTrigger, TICK_MS);
  bootTimer.unref?.();
  interval.unref?.();

  return {
    trigger,
    stop: () => {
      stopped = true;
      clearTimeout(bootTimer);
      clearInterval(interval);
    },
  };
}

function recordJobRun(db: DB, status: string, at: Date): void {
  db.insert(scheduledJobs)
    .values({ id: RECONCILE_JOB, lastRunAt: at, lastStatus: status })
    .onConflictDoUpdate({
      target: scheduledJobs.id,
      set: { lastRunAt: at, lastStatus: status },
    })
    .run();
}

// ---- process-wide singleton (set at boot; used by the verb + lifecycle hooks) ----

let singleton: AllowlistReconciler | null = null;

export function setAllowlistReconciler(r: AllowlistReconciler | null): void {
  singleton = r;
}

export function getAllowlistReconciler(): AllowlistReconciler | null {
  return singleton;
}
