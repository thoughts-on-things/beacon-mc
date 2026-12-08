// pumpkin.toml from Beacon's declared settings.
//
// Pumpkin has no server.properties and reads no environment: everything lives
// in `pumpkin.toml` in its working directory. Beacon keeps declaring settings
// the same way for every server (the managed env keys behind the settings
// form), and on the Pumpkin runtime this file is where they land. The recreate
// writes it in the stopped window, the way the itzg entrypoint writes
// server.properties from env on boot.
//
// Only the keys Beacon owns are written; the rest of the operator's file is
// kept (Pumpkin fills missing keys with its defaults and writes them back).
// Beacon's invariants are enforced on every write, as ENFORCED_ENV does for
// itzg: online mode, the allowlist, no query port, and the Management Protocol
// listener admin-rpc drives the server through.

import { randomInt } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { parse, stringify, type TomlTable } from "smol-toml";

export const PUMPKIN_CONFIG_FILE = "pumpkin.toml";
// MSMP listens inside the compose network only: the port is never published,
// and only admin-rpc holds the secret.
export const PUMPKIN_MANAGEMENT_PORT = 25585;

const SECRET_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const SECRET_RE = /^[A-Za-z0-9]{40}$/;

type SettingRule = {
  path: readonly string[];
  value: (raw: string) => string | number | boolean | null;
};

const ENUM = (values: readonly string[]) => (raw: string) => {
  const trimmed = raw.trim().toLowerCase();
  const byIndex = /^\d+$/.test(trimmed) ? values[Number(trimmed)] : undefined;
  const match = byIndex ?? values.find((v) => v.toLowerCase() === trimmed);
  return match ?? null;
};
const INT = (min: number, max: number) => (raw: string) => {
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};
const BOOL = (raw: string) => {
  const v = raw.trim().toLowerCase();
  return v === "true" ? true : v === "false" ? false : null;
};
const TEXT = (raw: string) => raw;

// Beacon setting (itzg env key) → pumpkin.toml key. Keys with no Pumpkin
// equivalent are simply not carried over.
const SETTINGS: Readonly<Record<string, SettingRule>> = {
  MOTD: { path: ["networking", "java", "motd"], value: TEXT },
  MAX_PLAYERS: { path: ["networking", "java", "max_players"], value: INT(1, 100_000) },
  VIEW_DISTANCE: { path: ["networking", "java", "view_distance"], value: INT(2, 64) },
  SIMULATION_DISTANCE: { path: ["networking", "java", "simulation_distance"], value: INT(2, 64) },
  DIFFICULTY: { path: ["default_difficulty"], value: ENUM(["Peaceful", "Easy", "Normal", "Hard"]) },
  MODE: { path: ["default_gamemode"], value: ENUM(["Survival", "Creative", "Adventure", "Spectator"]) },
  FORCE_GAMEMODE: { path: ["force_gamemode"], value: BOOL },
  HARDCORE: { path: ["hardcore"], value: BOOL },
  ALLOW_NETHER: { path: ["allow_nether"], value: BOOL },
  SPAWN_PROTECTION: { path: ["spawn_protection"], value: INT(0, 30_000_000) },
  // Pumpkin stores the seed as a string and hashes text seeds like Java does.
  SEED: { path: ["seed"], value: (raw) => (raw.trim() ? raw.trim() : null) },
  LEVEL: { path: ["default_level_name"], value: (raw) => (raw.trim() ? raw.trim() : null) },
};

/** The env keys this renderer reads, for "takes effect on Pumpkin" hints. */
export const PUMPKIN_SETTING_KEYS: readonly string[] = Object.keys(SETTINGS);

export function generateManagementSecret(): string {
  let secret = "";
  for (let i = 0; i < 40; i++) secret += SECRET_ALPHABET[randomInt(SECRET_ALPHABET.length)];
  return secret;
}

/**
 * The pumpkin.toml to write: `existing` (the file on disk, or null) with
 * Beacon's settings and invariants applied. Keeps a valid management secret,
 * so a recreate doesn't rotate it under a connected admin-rpc.
 */
export function renderPumpkinConfig(
  existing: string | null,
  env: Readonly<Record<string, string>>,
  options: { newSecret?: () => string } = {},
): string {
  const config = parseOrEmpty(existing);

  for (const [key, rule] of Object.entries(SETTINGS)) {
    const raw = env[key];
    if (raw === undefined) continue;
    const value = rule.value(raw);
    if (value !== null) setPath(config, rule.path, value);
  }

  const management = table(config, ["networking", "management"]);
  const secret =
    typeof management.secret === "string" && SECRET_RE.test(management.secret)
      ? management.secret
      : (options.newSecret ?? generateManagementSecret)();

  // Invariants: Beacon is the access manager, so the allowlist is always on
  // and enforced, accounts are always verified, and nothing extra listens.
  setPath(config, ["white_list"], true);
  setPath(config, ["enforce_whitelist"], true);
  setPath(config, ["networking", "java", "online_mode"], true);
  setPath(config, ["networking", "java", "encryption"], true);
  setPath(config, ["networking", "query", "enabled"], false);
  // Native Bedrock bypasses Beacon's Xbox sign-in and allowlist identity.
  setPath(config, ["networking", "bedrock", "enabled"], false);
  setPath(config, ["networking", "management", "enabled"], true);
  setPath(config, ["networking", "management", "address"], `0.0.0.0:${PUMPKIN_MANAGEMENT_PORT}`);
  setPath(config, ["networking", "management", "secret"], secret);
  // The console feed and chat bridge tail logs/latest.log.
  setPath(config, ["logging", "enabled"], true);
  setPath(config, ["logging", "file"], "latest.log");

  return stringify(config);
}

/** Reads pumpkin.toml, applies Beacon's settings, and writes it back. */
export async function writePumpkinConfig(
  dataDir: string,
  env: Readonly<Record<string, string>>,
): Promise<string> {
  const file = path.join(dataDir, PUMPKIN_CONFIG_FILE);
  const existing = await fs.readFile(file, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  await fs.writeFile(file, renderPumpkinConfig(existing, env), "utf8");
  return file;
}

/** The management secret Beacon wrote into pumpkin.toml, or null. */
export function readManagementSecret(dataDir: string): string | null {
  try {
    const config = parse(readFileSync(path.join(dataDir, PUMPKIN_CONFIG_FILE), "utf8"));
    const secret = (config.networking as TomlTable | undefined)?.management as TomlTable | undefined;
    return typeof secret?.secret === "string" && SECRET_RE.test(secret.secret) ? secret.secret : null;
  } catch {
    return null;
  }
}

function parseOrEmpty(text: string | null): TomlTable {
  if (!text?.trim()) return {};
  try {
    return parse(text);
  } catch {
    // An unreadable file can't be merged; Beacon's keys plus Pumpkin's
    // defaults rebuild a working one.
    return {};
  }
}

function table(root: TomlTable, keys: readonly string[]): TomlTable {
  let node = root;
  for (const key of keys) {
    const next = node[key];
    if (next === null || typeof next !== "object" || Array.isArray(next) || next instanceof Date) {
      node[key] = {};
    }
    node = node[key] as TomlTable;
  }
  return node;
}

function setPath(root: TomlTable, keys: readonly string[], value: string | number | boolean): void {
  table(root, keys.slice(0, -1))[keys[keys.length - 1]!] = value;
}
