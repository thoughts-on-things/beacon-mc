// Beacon-managed network hardening for Paper-family servers.
//
// An internet-exposed Minecraft port gets continuously scanned and is a target
// for connection/login floods and packet-spam crashes. Paper ships anti-DoS
// limiters but they live in `config/paper-global.yml` — a file Beacon otherwise
// never touches, so a server that lost them (an old config, a hand-edit) runs
// unprotected and nobody can tell. This module pins a protective profile into
// that file and tightens the connection throttle beyond Paper's default.
//
// The write happens in the recreate's stopped window (the server isn't holding
// the file) and MERGES: we own a fixed set of leaf keys, everything else in the
// file — comments, `_version`, operator tuning of unrelated keys — is preserved.
// Disabling reverts only the leaves we still own (a value the operator changed
// by hand is left alone), so the toggle is non-destructive.

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Document, parseDocument } from "yaml";
import { resolveActiveLoader } from "@beacon/shared/server-loader";

// The leaf keys Beacon manages in paper-global.yml. Most are Paper's own
// protective defaults, pinned so they can't silently drift and so the security
// console can report them as active; `max-joins-per-tick` is tightened. Values
// are chosen to be safe for the handful of real players a private server sees —
// they only bite floods, not legitimate play.
export const PAPER_HARDENING_PROFILE: ReadonlyArray<{
  readonly path: readonly string[];
  readonly value: string | number;
}> = [
  // Per-connection packet flood guard: kick a connection exceeding the rate
  // (averaged over the interval). Paper's defaults, pinned.
  { path: ["packet-limiter", "all-packets", "action"], value: "KICK" },
  { path: ["packet-limiter", "all-packets", "interval"], value: 7 },
  { path: ["packet-limiter", "all-packets", "max-packet-rate"], value: 500 },
  // Chat / tab-complete / recipe spam thresholds (Paper's defaults, pinned).
  { path: ["spam-limiter", "incoming-packet-threshold"], value: 300 },
  { path: ["spam-limiter", "tab-spam-increment"], value: 1 },
  { path: ["spam-limiter", "tab-spam-limit"], value: 500 },
  { path: ["spam-limiter", "recipe-spam-increment"], value: 1 },
  { path: ["spam-limiter", "recipe-spam-limit"], value: 20 },
  // Connection throttle: logins completed per tick. Tighter than Paper's
  // default of 5 to blunt login floods from scanners.
  { path: ["misc", "max-joins-per-tick"], value: 3 },
];

// Only the Paper family reads config/paper-global.yml. Vanilla and the mod
// loaders (Fabric/Forge/…) have no such file, so hardening is a no-op there.
export function loaderUsesPaperGlobalConfig(env: Record<string, string>): boolean {
  const id = resolveActiveLoader(env).id;
  return id === "paper" || id === "purpur" || id === "folia";
}

// Mutates a parsed paper-global.yml document toward the desired state. Returns
// whether anything changed (so the caller can skip a needless rewrite).
export function applyPaperHardening(doc: Document, enabled: boolean): boolean {
  let changed = false;
  for (const { path, value } of PAPER_HARDENING_PROFILE) {
    const mutable = [...path];
    if (enabled) {
      if (doc.getIn(mutable) !== value) {
        doc.setIn(mutable, value);
        changed = true;
      }
    } else if (doc.hasIn(mutable) && doc.getIn(mutable) === value) {
      // Revert only the leaves still set to our managed value; leave any the
      // operator changed by hand. Paper backfills the default on next boot.
      doc.deleteIn(mutable);
      changed = true;
    }
  }
  return changed;
}

// Reconcile config/paper-global.yml to the hardening setting. Best-effort and
// idempotent: returns the path written, or null when nothing applied (non-Paper
// loader, or no change needed). Never throws on a missing file — a brand-new
// server has none yet and we create a partial one Paper completes on first boot.
export async function writePaperHardeningConfig(input: {
  dataDir: string;
  env: Record<string, string>;
  enabled: boolean;
  log?: (level: "info" | "warn", message: string) => void;
}): Promise<string | null> {
  if (!loaderUsesPaperGlobalConfig(input.env)) return null;

  const file = join(input.dataDir, "config", "paper-global.yml");
  let text: string | null = null;
  if (existsSync(file)) {
    try {
      text = await readFile(file, "utf8");
    } catch (err) {
      input.log?.("warn", `couldn't read paper-global.yml: ${errText(err)}`);
      return null;
    }
  }
  // Disabling a file that doesn't exist yet: nothing to revert.
  if (text === null && !input.enabled) return null;

  const doc = text && text.trim() ? parseDocument(text) : new Document({});
  const changed = applyPaperHardening(doc, input.enabled);
  // Existing file already in the desired shape — don't rewrite it.
  if (!changed && text !== null) return null;

  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, doc.toString(), "utf8");
  } catch (err) {
    input.log?.("warn", `couldn't write paper-global.yml: ${errText(err)}`);
    return null;
  }
  return file;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
