// Beacon Atlas heartbeat publisher.
//
// When the operator opts a beacon into the public Atlas directory, this job
// projects the beacon's current state into a wire `Heartbeat` and POSTs it to
// the Atlas every ~60s. It is the only outbound-to-Atlas path on the beacon.
//
// It follows the `runTick` pattern of the chat ingester and the summary
// scheduler: a single timer, a test-friendly `runPublishTick`, and a
// `scheduled_jobs` row recording the last result. It always ticks; every tick
// is a no-op until an operator enables the listing and saves valid Atlas
// credentials, so enabling the feature needs no restart.
//
// The projection: including the field allowlist that keeps coordinates,
// secrets, and the audit log off the wire: lives in `@thoughts-on-things/beacon-protocol`'s
// `projectHeartbeat`. The same function backs the settings card's preview, so
// what an operator previews is exactly what this job sends.

import { promises as fs } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { scheduledJobs, settings } from "@beacon/shared/db";
import { listActivityEvents } from "@beacon/shared/activity-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { resolveActiveLoader } from "@beacon/shared/server-loader";
import { selectionFromEnv } from "@beacon/shared/server-mods-service";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";
import type { MinecraftServerStatus } from "@beacon/shared/server-status";
import type {
  ActivityEntry,
  ActivityKind,
  RosterEntry,
} from "@thoughts-on-things/beacon-protocol";
import {
  ATLAS_LISTING_KEY,
  normalizeAtlasListing,
  projectHeartbeat,
  shouldPublishMap,
} from "@thoughts-on-things/beacon-protocol/publish";
import type { DB } from "../db/client.js";
import { getDirectorySize } from "./disk-usage.js";
import { queryMinecraftStatus } from "./minecraft-status.js";
import { getServerPerformance } from "./server-performance.js";
import { getServerPresence } from "./presence.js";
import { getLiveMapAccess } from "./map-supervisor.js";

export const BEACON_PUBLISH_JOB = "beacon_heartbeat";
const DEFAULT_INTERVAL_MS = 60_000;
// While the listing is disabled or missing credentials (which is most of the
// time, including a brand-new install) the tick is a near-no-op: one settings
// read. Polling fast in this state lets the publisher pick up the listing
// within seconds of the operator clicking "light the beacon", instead of
// waiting up to a full interval. Once the listing is publishing for real, the
// loop falls back to DEFAULT_INTERVAL_MS so we're not hammering the Atlas.
const IDLE_POLL_INTERVAL_MS = 5_000;
const POST_TIMEOUT_MS = 8_000;
// The thumbnail uploader runs out-of-band on a slower cadence than the
// heartbeat: a fresh tile every ~15min is fine for a public profile
// preview, and it keeps the per-tick heartbeat body lean.


/**
 * The beacon's single Atlas credential + destination, resolved from env.
 *
 * Identity and credentials no longer live in the `atlas_listing` settings row;
 * the beacon registers with Atlas once (the auth broker that also powers
 * Minecraft login) and that one `client_id` / `client_secret` is reused for
 * login, heartbeat, AND directory management. The Atlas base prefers the
 * in-network URL (`BEACON_ATLAS_INTERNAL_URL`) so the container can reach Atlas
 * server-to-server in Docker, falling back to the public `BEACON_ATLAS_URL`.
 */
export interface AtlasCredentials {
  beaconId: string;
  secret: string;
  baseUrl: string;
}

/**
 * Resolve the beacon's Atlas credentials + base URL from env. Returns `null`
 * when any piece is missing — the publisher treats that as a no-op skip, not an
 * error. Read at call time (not module load) so per-test env overrides apply.
 */
export function resolveAtlasCredentials(): AtlasCredentials | null {
  const beaconId = process.env.BEACON_AUTH_CLIENT_ID?.trim();
  const secret = process.env.BEACON_AUTH_CLIENT_SECRET?.trim();
  const rawBase =
    process.env.BEACON_ATLAS_INTERNAL_URL?.trim() ||
    process.env.BEACON_ATLAS_URL?.trim();
  if (!beaconId || !secret || !rawBase) return null;
  const baseUrl = rawBase.replace(/\/+$/, "");
  if (!baseUrl) return null;
  return { beaconId, secret, baseUrl };
}

