/**
 * Seed script for the `beacon-dev` stack.
 *
 * Invoked once by `scripts/beacon-dev.sh` after the Docker stack reports
 * healthy. Idempotent enough to be re-run by hand: each step either
 * upserts or no-ops if the row already exists.
 *
 * What it writes:
 *   1. Five debug users (see [[debug/personas]]) as plain `user` + `user_profile`
 *      rows with stable ids. Better Auth is gone: the floating Debug Menu signs
 *      in as a persona by minting a first-party session for that id. The `admin`
 *      persona is promoted to admin, which also makes the admin-claim token
 *      printed at admin-rpc boot obsolete (we clear it).
 *   2. Three invite-code rows so the `/join` flow is exercisable without
 *      an admin minting them by hand.
 *   3. Telemetry fixtures (presence, stats, daily summaries, activity
 *      events, waypoints) so /home, /today, /leaderboards, and
 *      /players/[name] render plausibly on a freshly-seeded stack.
 *   4. Settings rows the admin UI lets operators edit (worlds metadata,
 *      atlas listing).
 *
 * Safety: refuses to run unless `BEACON_DEBUG_MENU=1`.
 */
import { createHmac } from "node:crypto";
import Database from "better-sqlite3";
import type * as schema from "@beacon/shared/db";
import { buildLoadout } from "@beacon/shared/loadouts";
import { ATLAS_LISTING_KEY } from "@thoughts-on-things/beacon-protocol/publish";
import { DEBUG_INVITES, DEBUG_PERSONAS } from "../debug/personas";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`${name} must be set when running the beacon-dev seed`);
  }
  return v;
}

async function main(): Promise<void> {
  if (process.env.BEACON_DEBUG_MENU !== "1") {
    throw new Error(
      "seed-beacon-dev refused: BEACON_DEBUG_MENU must be 1. " +
        "This script is for the local beacon-dev stack only; never run it against a production DB.",
    );
  }

  const dbPath = requireEnv("DB_PATH");

  const sqlite = new Database(dbPath);
  // Match the pragmas admin-rpc sets on its connection (see
  // apps/admin-rpc/src/db/client.ts). Both processes share the file
  // through a bind mount; disagreeing on journal_mode lets one writer's
  // commits land in the rollback journal while the other reads through
  // the WAL, which has shown up as "FK violations on freshly-inserted
  // rows" (the FK target was committed by the other connection but not
  // visible to ours yet).
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");

  const now = Date.now();

  // 1) Personas → plain `user` rows with stable ids. Better Auth is gone; the
  //    debug menu mints a first-party session for these ids (see debug-actions).
  const upsertUser = sqlite.prepare(
    `INSERT INTO user (id, name, created_at, updated_at)
       VALUES (@id, @name, @now, @now)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       updated_at = excluded.updated_at`,
  );
  for (const persona of DEBUG_PERSONAS) {
    upsertUser.run({ id: persona.userId, name: persona.name, now });
  }

  // 2) user_profile + admin-claim cleanup.
  const upsertProfile = sqlite.prepare(
    `INSERT INTO user_profile
       (user_id, role, status, mc_username, mc_uuid, mc_sync_status, created_at, updated_at)
     VALUES
       (@userId, @role, @status, @mc, @mcUuid, @syncStatus, @now, @now)
     ON CONFLICT(user_id) DO UPDATE SET
       role = excluded.role,
       status = excluded.status,
       mc_username = excluded.mc_username,
       mc_uuid = excluded.mc_uuid,
       mc_sync_status = excluded.mc_sync_status,
       updated_at = excluded.updated_at`,
  );
  for (const persona of DEBUG_PERSONAS) {
    upsertProfile.run({
      userId: persona.userId,
      role: persona.role,
      status: persona.status,
      mc: persona.mcUsername,
      mcUuid: persona.mcUuid,
      syncStatus: persona.mcSyncStatus,
      now,
    });
  }
  // Admin claim is provisioned by admin-rpc on boot when no admin exists.
  // We just promoted DevAdmin: clear the stored hash so /claim correctly
  // reports "already-claimed".
  sqlite.prepare("DELETE FROM settings WHERE key = 'auth.adminClaim'").run();

  const adminUserId = DEBUG_PERSONAS.find((p) => p.key === "admin")!.userId;
  const oneYear = now + 365 * 24 * 60 * 60 * 1000;
  const oneDayAgo = now - 24 * 60 * 60 * 1000;

  // 3) Invite codes.
  const upsertInvite = sqlite.prepare(
    `INSERT INTO invite_links
       (id, token_hash, label, max_uses, use_count, expires_at,
        created_by_user_id, approval_mode, revoked_at, created_at)
     VALUES
       (@id, @tokenHash, @label, 999, 0, @expiresAt,
        @creator, @approvalMode, NULL, @now)
     ON CONFLICT(id) DO UPDATE SET
       token_hash    = excluded.token_hash,
       label         = excluded.label,
       max_uses      = excluded.max_uses,
       use_count     = 0,
       expires_at    = excluded.expires_at,
       approval_mode = excluded.approval_mode,
       revoked_at    = NULL`,
  );
  for (const invite of DEBUG_INVITES) {
    upsertInvite.run({
      id: invite.id,
      tokenHash: hashInviteCode(invite.code),
      label: invite.note,
      expiresAt: invite.expired ? oneDayAgo : oneYear,
      creator: adminUserId,
      approvalMode: invite.approvalMode,
      now,
    });
  }

  // 4) Telemetry fixtures.
  seedPresence(sqlite, now);
  seedStats(sqlite, now);
  seedActivity(sqlite, now);
  seedDailySummaries(sqlite, now);
  seedWaypoints(sqlite, adminUserId, now);

  // 5) Settings rows the admin UI lets operators edit.
  upsertWorldsMetadata(sqlite, now);
  upsertAtlasListing(sqlite, now);
  upsertDefaultLoadout(sqlite, now);

  sqlite.close();

  // Surface the seeded personas. `beacon-dev.sh` greps this prefix for its
  // summary. There is no password: the Debug Menu signs in via first-party
  // session, and real sign-in goes through the Atlas broker.
  console.log("[beacon-dev-seed] ready");
  console.log(
    `[beacon-dev-seed] personas: ${DEBUG_PERSONAS.map((p) => p.name).join(", ")}`,
  );
}

