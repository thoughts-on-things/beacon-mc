// Scans Minecraft advancement JSON (`<world>/advancements/*.json` on
// 1.21-era worlds, `<world>/players/advancements/*.json` on 26.1+) and emits
// a single `advancement`
// activity row per completed advancement. Idempotent by construction: the
// dedupe key is `adv:<player-uuid>:<advancement-key>`, so re-running over
// the same directory produces zero new rows. This is also our backfill
// path: a player who earned advancements before the activity pipeline
// existed gets credit on the next scan.
//
// We intentionally skip the per-file mtime cache: the file set is tiny
// (one file per player), reads are cheap, and INSERT OR IGNORE makes the
// no-op case effectively free. If world growth ever changes that math
// we'll add a `mc_file_scan_state` table: until then, simplicity wins.

import { promises as fs } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { mcPlayerPresence } from "@beacon/shared/db";
import { insertActivityEvent } from "@beacon/shared/activity-service";
import type { DB } from "../db/client.js";

// Vanilla advancement files follow a shape like:
//   { "minecraft:story/mine_stone": { "done": true, "criteria": {...}, ... },
//     "DataVersion": 3955 }
// We pull only the top-level keys that look like advancement IDs and whose
// `done` is true. Anything else (DataVersion, malformed entries) is skipped.
export type ParsedAdvancementFile = {
  mcUuid: string;
  completed: Array<{ key: string; completedAt: Date | null }>;
};

export function parseAdvancementJson(
  uuid: string,
  raw: unknown,
): ParsedAdvancementFile {
  const completed: ParsedAdvancementFile["completed"] = [];
  if (!raw || typeof raw !== "object") {
    return { mcUuid: uuid, completed };
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isAdvancementKey(key)) continue;
    if (!value || typeof value !== "object") continue;
    const entry = value as { done?: unknown; criteria?: unknown };
    if (entry.done !== true) continue;
    completed.push({
      key,
      completedAt: pickLatestCriterionTime(entry.criteria),
    });
  }
  return { mcUuid: uuid, completed };
}

// Advancement keys are `<namespace>:<path>`. We require the namespace to
// avoid swallowing fields like `DataVersion` or future top-level metadata.
function isAdvancementKey(key: string): boolean {
  return /^[a-z0-9_.-]+:[a-z0-9_./-]+$/i.test(key);
}

// Per-criterion timestamps look like "2026-05-11 12:34:56 +0000". Most
// advancements have one criterion; recipe advancements have many. The
// "completion time" the player cares about is the latest criterion, since
// that's when the whole thing flipped to done. Failure to parse falls back
// to `null` so the caller can substitute scan-time or filename mtime.
function pickLatestCriterionTime(criteria: unknown): Date | null {
  if (!criteria || typeof criteria !== "object") return null;
  let latest: number | null = null;
  for (const value of Object.values(criteria as Record<string, unknown>)) {
    if (typeof value !== "string") continue;
    const parsed = parseAdvancementTimestamp(value);
    if (parsed === null) continue;
    if (latest === null || parsed > latest) latest = parsed;
  }
  return latest === null ? null : new Date(latest);
}