export type PublishTickResult =
  /** Listing disabled or missing credentials: nothing was sent. */
  | { status: "skipped"; reason: string }
  /** The projected heartbeat violates the protocol: never POSTed. */
  | { status: "projection-error"; error: string }
  /** The Atlas accepted (2xx) or rejected (non-2xx) the heartbeat. */
  | { status: "sent"; httpStatus: number; ok: boolean }
  /** The POST itself failed: network error, timeout. */
  | { status: "failed"; error: string };

export interface RunPublishTickOptions {
  now?: () => Date;
  /** Live-status probe: overridable in tests. */
  queryStatus?: () => Promise<MinecraftServerStatus>;
  /** HTTP client: overridable in tests. */
  fetchImpl?: typeof fetch;
  /** Minecraft data dir as mounted in this container (defaults to `DATA_DIR`). */
  dataDir?: string;
}

export type BeaconPublisher = {
  tick: () => Promise<PublishTickResult>;
  stop: () => void;
};

export type StartBeaconPublisherOptions = {
  db: DB;
  intervalMs?: number;
  onError?: (err: unknown) => void;
};

/** Arm the publisher loop. No-ops every tick until a listing is enabled. */
export function startBeaconPublisher(
  opts: StartBeaconPublisherOptions,
): BeaconPublisher {
  const interval = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const idleInterval = Math.min(IDLE_POLL_INTERVAL_MS, interval);
  let stopped = false;
  let running = false;
  let timer: NodeJS.Timeout;

  const tick = () => runPublishTick(opts.db);

  const loop = async () => {
    if (stopped || running) return;
    running = true;
    // Pick the next-tick delay based on what this tick actually did: a real
    // publish waits the full publish interval; a skip (disabled, missing
    // creds, or projection-error) polls fast so an operator who just clicked
    // "light the beacon" sees a heartbeat in seconds, not a minute.
    let nextDelay = interval;
    try {
      const result = await tick();
      if (result.status !== "sent") nextDelay = idleInterval;
    } catch (err) {
      (opts.onError ?? defaultOnError)(err);
      nextDelay = idleInterval;
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(loop, nextDelay);
    }
  };

  // Fire the first tick immediately on start, not after a full interval, so a
  // restarted container picks up an already-enabled listing right away.
  timer = setTimeout(loop, 0);
  return {
    tick,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

function defaultOnError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[beacon-publisher] tick failed: ${msg}`);
}

/**
 * Run one publish tick: read settings, project the heartbeat, POST it, and
 * record the outcome into `scheduled_jobs`. Pure of timers: the loop and the
 * tests both call this directly.
 */
export async function runPublishTick(
  db: DB,
  opts: RunPublishTickOptions = {},
): Promise<PublishTickResult> {
  const now = opts.now ?? (() => new Date());
  const queryStatus = opts.queryStatus ?? (() => queryMinecraftStatus());
  const fetchImpl = opts.fetchImpl ?? fetch;

  const listing = normalizeAtlasListing(readSettings(db, ATLAS_LISTING_KEY));
  if (!listing.enabled) {
    const reason = "listing disabled";
    record(db, "skipped", reason, now());
    return { status: "skipped", reason };
  }
  const creds = resolveAtlasCredentials();
  if (!creds) {
    const reason = "listing enabled but Atlas credentials are incomplete";
    record(db, "skipped", reason, now());
    return { status: "skipped", reason };
  }

  // Server identity from the managed container env; live state from a ping.
  const env = getManagedEnv(db);
  const loader = resolveActiveLoader(env);
  const mods = selectionFromEnv(env).entries.map((e) => e.slug);
  const status = await queryStatus();

  // Slow-changing world stats + tick health + container uptime are
  // gathered in parallel with the publish-tick critical path so a hung
  // probe never blocks the rest. Each branch falls back to `undefined`
  // on failure — the projector treats absent fields as "unknown".
  const [serverStats, worldStats, optInData] = await Promise.all([
    gatherServerStats(),
    gatherWorldStats(
      opts.dataDir ?? process.env.DATA_DIR ?? "/mc-data",
      resolveActiveWorldName(env),
    ),
    gatherOptInData(db),
  ]);

  const renderDistance = parseIntEnv(env.VIEW_DISTANCE);
  const liveMap = getLiveMapAccess();

  const projected = projectHeartbeat({
    beaconId: creds.beaconId,
    server: {
      // The live ping reports the real running version; fall back to the
      // pinned env value when the server is unreachable.
      mcVersion: status.version.name ?? env.VERSION ?? "unknown",
      loader: loader.id,
      mods,
      ...(renderDistance != null ? { renderDistance } : {}),
      ...(worldStats.ageDays != null ? { worldAgeDays: worldStats.ageDays } : {}),
      ...(worldStats.sizeMib != null ? { worldSizeMib: worldStats.sizeMib } : {}),
      ...(shouldPublishMap(listing) && liveMap.enabled
        ? {
            vantage: {
              protocolVersion: 1 as const,
              mode: "live" as const,
              // A count, not a list: it only has to tell the Atlas that this
              // endpoint answers `world.json` so its viewer opens the index
              // (and offers the switcher) instead of the bare overworld
              // manifest an older Beacon serves.
              dimensions: liveMap.dimensions.length,
            },
          }
        : {}),
    },
    status: {
      online: status.status === "online",
      playersOnline: status.players.online ?? 0,
      playersMax: status.players.max ?? 0,
      ...(serverStats.tps != null ? { tps: serverStats.tps } : {}),
      ...(serverStats.uptimeSeconds != null
        ? { uptimeSeconds: serverStats.uptimeSeconds }
        : {}),
    },
    // Roster + activity are forwarded unconditionally when the beacon has
    // the data. Atlas applies the listing's `consent_roster` /
    // `consent_activity` toggles as a final filter, so this layer doesn't
    // need to know what the operator marked on the dashboard.
    ...(optInData.roster.length > 0 || optInData.activity.length > 0
      ? {
          consent: {
            ...(optInData.roster.length > 0 ? { roster: optInData.roster } : {}),
            ...(optInData.activity.length > 0
              ? { activity: optInData.activity }
              : {}),
          },
        }
      : {}),
    sampledAt: now(),
  });

  if (!projected.ok) {
    record(db, "projection-error", projected.error, now());
    return { status: "projection-error", error: projected.error };
  }

  const url = `${creds.baseUrl}/api/heartbeat`;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${creds.secret}`,
      },
      body: JSON.stringify(projected.heartbeat),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    const ok = res.ok;
    record(
      db,
      ok ? "sent" : "rejected",
      `HTTP ${res.status}`,
      now(),
    );
    return { status: "sent", httpStatus: res.status, ok };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    record(db, "failed", error, now());
    return { status: "failed", error };
  }
}