function hashInviteCode(code: string): string {
  return (
    "hmac:" +
    createHmac("sha256", requireEnv("BEACON_SESSION_SECRET"))
      .update(code, "utf8")
      .digest("hex")
  );
}

function seedPresence(sqlite: Database.Database, now: number): void {
  const tenMinAgo = now - 10 * 60_000;
  const yesterday = now - 26 * 60 * 60_000;
  const weekAgo = now - 7 * 24 * 60 * 60_000;
  const upsert = sqlite.prepare(
    `INSERT INTO mc_player_presence
       (mc_username_lower, mc_username, mc_uuid, first_seen_at, last_seen_at, online)
     VALUES
       (@lower, @name, @uuid, @first, @last, @online)
     ON CONFLICT(mc_username_lower) DO UPDATE SET
       mc_username = excluded.mc_username,
       mc_uuid = excluded.mc_uuid,
       first_seen_at = excluded.first_seen_at,
       last_seen_at = excluded.last_seen_at,
       online = excluded.online`,
  );
  upsert.run({
    lower: "devadmin",
    name: "DevAdmin",
    uuid: "00000000-0000-0000-0000-000000000001",
    first: weekAgo,
    last: now,
    online: 1,
  });
  upsert.run({
    lower: "devplayer",
    name: "DevPlayer",
    uuid: "00000000-0000-0000-0000-000000000002",
    first: weekAgo,
    last: now,
    online: 1,
  });
  upsert.run({
    lower: "wanderingfriend",
    name: "WanderingFriend",
    uuid: null,
    first: yesterday,
    last: tenMinAgo,
    online: 0,
  });
}

function seedStats(sqlite: Database.Database, now: number): void {
  const upsert = sqlite.prepare(
    `INSERT INTO mc_player_stats
       (mc_uuid, mc_username_lower, play_time_ticks, deaths, mob_kills, distance_cm, blocks_mined, updated_at)
     VALUES
       (@uuid, @lower, @playtime, @deaths, @mobs, @distance, @blocks, @now)
     ON CONFLICT(mc_uuid) DO UPDATE SET
       mc_username_lower = excluded.mc_username_lower,
       play_time_ticks = excluded.play_time_ticks,
       deaths = excluded.deaths,
       mob_kills = excluded.mob_kills,
       distance_cm = excluded.distance_cm,
       blocks_mined = excluded.blocks_mined,
       updated_at = excluded.updated_at`,
  );
  // Numbers picked to give /leaderboards a meaningful ranking + a tie
  // (mob_kills) without looking implausibly inflated.
  upsert.run({
    uuid: "00000000-0000-0000-0000-000000000001",
    lower: "devadmin",
    playtime: 10_245_600, // 142h 18m
    deaths: 27,
    mobs: 1_247,
    distance: 31_200_000, // 312 km
    blocks: 84_120,
    now,
  });
  upsert.run({
    uuid: "00000000-0000-0000-0000-000000000002",
    lower: "devplayer",
    playtime: 7_106_400, // 98h 42m
    deaths: 41,
    mobs: 1_247,
    distance: 12_450_000, // 124.5 km
    blocks: 29_870,
    now,
  });
}

