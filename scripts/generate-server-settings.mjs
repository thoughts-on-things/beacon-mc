#!/usr/bin/env node
// Generates the rich server.properties settings catalog that powers the
// admin "Server config" form, by scraping two authoritative sources:
//
//   1. itzg/docker-minecraft-server `docs/configuration/server-properties.md`
//      — the contract for which env var maps to which server.properties key
//      (this is the image Beacon actually runs).
//   2. minecraft.wiki `Server.properties` — the per-property type, default,
//      human description, allowed values, and the "added in version" history.
//
// Output: packages/shared/src/server-properties-catalog.generated.ts
//
// The volatile data (descriptions, defaults, value enums, since-version) is
// scraped so a new Minecraft release is one `pnpm gen:server-settings` away.
// The stable curation (category, label polish, numeric ranges, which fields
// are textareas/selects, which keys to exclude) lives in the maps below, so
// the form's UX doesn't regress when upstream copy changes.
//
// Run: node scripts/generate-server-settings.mjs   (add --offline to reuse
// /tmp caches from a previous run instead of hitting the network).

import { writeFileSync } from "node:fs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const OUT_FILE = join(
  REPO_ROOT,
  "packages",
  "shared",
  "src",
  "server-properties-catalog.generated.ts",
);

const ITZG_URL =
  "https://raw.githubusercontent.com/itzg/docker-minecraft-server/master/docs/configuration/server-properties.md";
const WIKI_URL =
  "https://minecraft.wiki/api.php?action=parse&page=Server.properties&prop=wikitext&format=json&formatversion=2";
const WIKI_PAGE = "https://minecraft.wiki/w/Server.properties";

// ---------------------------------------------------------------------------
// Curation maps (stable; the scrape fills in everything else)
// ---------------------------------------------------------------------------

// itzg env vars for properties that have a *dedicated* (non-mechanical) name.
// Everything else uses the uppercase/underscore mapping in the generic table.
const DEDICATED_ENV_BY_PROPERTY = {
  motd: "MOTD",
  difficulty: "DIFFICULTY",
  gamemode: "MODE",
  "level-seed": "SEED",
  "level-name": "LEVEL",
  "level-type": "LEVEL_TYPE",
  "resource-pack": "RESOURCE_PACK",
  "resource-pack-sha1": "RESOURCE_PACK_SHA1",
  "require-resource-pack": "RESOURCE_PACK_ENFORCE",
};

// Env vars we never surface: they'd break Beacon's control plane (RCON/EULA),
// its fixed port mapping (server/query ports), conflict with Beacon itself
// (the management server API), or name a feature removed from modern MC
// (snooper). Protected keys are also hard-rejected at the verb boundary.
//
// The whitelist keys are excluded for a different reason: Beacon IS the
// access manager (it maintains the allowlist over RCON from /admin/people),
// so the server must always enforce a whitelist. These are forced TRUE at
// every recreate (see ENFORCED_ENV in server-env-spec) and are not a
// user-facing toggle — exposing them would let an admin silently disable
// the entire access model.
const EXCLUDE_ENV = new Set([
  "EULA",
  "ENABLE_RCON",
  "RCON_PASSWORD",
  "RCON_PORT",
  "ENABLE_WHITELIST",
  "ENFORCE_WHITELIST",
  "SERVER_PORT",
  "SERVER_IP",
  "QUERY_PORT",
  "ENABLE_QUERY",
  "SNOOPER_ENABLED",
  "TEXT_FILTERING_CONFIG",
  "TEXT_FILTERING_VERSION",
  "MANAGEMENT_SERVER_ENABLED",
  "MANAGEMENT_SERVER_HOST",
  "MANAGEMENT_SERVER_PORT",
  "MANAGEMENT_SERVER_SECRET",
  "MANAGEMENT_SERVER_ALLOWED_ORIGINS",
  "MANAGEMENT_SERVER_TLS_ENABLED",
  "MANAGEMENT_SERVER_TLS_KEYSTORE",
  "MANAGEMENT_SERVER_TLS_KEYSTORE_PASSWORD",
  // Drops every connection without a listed id, including the image's own
  // health check and Beacon's status ping, so setting it alone makes a healthy
  // server look down and rolls the change back.
  "ALLOWED_CONNECTION_IDS",
]);