// In-memory rate limiter: at most one upload ATTEMPT per
// THUMBNAIL_INTERVAL_MS — failures wait out the same cadence, so a
// persistently rejecting Atlas can't turn every 60s heartbeat into a
// tile-tree rescan and a warning. The publisher process owns its own
// state; restarting it forces a refresh, which is fine.
/** Read and JSON-parse a `settings` row, or null when absent / corrupt. */
function readSettings(db: DB, key: string): unknown {
  const row = db
    .select({ valueJson: settings.valueJson })
    .from(settings)
    .where(eq(settings.key, key))
    .all()[0];
  if (!row) return null;
  try {
    return JSON.parse(row.valueJson);
  } catch {
    return null;
  }
}

/** Server-tick + container telemetry: TPS and process uptime. Both
 *  fields are optional — a failing RCON or Docker probe leaves them
 *  `null` and the heartbeat omits them. */
async function gatherServerStats(): Promise<{
  tps: number | null;
  uptimeSeconds: number | null;
}> {
  try {
    const perf = await getServerPerformance();
    // `tps.m1` is the 1-minute rolling average. Capped at 20 because
    // some loaders report 20.0001 when stress-free.
    const tps = perf.tps?.m1 != null ? Math.min(20, perf.tps.m1) : null;
    return { tps, uptimeSeconds: perf.uptimeSeconds };
  } catch {
    return { tps: null, uptimeSeconds: null };
  }
}

/** On-disk world stats: size and age. `worldAgeDays` is derived from
 *  the world dir's birth time (when the FS reports one) or its oldest
 *  modified-time as a fallback — the inaccuracy is acceptable for the
 *  public profile's "world age" badge. `dataDir` is admin-rpc's own mount
 *  of the Minecraft data dir: the managed env describes the *minecraft*
 *  container, whose `/data` is a different volume here. */
