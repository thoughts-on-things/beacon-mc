// Reader for Paper's `ops.json` (the server operator list). Minecraft has no
// RCON command to *list* ops — `op`/`deop` mutate, but nothing reads back — so
// the op reconciler and the `ops.list` verb learn the server's current op set
// by reading the file directly. admin-rpc already has the `./data` bind mount
// (it reads `whitelist.json`, world files, logs from there).
//
// ops.json is at the data-dir root (not per-world), so the world storage layout
// doesn't matter here.

import { readServerJsonArray, type ServerJsonFileOpts } from "./server-json-file.js";

export type ServerOp = {
  uuid: string | null;
  name: string;
  level: number;
};

// The parsed ops, `[]` before the server has opped anyone, or `null` when
// unknown. Callers degrade safely on `null` (op the intended set, skip
// removals).
export function readServerOps(opts: ServerJsonFileOpts = {}): ServerOp[] | null {
  return (
    readServerJsonArray("ops.json", opts)
      ?.map(normalizeOp)
      .filter((op): op is ServerOp => op !== null) ?? null
  );
}

function normalizeOp(raw: unknown): ServerOp | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" ? obj.name : null;
  if (!name) return null;
  const uuid = typeof obj.uuid === "string" ? obj.uuid : null;
  const level =
    typeof obj.level === "number" && Number.isFinite(obj.level)
      ? obj.level
      : 4;
  return { uuid, name, level };
}

// ops.json stores dashed lowercase UUIDs; profile UUIDs may be stored either
// way. Compare on a canonical dash-stripped lowercase form.
export function normalizeUuid(uuid: string): string {
  return uuid.replace(/-/g, "").toLowerCase();
}