function seedActivity(sqlite: Database.Database, now: number): void {
  const ago = (ms: number) => now - ms;
  const insert = sqlite.prepare(
    `INSERT INTO activity_events
       (id, ts, kind, mc_username, mc_username_lower, mc_uuid, world, pos_x, pos_y, pos_z, payload_json, dedupe_key)
     VALUES
       (@id, @ts, @kind, @name, @lower, @uuid, @world, @x, @y, @z, @payload, @dedupe)
     ON CONFLICT(dedupe_key) DO NOTHING`,
  );
  const rows: {
    id: string;
    ts: number;
    kind: schema.ActivityKind;
    name: string | null;
    lower: string | null;
    uuid: string | null;
    world: string | null;
    x: number | null;
    y: number | null;
    z: number | null;
    payload: string | null;
    dedupe: string;
  }[] = [
    {
      id: "debug-act-01",
      ts: ago(70_000),
      kind: "broadcast",
      name: null,
      lower: null,
      uuid: null,
      world: null,
      x: null,
      y: null,
      z: null,
      payload: JSON.stringify({ text: "Community build night starts at 8pm UTC" }),
      dedupe: "debug:01",
    },
    {
      id: "debug-act-02",
      ts: ago(4 * 60_000),
      kind: "advancement",
      name: "DevPlayer",
      lower: "devplayer",
      uuid: "00000000-0000-0000-0000-000000000002",
      world: null,
      x: null,
      y: null,
      z: null,
      payload: JSON.stringify({ key: "minecraft:story/mine_diamond" }),
      dedupe: "debug:02",
    },
    {
      id: "debug-act-03",
      ts: ago(12 * 60_000),
      kind: "death",
      name: "DevAdmin",
      lower: "devadmin",
      uuid: "00000000-0000-0000-0000-000000000001",
      world: "world",
      x: 412,
      y: 68,
      z: -891,
      payload: JSON.stringify({
        verb: "blown up",
        text: "DevAdmin was blown up by Creeper",
      }),
      dedupe: "debug:03",
    },
    {
      id: "debug-act-04",
      ts: ago(21 * 60_000),
      kind: "join",
      name: "DevPlayer",
      lower: "devplayer",
      uuid: "00000000-0000-0000-0000-000000000002",
      world: null,
      x: null,
      y: null,
      z: null,
      payload: null,
      dedupe: "debug:04",
    },
    {
      id: "debug-act-05",
      ts: ago(38 * 60_000),
      kind: "advancement",
      name: "DevAdmin",
      lower: "devadmin",
      uuid: "00000000-0000-0000-0000-000000000001",
      world: null,
      x: null,
      y: null,
      z: null,
      payload: JSON.stringify({ key: "minecraft:adventure/adventuring_time" }),
      dedupe: "debug:05",
    },
    {
      id: "debug-act-06",
      ts: ago(52 * 60_000),
      kind: "death",
      name: "WanderingFriend",
      lower: "wanderingfriend",
      uuid: null,
      world: null,
      x: null,
      y: null,
      z: null,
      payload: JSON.stringify({
        verb: "slain",
        text: "WanderingFriend was slain by a Warden",
      }),
      dedupe: "debug:06",
    },
    {
      id: "debug-act-07",
      ts: ago(64 * 60_000),
      kind: "leave",
      name: "WanderingFriend",
      lower: "wanderingfriend",
      uuid: null,
      world: null,
      x: null,
      y: null,
      z: null,
      payload: null,
      dedupe: "debug:07",
    },
    {
      id: "debug-act-08",
      ts: ago(96 * 60_000),
      kind: "join",
      name: "DevAdmin",
      lower: "devadmin",
      uuid: "00000000-0000-0000-0000-000000000001",
      world: null,
      x: null,
      y: null,
      z: null,
      payload: null,
      dedupe: "debug:08",
    },
  ];
  for (const r of rows) insert.run(r);
}