const CATEGORY_BY_ENV = {
  // World rules (live: apply to whatever world is loaded)
  MODE: "world",
  DIFFICULTY: "world",
  ALLOW_NETHER: "world",
  SPAWN_PROTECTION: "world",
  ANNOUNCE_PLAYER_ACHIEVEMENTS: "world",
  // World generation (baked in when a world is first generated; owned by
  // the world, not the live server — set on the Worlds page, not here)
  LEVEL: "worldgen",
  SEED: "worldgen",
  LEVEL_TYPE: "worldgen",
  HARDCORE: "worldgen",
  GENERATE_STRUCTURES: "worldgen",
  GENERATOR_SETTINGS: "worldgen",
  // Gameplay
  PVP: "gameplay",
  FORCE_GAMEMODE: "gameplay",
  ALLOW_FLIGHT: "gameplay",
  ENABLE_COMMAND_BLOCK: "gameplay",
  SPAWN_ANIMALS: "gameplay",
  SPAWN_MONSTERS: "gameplay",
  SPAWN_NPCS: "gameplay",
  OP_PERMISSION_LEVEL: "gameplay",
  FUNCTION_PERMISSION_LEVEL: "gameplay",
  PLAYER_IDLE_TIMEOUT: "gameplay",
  MAX_ENTITY_CRAMMING: "gameplay",
  MAX_COMMAND_CHAIN_LENGTH: "gameplay",
  // Performance & limits
  MAX_PLAYERS: "performance",
  VIEW_DISTANCE: "performance",
  SIMULATION_DISTANCE: "performance",
  MAX_WORLD_SIZE: "performance",
  MAX_BUILD_HEIGHT: "performance",
  PAUSE_WHEN_EMPTY_SECONDS: "performance",
  ENTITY_BROADCAST_RANGE_PERCENTAGE: "performance",
  MAX_TICK_TIME: "performance",
  SYNC_CHUNK_WRITES: "performance",
  REGION_FILE_COMPRESSION: "performance",
  // Network & privacy
  ONLINE_MODE: "network",
  ENABLE_STATUS: "network",
  ENFORCE_SECURE_PROFILE: "network",
  PREVENT_PROXY_CONNECTIONS: "network",
  HIDE_ONLINE_PLAYERS: "network",
  ACCEPTS_TRANSFERS: "network",
  BROADCAST_CONSOLE_TO_OPS: "network",
  BROADCAST_RCON_TO_OPS: "network",
  LOG_IPS: "network",
  RATE_LIMIT: "network",
  NETWORK_COMPRESSION_THRESHOLD: "network",
  USE_NATIVE_TRANSPORT: "network",
  STATUS_HEARTBEAT_INTERVAL: "network",
  PREVENT_PROXY: "network",
  ENABLE_LEGACY_STATUS: "network",
  KEY_ROTATION_PERIOD_SECONDS: "network",
  // Presentation
  MOTD: "presentation",
  SERVER_NAME: "presentation",
  BUG_REPORT_LINK: "presentation",
  STATUS_CONTACT_DETAILS: "presentation",
  // Resource pack
  RESOURCE_PACK: "resourcepack",
  RESOURCE_PACK_SHA1: "resourcepack",
  RESOURCE_PACK_ENFORCE: "resourcepack",
  RESOURCE_PACK_PROMPT: "resourcepack",
  RESOURCE_PACK_ID: "resourcepack",
};

// Properties that only take effect when a world is first generated. These
// are owned by the world (the Worlds create flow), not the live server
// config form, where editing them is a silent no-op on an existing world.
// HARDCORE belongs here too: the flag is written into level.dat at world
// creation, so flipping it on a generated world does nothing.
const WORLD_CREATE_ENV = new Set([
  "LEVEL",
  "SEED",
  "LEVEL_TYPE",
  "HARDCORE",
  "GENERATE_STRUCTURES",
  "GENERATOR_SETTINGS",
]);

// Inclusive numeric bounds for integer fields. Bounds the form's number
// inputs and is enforced again at the verb boundary.
const RANGES = {
  SPAWN_PROTECTION: { min: 0, max: 256 },
  OP_PERMISSION_LEVEL: { min: 1, max: 4 },
  FUNCTION_PERMISSION_LEVEL: { min: 1, max: 4 },
  PLAYER_IDLE_TIMEOUT: { min: 0, max: 525600 },
  MAX_ENTITY_CRAMMING: { min: 0, max: 256 },
  MAX_WORLD_SIZE: { min: 1, max: 29999984 },
  MAX_PLAYERS: { min: 1, max: 1000 },
  VIEW_DISTANCE: { min: 3, max: 32 },
  SIMULATION_DISTANCE: { min: 3, max: 32 },
  PAUSE_WHEN_EMPTY_SECONDS: { min: 0, max: 86400 },
  ENTITY_BROADCAST_RANGE_PERCENTAGE: { min: 10, max: 1000 },
  MAX_TICK_TIME: { min: -1, max: 600000 },
  NETWORK_COMPRESSION_THRESHOLD: { min: -1, max: 65536 },
  RATE_LIMIT: { min: 0, max: 1000000 },
  KEY_ROTATION_PERIOD_SECONDS: { min: 0, max: 86400 },
};