function parseAdvancementTimestamp(s: string): number | null {
  // Replace the space separator with `T` and the trailing space+offset with
  // an ISO-compatible offset. Mojang's format is stable enough across
  // versions that this targeted munge stays correct.
  const iso = s
    .replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T")
    .replace(/\s+([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

// `<player-uuid>.json`: extract the uuid prefix. Reject anything else so
// stray editor swap files (`.uuid.json.swp`) don't crash the scan.
const ADVANCEMENT_FILENAME = /^([0-9a-fA-F-]{32,36})\.json$/;

export type ScanAdvancementsOptions = {
  db: DB;
  advancementsDir: string;
  now?: () => Date;
};

export type ScanAdvancementsStats = {
  filesScanned: number;
  filesSkipped: number;
  eventsInserted: number;
};

export async function scanAdvancements(
  opts: ScanAdvancementsOptions,
): Promise<ScanAdvancementsStats> {
  const now = opts.now ?? (() => new Date());
  const stats: ScanAdvancementsStats = {
    filesScanned: 0,
    filesSkipped: 0,
    eventsInserted: 0,
  };

  let entries: string[];
  try {
    entries = await fs.readdir(opts.advancementsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return stats;
    throw err;
  }

  // Pre-resolve uuid → username + mtime so the inner loop touches no async
  // surprises. Username may be null when we've never seen the player via
  // RCON: the activity row still records `mcUuid` so a future scan with
  // presence data can render attribution.
  for (const entry of entries) {
    const match = ADVANCEMENT_FILENAME.exec(entry);
    if (!match) {
      stats.filesSkipped++;
      continue;
    }
    const uuid = normalizeUuid(match[1]!);
    const filePath = path.join(opts.advancementsDir, entry);
    let raw: unknown;
    let fileMtime: Date | null = null;
    try {
      const [contents, st] = await Promise.all([
        fs.readFile(filePath, "utf8"),
        fs.stat(filePath),
      ]);
      raw = JSON.parse(contents);
      fileMtime = st.mtime;
    } catch {
      // Malformed JSON or read failures are non-fatal: log volume on a
      // healthy server should be zero. Skipping keeps the scan moving for
      // every other player.
      stats.filesSkipped++;
      continue;
    }

    stats.filesScanned++;
    const parsed = parseAdvancementJson(uuid, raw);
    const presence = await lookupMcUsername(opts.db, uuid);

    for (const completion of parsed.completed) {
      const ts = completion.completedAt ?? fileMtime ?? now();
      const result = insertActivityEvent(opts.db, {
        kind: "advancement",
        ts,
        dedupeKey: `adv:${uuid}:${completion.key}`,
        mcUsername: presence?.mcUsername ?? null,
        mcUuid: uuid,
        payload: { key: completion.key },
      });
      if (result.inserted) stats.eventsInserted++;
    }
  }

  return stats;
}

async function lookupMcUsername(
  db: DB,
  uuid: string,
): Promise<{ mcUsername: string } | null> {
  // We persist `mc_uuid` as the canonical hyphenated form when RCON gives
  // it to us; advancement filenames may be hyphenated or stripped. Try
  // both shapes so we don't miss a match.
  const candidates = [uuid, uuid.replace(/-/g, "")];
  for (const candidate of candidates) {
    const row = db
      .select({ mcUsername: mcPlayerPresence.mcUsername })
      .from(mcPlayerPresence)
      .where(eq(mcPlayerPresence.mcUuid, candidate))
      .get();
    if (row) return { mcUsername: row.mcUsername };
  }
  return null;
}

// Hyphenated form: `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`. Mojang stores
// both shapes depending on context; normalizing keeps the dedupe key
// consistent across file/source variations.
export function normalizeUuid(raw: string): string {
  const hex = raw.replace(/-/g, "").toLowerCase();
  if (hex.length !== 32) return raw.toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type AdvancementIngestor = {
  tick: () => Promise<ScanAdvancementsStats>;
  stop: () => void;
};

export type StartAdvancementIngestorOptions = {
  db: DB;
  // Function so the active world's LEVEL is re-resolved each tick: a
  // `worlds.activate` swap that changes LEVEL takes effect on the next
  // poll without restarting admin-rpc. Returning null skips the tick.
  advancementsDir: string | (() => string | null);
  // Default 60s: advancement files update only when a player earns one
  // (and on save-all), so frequent polling buys nothing.
  pollIntervalMs?: number;
  onError?: (err: unknown) => void;
};

export function startAdvancementIngestor(
  opts: StartAdvancementIngestorOptions,
): AdvancementIngestor {
  const interval = opts.pollIntervalMs ?? 60_000;
  let stopped = false;
  let running = false;

  const resolveDir = (): string | null => {
    if (typeof opts.advancementsDir === "function") {
      return opts.advancementsDir();
    }
    return opts.advancementsDir;
  };

  const tick = async (): Promise<ScanAdvancementsStats> => {
    const dir = resolveDir();
    if (!dir) {
      return { filesScanned: 0, filesSkipped: 0, eventsInserted: 0 };
    }
    return scanAdvancements({ db: opts.db, advancementsDir: dir });
  };

  const loop = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await tick();
    } catch (err) {
      (opts.onError ?? defaultOnError)(err);
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(loop, interval);
    }
  };

  let timer: NodeJS.Timeout = setTimeout(loop, interval);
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
  console.warn(`[advancement-ingest] tick failed: ${msg}`);
}