function seedDailySummaries(sqlite: Database.Database, now: number): void {
  const insert = sqlite.prepare(
    `INSERT INTO daily_summaries (date, scope, payload_json, generated_at)
     VALUES (@date, @scope, @payload, @now)
     ON CONFLICT(date, scope) DO UPDATE SET
       payload_json = excluded.payload_json,
       generated_at = excluded.generated_at`,
  );

  // Two weeks make both the current edition and archive navigation useful on
  // first boot. Values vary by day so the Chronicle reads like a lived week,
  // not seven copies of one fixture.
  for (let dayOffset = 0; dayOffset < 14; dayOffset++) {
    const date = formatUtcDate(new Date(now - dayOffset * 24 * 60 * 60_000));
    const isLatest = dayOffset === 0;
    const adminPlayer = buildPlayerSummary({
      date,
      isLatest,
      username: "DevAdmin",
      uuid: "00000000-0000-0000-0000-000000000001",
      playtime: 432_000,
      deaths: 3,
      mobs: 41,
      distanceCm: 1_245_000,
      blocks: 944,
      dayOffset,
    });
    const player = buildPlayerSummary({
      date,
      isLatest,
      username: "DevPlayer",
      uuid: "00000000-0000-0000-0000-000000000002",
      playtime: 180_000,
      deaths: 11,
      mobs: 41,
      distanceCm: 320_000,
      blocks: 1_842,
      dayOffset,
    });
    insert.run({
      date,
      scope: "player:devadmin",
      payload: JSON.stringify(adminPlayer),
      now,
    });
    insert.run({
      date,
      scope: "player:devplayer",
      payload: JSON.stringify(player),
      now,
    });

    const players = [adminPlayer, player];
    const world = {
      date,
      scope: "world",
      activePlayerCount: players.length,
      totalSessions: players.reduce((n, p) => n + p.events.sessionsCount, 0),
      totalDeaths: players.reduce((n, p) => n + p.events.deathsCount, 0),
      totalAdvancements: players.reduce(
        (n, p) => n + p.events.advancementsEarned.length,
        0,
      ),
      totalBroadcasts: isLatest ? 1 : 0,
      topPlaytime: players
        .map((p) => ({
          mcUsername: p.mcUsername,
          mcUsernameLower: p.mcUsernameLower,
          deltaTicks: p.deltas?.playTimeTicks ?? 0,
        }))
        .filter((e) => e.deltaTicks > 0)
        .sort((a, b) => b.deltaTicks - a.deltaTicks)
        .slice(0, 3),
      topAdvancements: players
        .map((p) => ({
          mcUsername: p.mcUsername,
          mcUsernameLower: p.mcUsernameLower,
          count: p.events.advancementsEarned.length,
        }))
        .filter((e) => e.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 3),
      notableEvents: dayOffset < 5
        ? [
            {
              kind: dayOffset === 0 ? ("broadcast" as const) : ("death" as const),
              ts: `${date}T20:00:00.000Z`,
              payload:
                dayOffset === 0
                  ? { text: "Community build night starts at 8pm UTC" }
                  : {
                      mcUsername: dayOffset % 2 ? "DevAdmin" : "DevPlayer",
                      text:
                        dayOffset % 2
                          ? "DevAdmin discovered that elytra and mountains do not always agree"
                          : "DevPlayer tried to swim in lava",
                    },
            },
          ]
        : [],
    };
    insert.run({
      date,
      scope: "world",
      payload: JSON.stringify(world),
      now,
    });
  }
}

function buildPlayerSummary(args: {
  date: string;
  isLatest: boolean;
  username: string;
  uuid: string;
  playtime: number;
  deaths: number;
  mobs: number;
  distanceCm: number;
  blocks: number;
  dayOffset: number;
}) {
  const { date, isLatest, username, uuid, dayOffset } = args;
  const advancementKeys = [
    "minecraft:story/mine_diamond",
    "minecraft:adventure/adventuring_time",
    "minecraft:nether/find_fortress",
    "minecraft:end/elytra",
    "minecraft:husbandry/plant_seed",
  ];
  const advancementKey = dayOffset < advancementKeys.length
    ? advancementKeys[(dayOffset + (username === "DevPlayer" ? 1 : 0)) % advancementKeys.length]
    : null;
  return {
    date,
    scope: `player:${username.toLowerCase()}` as const,
    mcUsername: username,
    mcUsernameLower: username.toLowerCase(),
    mcUuid: uuid,
    totals: {
      playTimeTicks: args.playtime,
      deaths: args.deaths,
      mobKills: args.mobs,
      distanceCm: args.distanceCm,
      blocksMined: args.blocks,
    },
    deltas: {
      playTimeTicks: isLatest ? 72_000 : 24_000 + (dayOffset % 4) * 12_000,
      deaths: dayOffset % 4 === 1 ? 1 : 0,
      mobKills: 2 + (dayOffset % 5),
      distanceCm: 60_000 + (dayOffset % 4) * 35_000,
      blocksMined: 40 + (dayOffset % 5) * 28,
    },
    events: {
      sessionsCount: isLatest ? 2 : 1,
      deathsCount: dayOffset % 4 === 1 ? 1 : 0,
      advancementsEarned: advancementKey
        ? [
            {
              key: advancementKey,
              ts: `${date}T15:20:00.000Z`,
            },
          ]
        : [],
      notableEvents: [],
    },
  };
}

function formatUtcDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function seedWaypoints(
  sqlite: Database.Database,
  adminUserId: string,
  now: number,
): void {
  const insert = sqlite.prepare(
    `INSERT INTO waypoints
       (id, name, note, map_id, x, y, z, icon, visibility, created_by_user_id, created_at, updated_at)
     VALUES (@id, @name, @note, @mapId, @x, @y, @z, @icon, @visibility, @creator, @now, @now)
     ON CONFLICT(id) DO NOTHING`,
  );
  insert.run({
    id: "debug-wp-spawn",
    name: "Spawn rail station",
    note: "Main hub. Free chests to the south.",
    mapId: "world",
    x: 0,
    y: 64,
    z: 0,
    icon: "spawn",
    visibility: "public",
    creator: adminUserId,
    now,
  });
  insert.run({
    id: "debug-wp-base",
    name: "Mountain base",
    note: null,
    mapId: "world",
    x: 312,
    y: 102,
    z: -88,
    icon: "base",
    visibility: "public",
    creator: adminUserId,
    now,
  });
}

function upsertWorldsMetadata(sqlite: Database.Database, now: number): void {
  const exists = sqlite
    .prepare("SELECT 1 AS one FROM worlds WHERE name = 'world' LIMIT 1")
    .get();
  if (exists) return;
  sqlite
    .prepare(
      `INSERT INTO worlds (name, description, fields_json, created_at)
       VALUES ('world', @description, @fields, @now)`,
    )
    .run({
      description:
        "A laid-back semi-survival world for the home crew. Builders welcome — keep the spawn area lit and don't grief the rail station.",
      fields: JSON.stringify([
        { label: "Theme", value: "Cozy survival" },
        { label: "Started", value: "2026-03-12" },
        { label: "House rules", value: "No griefing · Lock chests with /trust" },
      ]),
      now,
    });
}