// Label polish, mostly to preserve the hand-written labels Beacon shipped
// before this was generated. Anything not listed is humanized from the key.
const LABELS = {
  MODE: "Default gamemode",
  DIFFICULTY: "Difficulty",
  HARDCORE: "Hardcore mode",
  ALLOW_NETHER: "Allow Nether",
  SPAWN_PROTECTION: "Spawn protection radius",
  ANNOUNCE_PLAYER_ACHIEVEMENTS: "Announce advancements",
  LEVEL: "World name",
  SEED: "Level seed",
  LEVEL_TYPE: "World type",
  GENERATE_STRUCTURES: "Generate structures",
  GENERATOR_SETTINGS: "Generator settings (JSON)",
  PVP: "Player vs. player combat",
  FORCE_GAMEMODE: "Force default gamemode",
  ALLOW_FLIGHT: "Allow flight",
  ENABLE_COMMAND_BLOCK: "Enable command blocks",
  SPAWN_ANIMALS: "Spawn animals",
  SPAWN_MONSTERS: "Spawn monsters",
  SPAWN_NPCS: "Spawn villagers",
  OP_PERMISSION_LEVEL: "Operator permission level",
  FUNCTION_PERMISSION_LEVEL: "Function permission level",
  PLAYER_IDLE_TIMEOUT: "Idle kick timeout (minutes)",
  MAX_ENTITY_CRAMMING: "Max entity cramming",
  MAX_PLAYERS: "Max players",
  VIEW_DISTANCE: "View distance (chunks)",
  SIMULATION_DISTANCE: "Simulation distance (chunks)",
  MAX_WORLD_SIZE: "Max world size (blocks)",
  PAUSE_WHEN_EMPTY_SECONDS: "Pause when empty (seconds)",
  ENTITY_BROADCAST_RANGE_PERCENTAGE: "Entity broadcast range (%)",
  MAX_TICK_TIME: "Watchdog max tick time (ms)",
  SYNC_CHUNK_WRITES: "Synchronous chunk writes",
  ONLINE_MODE: "Online mode",
  ENABLE_STATUS: "Reply to status pings",
  ENABLE_LEGACY_STATUS: "Reply to pre-1.7 status pings",
  KEY_ROTATION_PERIOD_SECONDS: "Encryption key rotation (seconds)",
  ENFORCE_SECURE_PROFILE: "Require signed chat",
  PREVENT_PROXY_CONNECTIONS: "Block proxy connections",
  HIDE_ONLINE_PLAYERS: "Hide online players",
  BROADCAST_CONSOLE_TO_OPS: "Echo console to ops",
  BROADCAST_RCON_TO_OPS: "Echo RCON to ops",
  NETWORK_COMPRESSION_THRESHOLD: "Network compression threshold",
  MOTD: "MOTD",
  SERVER_NAME: "Server name",
  STATUS_CONTACT_DETAILS: "Contact details",
  RESOURCE_PACK: "Resource pack URL",
  RESOURCE_PACK_SHA1: "Resource pack SHA-1",
  RESOURCE_PACK_ENFORCE: "Require the pack",
  RESOURCE_PACK_PROMPT: "Prompt message",
};

// Type fallbacks for properties the wiki Keys table omits (it carries a
// "missing information" banner and skips many common/legacy keys). Without
// these they'd scrape as plain strings and render as text inputs.
const TYPE_OVERRIDES = {
  ALLOW_NETHER: "boolean",
  ANNOUNCE_PLAYER_ACHIEVEMENTS: "boolean",
  ENABLE_COMMAND_BLOCK: "boolean",
  PVP: "boolean",
  SPAWN_ANIMALS: "boolean",
  SPAWN_MONSTERS: "boolean",
  SPAWN_NPCS: "boolean",
  MAX_ENTITY_CRAMMING: "integer",
  MAX_COMMAND_CHAIN_LENGTH: "integer",
  MAX_BUILD_HEIGHT: "integer",
  MAX_FUNCTION_CHAIN_DEPTH: "integer",
  MAX_NEIGHBORS: "integer",
  ENABLE_LEGACY_STATUS: "boolean",
  KEY_ROTATION_PERIOD_SECONDS: "integer",
};