async function gatherWorldStats(
  dataDir: string,
  worldName: string,
): Promise<{
  sizeMib: number | null;
  ageDays: number | null;
}> {
  const worldPath = path.join(dataDir, worldName);
  let sizeMib: number | null = null;
  let ageDays: number | null = null;
  try {
    const snap = await getDirectorySize(worldPath);
    sizeMib = Math.max(0, Math.round(snap.sizeBytes / (1024 * 1024)));
  } catch {
    sizeMib = null;
  }
  try {
    // `level.dat`'s birth time tracks "when this world was created" on
    // every filesystem we ship on (ext4, tmpfs falls back to mtime).
    // 26.1+ keeps it at the world root; older Paper does too. The
    // birthtime is what `worldAgeDays` reports.
    const st = await fs.stat(path.join(worldPath, "level.dat"));
    const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
    const ms = Date.now() - born;
    if (ms > 0) ageDays = Math.floor(ms / (24 * 60 * 60 * 1000));
  } catch {
    ageDays = null;
  }
  return { sizeMib, ageDays };
}

/** Opt-in player-identity data: roster + activity feed. The Atlas applies
 *  the listing's consent toggles, so the publisher always sends what it
 *  has and the privacy decision lives in one place. */
async function gatherOptInData(db: DB): Promise<{
  roster: RosterEntry[];
  activity: ActivityEntry[];
}> {
  const roster = await gatherRoster(db);
  const activity = gatherActivity(db);
  return { roster, activity };
}

async function gatherRoster(db: DB): Promise<RosterEntry[]> {
  try {
    const presence = await getServerPresence(db);
    // Online players first, then recent, deduped by lowercase name. The
    // protocol caps rosters at 300; we never approach that, but the
    // slice keeps an honest mistake from blowing the wire schema.
    const seen = new Set<string>();
    const entries: RosterEntry[] = [];
    const push = (
      mcUsername: string,
      role: RosterEntry["role"],
      online: boolean,
    ) => {
      const key = mcUsername.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({ name: mcUsername, role, online });
    };
    for (const p of presence.online) push(p.mcUsername, roleFor(p.linked), true);
    for (const p of presence.recent) push(p.mcUsername, roleFor(p.linked), false);
    return entries.slice(0, 300);
  } catch {
    return [];
  }
}

/** Map an admin's linked-account role (or absence of a link) to the
 *  protocol's roster role. The beacon's own `admin`/`player` roles
 *  collapse onto the protocol enum: admin -> admin, player -> member,
 *  unlinked -> member. Operator override for "host"/"mod"/"builder" is
 *  a separate change. */
function roleFor(
  link: { role: "admin" | "player" } | null,
): RosterEntry["role"] {
  if (!link) return "member";
  return link.role === "admin" ? "admin" : "member";
}

function gatherActivity(db: DB): ActivityEntry[] {
  try {
    const page = listActivityEvents(db, { limit: 50 });
    const entries: ActivityEntry[] = [];
    for (const ev of page.events) {
      // Map the beacon's stored activity row to the protocol's
      // narrower shape. `detail` falls back to the kind label so the
      // public feed always renders something readable; the structured
      // payload stays beacon-side.
      const kind = ev.kind as ActivityKind;
      entries.push({
        kind,
        ...(ev.mcUsername ? { actor: ev.mcUsername } : {}),
        detail: detailFor(ev.kind, ev.payload, ev.mcUsername),
        at: ev.ts,
      });
    }
    return entries;
  } catch {
    return [];
  }
}

function detailFor(
  kind: string,
  payload: unknown,
  actor: string | null,
): string {
  const obj =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : null;
  if (kind === "advancement") {
    const title = typeof obj?.title === "string" ? obj.title : null;
    return title ? `earned ${title}` : "earned an advancement";
  }
  if (kind === "death") {
    const cause = typeof obj?.cause === "string" ? obj.cause : null;
    return cause ?? "died";
  }
  if (kind === "build") {
    const note = typeof obj?.note === "string" ? obj.note : null;
    return note ?? "shipped a build";
  }
  if (kind === "broadcast") {
    const message = typeof obj?.message === "string" ? obj.message : null;
    return message ?? "broadcast";
  }
  if (kind === "join") return `${actor ?? "a player"} joined`;
  if (kind === "leave") return `${actor ?? "a player"} left`;
  return kind;
}

function parseIntEnv(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number.parseInt(value.trim(), 10);
  return Number.isFinite(n) ? n : null;
}

/** Upsert the `scheduled_jobs` row for the publisher. */
function record(
  db: DB,
  status: string,
  detail: string,
  at: Date,
): void {
  const lastStatus = `${status}: ${detail}`;
  db.insert(scheduledJobs)
    .values({
      id: BEACON_PUBLISH_JOB,
      lastRunAt: at,
      lastStatus,
    })
    .onConflictDoUpdate({
      target: scheduledJobs.id,
      set: { lastRunAt: at, lastStatus },
    })
    .run();
}