function upsertAtlasListing(sqlite: Database.Database, now: number): void {
  // `enabled` tracks the launch mode (BEACON_DEV_ATLAS, set by beacon-dev.sh):
  //   - with a local Atlas (BEACON_DEV_ATLAS=1): enabled — the Atlas on :3100 is up, so
  //     the homepage NetworkHero resolves and lights this beacon. This beacon's
  //     identity now lives in env (BEACON_AUTH_CLIENT_ID `dev-beacon-client` /
  //     BEACON_AUTH_CLIENT_SECRET `dev-beacon-secret`), registered with the
  //     Atlas by its own debug seed; the slug below joins into the directory
  //     feed for the home globe.
  //   - beacon only (the default): disabled — no Atlas is running, so the
  //     listing reads as "not on the Atlas yet" and admins get the invite
  //     banner instead of a hero pointing at nothing.
  //
  // The local row is just the publisher gate + cached slug; the Atlas URL lives
  // in env (BEACON_ATLAS_URL / BEACON_ATLAS_INTERNAL_URL).
  //
  // Unlike most settings rows this one is upserted (not no-op-if-exists) so it
  // always reflects the current launch mode rather than whichever mode first
  // created the .beacon-dev state.
  const listing = {
    enabled: process.env.BEACON_DEV_ATLAS === "1",
    slug: "beacon-dev",
    // Opt the dev beacon into publishing its interactive map so `just dev`
    // exercises the federated Vantage stream → Atlas viewer path end to end.
    publishMap: process.env.BEACON_DEV_ATLAS === "1",
  };
  const exists = sqlite
    .prepare("SELECT 1 AS one FROM settings WHERE key = ? LIMIT 1")
    .get(ATLAS_LISTING_KEY);
  if (exists) {
    sqlite
      .prepare(
        "UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ?",
      )
      .run(JSON.stringify(listing), now, ATLAS_LISTING_KEY);
    return;
  }
  sqlite
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)`,
    )
    .run(ATLAS_LISTING_KEY, JSON.stringify(listing), now);
}

// A ready-to-Play default loadout so `just dev` ships a current loadout (the
// "always exactly one active loadout" invariant) AND a launcher Play target: a
// shared Fabric pack the Beacon Launcher can resolve + boot to the menu. No-op
// if the operator already has loadouts.
function upsertDefaultLoadout(sqlite: Database.Database, now: number): void {
  const exists = sqlite.prepare("SELECT 1 AS one FROM loadouts LIMIT 1").get();
  if (exists) return;

  // The ACTIVE loadout is the dev server's desired state (loadouts as the source
  // of truth), so its TYPE/VERSION/DIFFICULTY must match what scripts/beacon-dev.sh
  // boots (FABRIC 26.3, DIFFICULTY normal) — otherwise the first config edit
  // would re-apply a mismatched env (a surprise downgrade/loader switch). Fabric
  // also keeps it a valid launcher Play target.
  const active = buildLoadout(
    {
      name: "Dev Fabric",
      description: "Seeded dev loadout — matches the running dev server; Fabric so the launcher can Play it.",
      worldName: "world",
      env: { TYPE: "FABRIC", VERSION: "26.3", DIFFICULTY: "normal" },
      modsEnv: "",
      createdByUserId: null,
      clientLoaderVersion: "0.20.1",
      shared: true,
      clientMods: [],
    },
    { id: "lo-dev-default", createdAt: now, now },
  );

  // A second, NON-active loadout so "activate a different loadout" is one click.
  // Same loader + version as the active one, so activating it is a clean recreate
  // (just a DIFFICULTY/MOTD change), not a loader/version swap.
  const alternate = buildLoadout(
    {
      name: "Dev Fabric — Peaceful",
      description: "Seeded alternate loadout — peaceful difficulty; activate to test the swap.",
      worldName: "world",
      env: { TYPE: "FABRIC", VERSION: "26.3", DIFFICULTY: "peaceful", MOTD: "Beacon Dev (Peaceful)" },
      modsEnv: "",
      createdByUserId: null,
      clientLoaderVersion: "0.20.1",
      shared: true,
      clientMods: [],
    },
    { id: "lo-dev-peaceful", createdAt: now, now },
  );

  const insertLoadout = sqlite.prepare(
    `INSERT INTO loadouts
       (id, name, description, world_name, env_json, mods_env,
        client_mods_json, client_loader_version, shared, client_pack_name,
        client_pack_summary, client_pack_hash, created_at, updated_at,
        created_by_user_id)
     VALUES (@id, @name, @description, @worldName, @envJson, @modsEnv,
        @clientModsJson, @clientLoaderVersion, @shared, @clientPackName,
        @clientPackSummary, @clientPackHash, @createdAt, @updatedAt,
        @createdByUserId)`,
  );
  for (const loadout of [active, alternate]) {
    insertLoadout.run({
      id: loadout.id,
      name: loadout.name,
      description: loadout.description,
      worldName: loadout.worldName,
      envJson: JSON.stringify(loadout.env),
      modsEnv: loadout.modsEnv,
      clientModsJson: JSON.stringify(loadout.clientMods),
      clientLoaderVersion: loadout.clientLoaderVersion,
      shared: loadout.shared ? 1 : 0,
      clientPackName: loadout.clientPackName,
      clientPackSummary: loadout.clientPackSummary,
      clientPackHash: loadout.clientPackHash,
      createdAt: loadout.createdAt,
      updatedAt: loadout.updatedAt,
      createdByUserId: loadout.createdByUserId,
    });
  }
  const insertSetting = sqlite.prepare(
    "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
  );
  insertSetting.run("mc.activeLoadoutId", JSON.stringify(active.id), now);
  // The seeded active loadout matches what scripts/beacon-dev.sh boots, so it
  // doubles as the applied baseline: snapshot + last-applied cache. Without
  // these, player surfaces would serve pre-apply edits and the loadouts page
  // would report the compose env as out-of-band drift until the first apply.
  insertSetting.run("mc.appliedLoadout", JSON.stringify(active), now);
  insertSetting.run("mc.managedEnv", JSON.stringify(active.env), now);
}

main().catch((err) => {
  console.error("[beacon-dev-seed] FAILED:", err);
  process.exit(1);
});