// Vanilla defaults for keys the wiki example block omits.
const DEFAULT_OVERRIDES = {
  PVP: "TRUE",
  ALLOW_NETHER: "TRUE",
  SPAWN_ANIMALS: "TRUE",
  SPAWN_MONSTERS: "TRUE",
  SPAWN_NPCS: "TRUE",
  ENABLE_COMMAND_BLOCK: "FALSE",
  ANNOUNCE_PLAYER_ACHIEVEMENTS: "TRUE",
  ENABLE_LEGACY_STATUS: "TRUE",
  KEY_ROTATION_PERIOD_SECONDS: "60",
};

// "Added in version" for recent keys the wiki History section misses (it
// carries a "missing information" banner). Surfaced as the version badge in
// the form, so worth filling for the keys most likely to predate a server.
const SINCE_OVERRIDES = {
  PAUSE_WHEN_EMPTY_SECONDS: "1.21.2",
  ACCEPTS_TRANSFERS: "1.20.5",
  LOG_IPS: "1.20.2",
  BUG_REPORT_LINK: "1.21",
  ENABLE_LEGACY_STATUS: "26.4",
  KEY_ROTATION_PERIOD_SECONDS: "26.4",
  STATUS_CONTACT_DETAILS: "26.4",
};

// "Removed in version" for keys the wiki History section misses. A removed
// setting is a dead knob on newer servers: the forms hide/badge it via
// `removedInMinecraft`. These mirror (and on regeneration supersede) the
// GENERATED_OVERLAY in server-settings-catalog.ts.
const REMOVED_OVERRIDES = {
  // Replaced by the announceAdvancements gamerule.
  ANNOUNCE_PLAYER_ACHIEVEMENTS: "1.12",
  // World height moved to dimension settings; the property was dropped.
  MAX_BUILD_HEIGHT: "1.17",
  // Removed from server.properties (mob spawning is gamerule-driven).
  SPAWN_ANIMALS: "1.21.2",
  SPAWN_NPCS: "1.21.2",
  // Replaced by game rules.
  PVP: "1.21.9",
  ALLOW_NETHER: "1.21.9",
  SPAWN_MONSTERS: "1.21.9",
  ENABLE_COMMAND_BLOCK: "1.21.9",
  MAX_ENTITY_CRAMMING: "1.11",
  MAX_COMMAND_CHAIN_LENGTH: "1.12",
};

// Short, hand-written descriptions for the headline fields where the scraped
// wiki copy is too long, too terse, or omits the operational nuance that
// matters when running under Beacon. Everything else uses the scraped text.
const DESCRIPTIONS = {
  PAUSE_WHEN_EMPTY_SECONDS:
    "Stop ticking the world after it's been empty this long, freeing CPU until someone joins. 0 never pauses.",
  ONLINE_MODE:
    "Verify players against Mojang auth. Disabling allows cracked clients: not recommended.",
  ENABLE_STATUS:
    'Reply to server-list status pings (MOTD, version, player count). Turning it off is "stealth mode": the server stops answering pings, so scanners and server-list crawlers can\'t fingerprint it — but players\' multiplayer lists show it as offline, though they can still connect directly by address.',
  ENFORCE_SECURE_PROFILE:
    "Only let players with a Mojang-signed chat profile join. Disabling allows unsigned chat.",
  SYNC_CHUNK_WRITES:
    "Flush chunk saves to disk immediately. Safer; turning it off can reduce I/O stalls.",
  LEVEL: "Folder the active world loads from.",
  SEED: "Seed for a newly generated world. Leave empty for random.",
  OP_PERMISSION_LEVEL:
    "Permission level (1-4) granted to ops. Level 4 grants every server command.",
  ENABLE_LEGACY_STATUS:
    "Answer server-list pings from clients older than Minecraft 1.7. Scanners use them too, so turning it off is safe for modern players. Needs status pings on.",
  KEY_ROTATION_PERIOD_SECONDS:
    "How often the server replaces the key it uses to encrypt new connections. 0 makes a new key for every connection.",
  STATUS_CONTACT_DETAILS:
    "How to reach the server's owner, sent with the server-list status. Anyone who can ping the server can read it.",
  // Common keys the wiki Keys table omits.
  ALLOW_NETHER: "Allow players to travel to the Nether.",
  ANNOUNCE_PLAYER_ACHIEVEMENTS: "Broadcast advancement messages to all players.",
  ENABLE_COMMAND_BLOCK: "Enable command blocks in the world.",
  PVP: "Allow players to damage each other.",
  SPAWN_ANIMALS: "Allow passive animals to spawn.",
  SPAWN_MONSTERS: "Allow hostile monsters to spawn.",
  SPAWN_NPCS: "Allow villagers to spawn in generated villages.",
  MAX_ENTITY_CRAMMING:
    "Entities allowed to occupy one block before they take damage. 0 disables.",
};

