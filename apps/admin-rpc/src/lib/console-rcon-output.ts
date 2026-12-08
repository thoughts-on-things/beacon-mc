// Recovers a console command's *actual* output by reading it back out of
// `logs/latest.log`, rather than trusting the synchronous RCON reply.
//
// Why: Minecraft answers an RCON command with whatever the command sender was
// messaged *synchronously*. Plenty of plugins — LuckPerms is the canonical one —
// run their command logic asynchronously and message the sender only after the
// RCON call has already returned, so the reply comes back empty and the real
// output (often) leaks into the *next* command's reply a beat later. The reply
// is therefore unreliable for those plugins.
//
// What is reliable: with `broadcast-rcon-to-ops` on (Paper's default), every
// RCON command's output is echoed to the server log tagged `[Rcon]`, in order,
// whenever it is produced — sync or async. So after sending a command we read
// the slice of `latest.log` written since, pull the `[Rcon]` lines out of it,
// and use those as the output. The caller holds the console exclusively across the whole
// send-then-read window (see server/console.ts) so no other RCON command's `[Rcon]`
// output can land in the slice.

import { promises as fs } from "node:fs";
import { logLineBody, redactIps } from "./console-line-parser.js";

// Cap a single window read. Command output is small and the feed is pruned, but
// a pathological `data get` shouldn't pull an unbounded slice into memory.
const MAX_WINDOW_BYTES = 128 * 1024;

// Paper wraps RCON command output in an `[Rcon]` tag. Two shapes show up:
//   "[Rcon] <message>"    — direct sender echo
//   "[Rcon: <message>]"   — the admin-broadcast format ("[%s: %s]")
// Return the inner message, or null when the body isn't an `[Rcon]` line.
export function stripRconTag(body: string): string | null {
  const s = body.trimStart();
  const colon = /^\[rcon:\s?([\s\S]*)\]\s*$/i.exec(s);
  if (colon) return colon[1] ?? "";
  const plain = /^\[rcon\]\s?([\s\S]*)$/i.exec(s);
  if (plain) return plain[1] ?? "";
  return null;
}

// Pull the ordered `[Rcon]` output messages out of a chunk of raw log text.
// Only complete lines (terminated by `\n`) are considered, so a half-written
// line mid-flush is skipped until the next read sees it whole. IPs are redacted
// to match the rest of the console feed.
export function extractRconOutput(chunk: string): string[] {
  const parts = chunk.split("\n");
  const complete = chunk.endsWith("\n") ? parts : parts.slice(0, -1);
  const out: string[] = [];
  for (const raw of complete) {
    if (raw === "") continue;
    const msg = stripRconTag(logLineBody(raw));
    if (msg == null) continue;
    const clean = redactIps(msg).replace(/\s+$/, "");
    if (clean !== "") out.push(clean);
  }
  return out;
}

// Read `[startOffset, EOF)` of the log as text. Returns "" when the file shrank
// or rotated under us (size < startOffset) so a restart mid-command just yields
// no recovery rather than garbage.
export async function readLogWindow(
  filePath: string,
  startOffset: number,
): Promise<string> {
  let size: number;
  try {
    size = (await fs.stat(filePath)).size;
  } catch {
    return "";
  }
  if (size <= startOffset) return "";
  const length = Math.min(size - startOffset, MAX_WINDOW_BYTES);
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, startOffset);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

export type CollectOptions = {
  // Whether the synchronous RCON reply was non-empty. When it was but no
  // `[Rcon]` line appears within `graceMs`, we conclude `broadcast-rcon-to-ops`
  // is off and bail fast so the caller can fall back to that reply.
  expectImmediate: boolean;
  graceMs: number;
  // Once output has appeared, return after this much quiet (no new lines) so a
  // multi-line reply is captured whole.
  quietMs: number;
  // Hard ceiling — covers async plugins whose output trickles in late.
  maxMs: number;
  pollMs: number;
};

export type CollectDeps = {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

const defaultDeps: CollectDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

// Poll a log window until the command's output has settled. Returns the joined
// output, or null when nothing showed up (caller falls back to the RCON reply).
export async function collectRconOutput(
  readWindow: () => Promise<string>,
  opts: CollectOptions,
  deps: CollectDeps = defaultDeps,
): Promise<string | null> {
  const start = deps.now();
  let last = "";
  let lastChangeAt = start;
  let sawOutput = false;

  for (;;) {
    const joined = extractRconOutput(await readWindow()).join("\n");
    const t = deps.now();
    if (joined !== last) {
      last = joined;
      lastChangeAt = t;
      if (joined.length > 0) sawOutput = true;
    }
    const elapsed = t - start;
    if (sawOutput && t - lastChangeAt >= opts.quietMs) return last;
    if (!sawOutput && opts.expectImmediate && elapsed >= opts.graceMs) {
      return null;
    }
    if (elapsed >= opts.maxMs) return sawOutput ? last : null;
    await deps.sleep(opts.pollMs);
  }
}
