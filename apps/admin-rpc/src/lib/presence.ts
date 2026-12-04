import { eq, inArray, desc, ne } from "drizzle-orm";
import {
  mcPlayerPresence,
  user,
  userProfile,
  type Role,
  type Status,
} from "@beacon/shared/db";
import type {
  PlayerVitals,
  PresencePlayer,
  ServerPresence,
  LinkedPresenceUser,
} from "@beacon/shared/server-presence";
import type { MinecraftServerStatus } from "@beacon/shared/server-status";
import {
  MC_PLAYER_NAME_PATTERN,
  MC_PLAYER_NAME_RE,
} from "@thoughts-on-things/beacon-minecraft/mc-identity";
import type { LoaderKind, ServerLoader } from "@beacon/shared/server-loader";
import type { DB } from "../db/client.js";
import { queryMinecraftStatus } from "./minecraft-status.js";
import { readPlayerVitals } from "./player-vitals.js";
import { rconExec } from "./rcon.js";
import { getLiveLoader } from "./live-container-env.js";
import { isSmartSleepActive } from "./smart-sleep.js";

const CACHE_TTL_MS = 5_000;
const RECENT_LIMIT = 12;

type OnlineSample = {
  source: "rcon" | "status";
  players: { mcUsername: string; mcUuid: string | null }[];
};

let cached: { value: ServerPresence; expiresAt: number } | null = null;
let inflight: Promise<ServerPresence> | null = null;

export type PresenceQueryOptions = {
  fetchOnline?: () => Promise<OnlineSample | null>;
  fetchVitals?: (name: string) => Promise<PlayerVitals | null>;
  now?: () => Date;
  bypassCache?: boolean;
  // The live loader. Drives whether `defaultFetchOnline` issues the
  // Paper-only `list uuids` command. Resolved from the live container
  // when omitted; tests pass it (or a `fetchOnline`) explicitly.
  loader?: ServerLoader;
};

export async function getServerPresence(
  db: DB,
  opts: PresenceQueryOptions = {},
): Promise<ServerPresence> {
  if (!opts.bypassCache) {
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.value;
    if (inflight) return inflight;
  }

  // Resolve the live loader for the real path so `defaultFetchOnline`
  // can skip `list uuids` on loaders that lack it. An explicit
  // `fetchOnline` bypasses `defaultFetchOnline` entirely, and an
  // explicit `loader` is honoured as-is: both skip the Docker probe.
  const resolved: PresenceQueryOptions =
    opts.fetchOnline || opts.loader
      ? opts
      : { ...opts, loader: await getLiveLoader() };

  inflight = computePresence(db, resolved).finally(() => {
    inflight = null;
  });
  const value = await inflight;
  if (!opts.bypassCache) {
    cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  }
  return value;
}

async function computePresence(
  db: DB,
  opts: PresenceQueryOptions,
): Promise<ServerPresence> {
  const loaderKind = opts.loader?.kind ?? "plugin";
  const fetchOnline =
    opts.fetchOnline ?? (() => defaultFetchOnline(loaderKind));
  const now = opts.now ? opts.now() : new Date();
  const checkedAt = now.toISOString();

  let sample: OnlineSample | null = null;
  let error: string | null = null;
  try {
    sample = await fetchOnline();
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    sample = null;
  }

  if (sample) {
    upsertOnline(db, sample.players, now);
  } else {
    markAllOffline(db, now);
  }

  const onlineRows = db
    .select()
    .from(mcPlayerPresence)
    .where(eq(mcPlayerPresence.online, true))
    .all();

  const recentRows = db
    .select()
    .from(mcPlayerPresence)
    .where(eq(mcPlayerPresence.online, false))
    .orderBy(desc(mcPlayerPresence.lastSeenAt))
    .limit(RECENT_LIMIT)
    .all();

  const allRows = [...onlineRows, ...recentRows];
  const linksByLower = resolveLinkedUsers(
    db,
    allRows.map((r) => r.mcUsernameLower),
  );

  const online = onlineRows
    .map((row) =>
      toPresencePlayer(row, linksByLower.get(row.mcUsernameLower) ?? null),
    )
    .sort((a, b) => a.mcUsername.localeCompare(b.mcUsername));

  // Live vitals come from `data get` over RCON, so they're only attainable
  // when the online roster itself came from RCON: the status-ping fallback
  // can't run commands. Each sample is best-effort: a failure leaves that
  // player's `vitals` null rather than failing the whole presence call.
  if (sample?.source === "rcon" && online.length > 0) {
    const fetchVitals = opts.fetchVitals ?? readPlayerVitals;
    for (const player of online) {
      player.vitals = await fetchVitals(player.mcUsername);
    }
  }

  return {
    checkedAt,
    source: sample?.source ?? "unavailable",
    online,
    recent: recentRows.map((row) =>
      toPresencePlayer(row, linksByLower.get(row.mcUsernameLower) ?? null),
    ),
    error,
  };
}

// Injectable seams for `defaultFetchOnline`: real callers use the
// module defaults; tests substitute spies to assert which path ran.
export type FetchOnlineDeps = {
  rconList?: () => Promise<string>;
  queryStatus?: () => Promise<MinecraftServerStatus>;
  isPaused?: () => boolean;
};

