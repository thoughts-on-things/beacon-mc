// Reads a JSON array file from the server's data dir (`ops.json`,
// `whitelist.json`). admin-rpc shares the `./data` bind mount with the
// Minecraft container, so these files are the only way to learn what the
// server actually stores: RCON has no command that lists ops, and
// `whitelist list` prints names only.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type ServerJsonFileOpts = {
  dataDir?: string;
  readFile?: (path: string) => string;
};

// The parsed array, `[]` when the file doesn't exist yet or isn't an array, or
// `null` when the data dir isn't configured or the file can't be read/parsed.
// Callers treat `null` as "unknown" and degrade safely (skip removals).
export function readServerJsonArray(
  fileName: string,
  opts: ServerJsonFileOpts = {},
): unknown[] | null {
  const dataDir = opts.dataDir ?? process.env.DATA_DIR;
  if (!dataDir) return null;
  let raw: string;
  try {
    raw = (opts.readFile ?? ((p: string) => readFileSync(p, "utf8")))(
      join(dataDir, fileName),
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return null;
  }
}