// Force these to be multi-line textareas regardless of scraped type.
const TEXTAREA_ENV = new Set(["MOTD", "GENERATOR_SETTINGS", "RESOURCE_PACK_PROMPT"]);

// maxLength for text/textarea inputs.
const MAXLEN = {
  MOTD: 200,
  GENERATOR_SETTINGS: 2048,
  RESOURCE_PACK: 512,
  RESOURCE_PACK_SHA1: 40,
  RESOURCE_PACK_PROMPT: 256,
  RESOURCE_PACK_ID: 64,
  SERVER_NAME: 64,
  LEVEL: 64,
  SEED: 128,
  BUG_REPORT_LINK: 512,
  STATUS_CONTACT_DETAILS: 256,
};

// Curated <select> option sets where the scraped enum is messy or version
// dependent. Keyed by env var.
const SELECT_OPTIONS = {
  MODE: [
    { value: "survival", label: "Survival" },
    { value: "creative", label: "Creative" },
    { value: "adventure", label: "Adventure" },
    { value: "spectator", label: "Spectator" },
  ],
  DIFFICULTY: [
    { value: "peaceful", label: "Peaceful" },
    { value: "easy", label: "Easy" },
    { value: "normal", label: "Normal" },
    { value: "hard", label: "Hard" },
  ],
  LEVEL_TYPE: [
    { value: "minecraft:normal", label: "Normal" },
    { value: "minecraft:flat", label: "Superflat" },
    { value: "minecraft:large_biomes", label: "Large biomes" },
    { value: "minecraft:amplified", label: "Amplified" },
    { value: "minecraft:single_biome_surface", label: "Single biome" },
  ],
};

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------

async function cachedFetch(url, cacheName, offline) {
  const cache = join("/tmp", cacheName);
  if (offline && existsSync(cache)) {
    return readFile(cache, "utf8");
  }
  const res = await fetch(url, {
    redirect: "follow",
    headers: {
      "user-agent":
        "beacon-server-settings-generator/1.0 (+https://github.com/; contact: dev)",
    },
  });
  if (!res.ok) throw new Error(`fetch ${url}: HTTP ${res.status}`);
  const text = await res.text();
  await writeFile(cache, text, "utf8").catch(() => {});
  return text;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

// itzg's generic "Other server property mappings" table: | ENV | [prop](url) |
function parseItzgMapping(md) {
  const out = {}; // property -> env
  const re = /^\|\s*([A-Z][A-Z0-9_]+)\s*\|\s*\[([a-z0-9.\-]+)\]\([^)]+\)/gm;
  let m;
  while ((m = re.exec(md))) out[m[2]] = m[1];
  return out;
}

// The example server.properties block: authoritative defaults per property.
function parseWikiDefaults(wikitext, propertySet) {
  const out = {};
  for (const line of wikitext.split("\n")) {
    const m = line.match(/^([a-z0-9.\-]+)=(.*)$/);
    if (!m) continue;
    const key = m[1];
    if (!propertySet.has(key)) continue;
    // Unescape wiki-escaped colons (e.g. minecraft\:normal).
    out[key] = m[2].replace(/\\:/g, ":").trim();
  }
  return out;
}