// Resolves the online roster. `list uuids` is a Paper(Bukkit-API) RCON
// extension (only `plugin`-kind loaders implement it), so on vanilla
// and the mod loaders this skips straight to the server-list-ping
// fallback rather than issuing a command that errors. The ping path is
// loader-agnostic; it yields `source: "status"` (no live vitals), the
// presence roster's defined degraded state.
export async function defaultFetchOnline(
  loaderKind: LoaderKind,
  deps: FetchOnlineDeps = {},
): Promise<OnlineSample | null> {
  const rconList = deps.rconList ?? (() => rconExec("list uuids"));
  const queryStatus = deps.queryStatus ?? queryMinecraftStatus;
  const paused = (deps.isPaused ?? isSmartSleepActive)();

  if (loaderKind === "plugin" && !paused) {
    try {
      return { source: "rcon", players: parseListUuids(await rconList()) };
    } catch {
      // Any RCON failure (down or auth) falls through to the status ping.
    }
  }
  try {
    const status = await queryStatus();
    if (status.status !== "online") return null;
    return {
      source: "status",
      players: status.players.sample
        .filter((p) => isValidMcUsername(p.name))
        .map((p) => ({
          mcUsername: p.name,
          mcUuid: p.id ?? null,
        })),
    };
  } catch {
    return null;
  }
}

// One `list uuids` entry: `Name` or `Name (uuid)`. Names include
// Floodgate-prefixed Bedrock players (e.g. `.Steve`).
const LIST_ENTRY_RE = new RegExp(
  String.raw`^(${MC_PLAYER_NAME_PATTERN})(?:\s*\(([0-9a-fA-F-]{32,36})\))?$`,
);

export function parseListUuids(reply: string): {
  mcUsername: string;
  mcUuid: string | null;
}[] {
  // Paper outputs `There are 2 of a max of 20 players online: Steve (uuid), Alex (uuid)`.
  // Vanilla replies similarly. Some forks may omit the UUID parens.
  const colon = reply.indexOf(":");
  if (colon === -1) return [];
  const tail = reply.slice(colon + 1).trim();
  if (!tail) return [];
  return tail
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => {
      const match = part.match(LIST_ENTRY_RE);
      if (!match) return [];
      const [, name, rawUuid] = match;
      return [{ mcUsername: name!, mcUuid: rawUuid ? normalizeUuid(rawUuid) : null }];
    });
}

function isValidMcUsername(value: string): boolean {
  return MC_PLAYER_NAME_RE.test(value);
}

function normalizeUuid(raw: string): string {
  const hex = raw.replace(/-/g, "").toLowerCase();
  if (hex.length !== 32) return raw;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function upsertOnline(
  db: DB,
  players: { mcUsername: string; mcUuid: string | null }[],
  now: Date,
): void {
  const seenLower = new Set<string>();
  for (const p of players) {
    const lower = p.mcUsername.toLowerCase();
    seenLower.add(lower);
    db.insert(mcPlayerPresence)
      .values({
        mcUsernameLower: lower,
        mcUsername: p.mcUsername,
        mcUuid: p.mcUuid,
        firstSeenAt: now,
        lastSeenAt: now,
        online: true,
      })
      .onConflictDoUpdate({
        target: mcPlayerPresence.mcUsernameLower,
        set: {
          mcUsername: p.mcUsername,
          ...(p.mcUuid ? { mcUuid: p.mcUuid } : {}),
          lastSeenAt: now,
          online: true,
        },
      })
      .run();
  }

  const previouslyOnline = db
    .select({ lower: mcPlayerPresence.mcUsernameLower })
    .from(mcPlayerPresence)
    .where(eq(mcPlayerPresence.online, true))
    .all();
  const nowOffline = previouslyOnline
    .map((r) => r.lower)
    .filter((lower) => !seenLower.has(lower));
  if (nowOffline.length > 0) {
    db.update(mcPlayerPresence)
      .set({ online: false })
      .where(inArray(mcPlayerPresence.mcUsernameLower, nowOffline))
      .run();
  }
}

function markAllOffline(db: DB, _now: Date): void {
  db.update(mcPlayerPresence)
    .set({ online: false })
    .where(ne(mcPlayerPresence.online, false))
    .run();
}

function resolveLinkedUsers(
  db: DB,
  lowerUsernames: string[],
): Map<string, LinkedPresenceUser> {
  const result = new Map<string, LinkedPresenceUser>();
  if (lowerUsernames.length === 0) return result;
  // Match user_profile.mcUsername case-insensitively. We pull all profiles with
  // a non-null mcUsername; in this app's expected size that's a few dozen rows.
  const rows = db
    .select({
      userId: user.id,
      role: userProfile.role,
      status: userProfile.status,
      mcUsername: userProfile.mcUsername,
    })
    .from(userProfile)
    .innerJoin(user, eq(user.id, userProfile.userId))
    .all();
  const wanted = new Set(lowerUsernames);
  for (const row of rows) {
    if (!row.mcUsername) continue;
    const lower = row.mcUsername.toLowerCase();
    if (!wanted.has(lower)) continue;
    result.set(lower, {
      userId: row.userId,
      role: row.role as Role,
      status: row.status as Status,
    });
  }
  return result;
}

function toPresencePlayer(
  row: typeof mcPlayerPresence.$inferSelect,
  link: LinkedPresenceUser | null,
): PresencePlayer {
  return {
    mcUsername: row.mcUsername,
    mcUuid: row.mcUuid,
    online: row.online,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    linked: link,
    vitals: null,
  };
}

// Test-only: clear in-memory cache between cases.
export function __resetPresenceCacheForTests(): void {
  cached = null;
  inflight = null;
}