// The ===Keys=== wikitable: per-property type, default, description, enum
// value bullets, and {{upcoming|...}} markers.
function parseWikiKeys(wikitext) {
  const start = wikitext.indexOf("===Keys===");
  if (start < 0) throw new Error("wiki: ===Keys=== section not found");
  const end = wikitext.indexOf("\n|}", start);
  const table = wikitext.slice(start, end);
  const rows = table.split(/\n\|- /).slice(1);
  const out = {}; // property -> { type, defaultCell, description, options, upcoming }
  for (const row of rows) {
    const idm = row.match(/id="([^"]+)"/);
    if (!idm) continue;
    const property = idm[1];
    const lines = row.split("\n");
    const cellIdx = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("|")) cellIdx.push(i);
    }
    if (cellIdx.length < 4) continue;
    const keyCell = lines[cellIdx[0]];
    const typeCell = lines[cellIdx[1]].replace(/^\|/, "");
    const defaultCell = lines[cellIdx[2]].replace(/^\|/, "");
    // Description spans from the 4th cell line to the end of the row.
    const descBlock = lines.slice(cellIdx[3]);
    descBlock[0] = descBlock[0].replace(/^\|/, "");

    const upm = keyCell.match(/\{\{upcoming\|(?:JE )?([^}|]+)\}\}/i);
    const upcoming = upm ? upm[1].trim() : null;

    const mainLines = [];
    const options = [];
    for (const raw of descBlock) {
      const l = raw.trim();
      if (l.startsWith(":")) {
        const om = l.match(/^:+\s*'''([^']+)'''/);
        if (om) {
          const value = om[1].trim();
          if (/^[A-Za-z0-9_:.\-]+$/.test(value) && value.length < 40) {
            options.push(value);
          }
        }
      } else if (options.length === 0) {
        mainLines.push(raw);
      }
    }

    out[property] = {
      type: cleanText(typeCell).toLowerCase().split(/[\s,/]/)[0],
      defaultCell: cleanText(defaultCell),
      description: cleanText(mainLines.join(" ")),
      options,
      upcoming,
    };
  }
  return out;
}

// The ==History== HistoryTable: first version that "Added {{cd|prop}}", and
// the first that "Removed {{cd|prop}}".
function parseWikiHistory(wikitext) {
  const start = wikitext.search(/==\s*History\s*==/i);
  if (start < 0) return { added: {}, removed: {} };
  const section = wikitext.slice(start);
  const added = {}; // property -> raw version label
  const removed = {}; // property -> raw version label
  // Each version entry: {{HistoryLine||<version>|<body...>}}
  const re = /\{\{HistoryLine\|\|([^|{}]+)\|/g;
  let m;
  const marks = [];
  while ((m = re.exec(section))) marks.push({ version: m[1].trim(), at: m.index });
  for (let i = 0; i < marks.length; i++) {
    const body = section.slice(
      marks[i].at,
      i + 1 < marks.length ? marks[i + 1].at : undefined,
    );
    for (const cm of body.matchAll(/(?:Added|Renamed[^.]*?to)\s+\{\{cd\|([a-z0-9.\-]+)\}\}/g)) {
      const prop = cm[1];
      if (!(prop in added)) added[prop] = marks[i].version; // first = introduced
    }
    for (const cm of body.matchAll(/Removed\s+\{\{cd\|([a-z0-9.\-]+)\}\}/g)) {
      const prop = cm[1];
      if (!(prop in removed)) removed[prop] = marks[i].version;
    }
  }
  return { added, removed };
}

// Strip wiki markup down to plain prose.
function cleanText(s) {
  let t = s;
  t = t.replace(/\{\{(?:cd|code|samp|tag)\|([^}|]+)(?:\|[^}]*)?\}\}/gi, "$1");
  t = t.replace(/\{\{[^}]*\}\}/g, ""); // drop remaining templates
  t = t.replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, "$1"); // [[a|b]] -> b
  t = t.replace(/\[\[([^\]]+)\]\]/g, "$1"); // [[a]] -> a
  t = t.replace(/\[(?:https?:)[^\s\]]+\s+([^\]]+)\]/g, "$1"); // [url text] -> text
  t = t.replace(/<\/?[^>]+>/g, ""); // html tags
  t = t.replace(/'''?/g, ""); // bold/italic
  t = t.replace(/&nbsp;/g, " ");
  t = t.replace(/\s+/g, " ").trim();
  t = t.replace(/\s+([.,;])/g, "$1"); // drop space left by a stripped template
  t = t.replace(/([.;:,])(?=[A-Z])/g, "$1 "); // re-space run-together sentences
  t = t.replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
  return t;
}

// Take the first sentence (or two) and cap the length so descriptions stay
// scannable in the form.
function shortDescription(s, max = 200) {
  if (!s) return "";
  let out = s;
  const firstStop = out.indexOf(". ");
  if (firstStop > 40 && firstStop < max) out = out.slice(0, firstStop + 1);
  if (out.length > max) out = out.slice(0, max - 1).trimEnd() + "…";
  return out;
}

function humanizeLabel(property) {
  return property
    .replace(/[.\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function humanizeOption(value) {
  const v = value.includes(":") ? value.split(":").pop() : value;
  return v
    .replace(/[_\-]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// "1.21.2" / "server 1.6" / "23w31a" -> a release string we care to show.
// Only modern (>= 1.13) releases are surfaced; ancient/universal properties
// and snapshot-only labels return null so the UI stays quiet for them.
function normalizeSince(raw) {
  if (!raw) return null;
  const m = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major !== 1) return null;
  if (minor < 13) return null;
  return m[3] ? `${m[1]}.${m[2]}.${m[3]}` : `${m[1]}.${m[2]}`;
}

// Removal versions keep every release (a 1.12 removal matters precisely
// BECAUSE it's old — the knob is dead on everything since), including the
// year-based 25.x/26.x line. Snapshot-only labels still return null.
function normalizeRemoved(raw) {
  if (!raw) return null;
  const m = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return m[3] ? `${m[1]}.${m[2]}.${m[3]}` : `${m[1]}.${m[2]}`;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

function buildKind(env, wiki) {
  if (SELECT_OPTIONS[env]) {
    return { type: "select", options: SELECT_OPTIONS[env] };
  }
  const type = TYPE_OVERRIDES[env] ?? wiki?.type ?? "string";
  if (type === "boolean") {
    return { type: "boolean", trueValue: "TRUE", falseValue: "FALSE" };
  }
  if (type === "integer" || type === "int") {
    return { type: "number" };
  }
  if (wiki?.options && wiki.options.length >= 2) {
    return {
      type: "select",
      options: wiki.options.map((v) => ({ value: v, label: humanizeOption(v) })),
    };
  }
  const maxLength = MAXLEN[env];
  if (TEXTAREA_ENV.has(env)) return { type: "textarea", maxLength };
  return { type: "text", maxLength };
}

function buildDefault(env, property, wiki, defaults, kind) {
  let raw = defaults[property] ?? wiki?.defaultCell ?? DEFAULT_OVERRIDES[env] ?? "";
  if (/^(blank|empty|none|''?blank''?)$/i.test(raw)) raw = "";
  if (kind.type === "boolean") {
    if (/^true$/i.test(raw)) return "TRUE";
    if (/^false$/i.test(raw)) return "FALSE";
  }
  return raw;
}

function buildDescription(env, wiki) {
  if (DESCRIPTIONS[env]) return DESCRIPTIONS[env];
  return shortDescription(wiki?.description ?? "");
}

function tsString(s) {
  return JSON.stringify(s ?? "");
}

function serializeKind(kind) {
  if (kind.type === "select") {
    const opts = kind.options
      .map((o) => `{ value: ${tsString(o.value)}, label: ${tsString(o.label)} }`)
      .join(", ");
    return `{ type: "select", options: [${opts}] }`;
  }
  if (kind.type === "boolean") {
    return `{ type: "boolean", trueValue: "TRUE", falseValue: "FALSE" }`;
  }
  if (kind.type === "number") return `{ type: "number" }`;
  const ml = kind.maxLength !== undefined ? `, maxLength: ${kind.maxLength}` : "";
  return `{ type: ${tsString(kind.type)}${ml} }`;
}

function serializeEntry(e) {
  const parts = [`envKey: ${tsString(e.envKey)}`, `property: ${tsString(e.property)}`];
  parts.push(`label: ${tsString(e.label)}`);
  if (e.description) parts.push(`description: ${tsString(e.description)}`);
  parts.push(`category: ${tsString(e.category)}`);
  parts.push(`kind: ${serializeKind(e.kind)}`);
  if (e.mcDefault !== undefined && e.mcDefault !== "")
    parts.push(`mcDefault: ${tsString(e.mcDefault)}`);
  if (e.range) {
    const r = [];
    if (e.range.min !== undefined) r.push(`min: ${e.range.min}`);
    if (e.range.max !== undefined) r.push(`max: ${e.range.max}`);
    parts.push(`range: { ${r.join(", ")} }`);
  }
  if (e.sinceMinecraft) parts.push(`sinceMinecraft: ${tsString(e.sinceMinecraft)}`);
  if (e.removedInMinecraft)
    parts.push(`removedInMinecraft: ${tsString(e.removedInMinecraft)}`);
  if (e.upcoming) parts.push(`upcoming: ${tsString(e.upcoming)}`);
  if (e.appliesAt) parts.push(`appliesAt: ${tsString(e.appliesAt)}`);
  if (e.docsUrl) parts.push(`docsUrl: ${tsString(e.docsUrl)}`);
  return `  { ${parts.join(", ")} },`;
}

async function main() {
  const offline = process.argv.includes("--offline");
  process.stdout.write("Fetching itzg server-properties.md…\n");
  const itzgMd = await cachedFetch(ITZG_URL, "itzg-server-properties.md", offline);
  process.stdout.write("Fetching minecraft.wiki Server.properties…\n");
  const wikiJson = await cachedFetch(WIKI_URL, "mcwiki-server-properties.json", offline);
  const wikitext = JSON.parse(wikiJson).parse.wikitext;

  // property -> env: dedicated names first, then the generic table.
  const propToEnv = { ...DEDICATED_ENV_BY_PROPERTY, ...parseItzgMapping(itzgMd) };
  // (DEDICATED overrides generic only where keys collide; spread order keeps
  //  the generic table authoritative for everything it lists.)
  for (const [prop, env] of Object.entries(DEDICATED_ENV_BY_PROPERTY)) {
    propToEnv[prop] = env;
  }

  const wikiKeys = parseWikiKeys(wikitext);
  const propertySet = new Set([
    ...Object.keys(propToEnv),
    ...Object.keys(wikiKeys),
  ]);
  // Defaults live in the Java Edition example block, which sits before the
  // ===Keys=== table. A second example further down the page uses different
  // (Bedrock) values, so scope the scan to avoid clobbering Java defaults.
  const javaDefaultsScope = wikitext.slice(0, wikitext.indexOf("===Keys==="));
  const defaults = parseWikiDefaults(javaDefaultsScope, propertySet);
  const history = parseWikiHistory(wikitext);

  const entries = [];
  for (const [property, env] of Object.entries(propToEnv)) {
    if (EXCLUDE_ENV.has(env)) continue;
    const wiki = wikiKeys[property];
    const kind = buildKind(env, wiki);
    const entry = {
      envKey: env,
      property,
      label: LABELS[env] ?? humanizeLabel(property),
      description: buildDescription(env, wiki),
      category: CATEGORY_BY_ENV[env] ?? "advanced",
      kind,
      mcDefault: buildDefault(env, property, wiki, defaults, kind),
      range: RANGES[env],
      sinceMinecraft:
        SINCE_OVERRIDES[env] ?? normalizeSince(history.added[property]),
      removedInMinecraft:
        REMOVED_OVERRIDES[env] ?? normalizeRemoved(history.removed[property]),
      upcoming: wiki?.upcoming ?? null,
      appliesAt: WORLD_CREATE_ENV.has(env) ? "world-create" : "live",
      docsUrl: `${WIKI_PAGE}#${property}`,
    };
    entries.push(entry);
  }

  // Stable order: by category (declaration order below), then label.
  const catOrder = [
    "world",
    "worldgen",
    "gameplay",
    "performance",
    "network",
    "presentation",
    "resourcepack",
    "advanced",
  ];
  entries.sort((a, b) => {
    const c = catOrder.indexOf(a.category) - catOrder.indexOf(b.category);
    if (c !== 0) return c;
    return a.label.localeCompare(b.label);
  });

  const keys = entries.map((e) => e.envKey);
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
  if (dupes.length) throw new Error(`duplicate env keys: ${dupes.join(", ")}`);

  const banner =
    "// AUTO-GENERATED by scripts/generate-server-settings.mjs — do not edit by hand.\n" +
    `// Sources: itzg/docker-minecraft-server server-properties.md + minecraft.wiki Server.properties.\n` +
    `// Regenerate with: pnpm gen:server-settings\n`;

  const body =
    banner +
    `\nimport type { ServerSettingDescriptor } from "./server-settings-catalog.js";\n\n` +
    `// The env-var allowlist as a literal tuple so \`ManagedEnvKey\` keeps its\n` +
    `// string-literal union (the type guard in server-env-spec relies on it).\n` +
    `export const GENERATED_ENV_KEYS = [\n` +
    keys.map((k) => `  ${tsString(k)},`).join("\n") +
    `\n] as const;\n\n` +
    `export const GENERATED_SERVER_PROPERTIES: readonly ServerSettingDescriptor[] = [\n` +
    entries.map(serializeEntry).join("\n") +
    `\n];\n`;

  writeFileSync(OUT_FILE, body, "utf8");
  process.stdout.write(
    `Wrote ${entries.length} settings -> ${OUT_FILE.replace(REPO_ROOT + "/", "")}\n`,
  );
  const withSince = entries.filter((e) => e.sinceMinecraft).length;
  const upcoming = entries.filter((e) => e.upcoming).length;
  process.stdout.write(
    `  ${withSince} carry a since-version, ${upcoming} flagged upcoming.\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`generate-server-settings failed: ${err.stack || err}\n`);
  process.exit(1);
});
