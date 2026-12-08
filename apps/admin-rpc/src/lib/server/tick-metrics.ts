// Tick health from Paper's console commands: `tps` and `mspt`.
//
// These are Bukkit-API extensions, so only loaders with the `tickMetrics`
// capability answer them (see @beacon/shared/server-loader). Callers gate on
// that capability before asking; on any other loader the reply is vanilla's
// "unknown command", which these parsers read as null.

import type { ServerMspt, ServerTps } from "@beacon/shared/server-performance";
import type { CommandRunner } from "./console.js";
import { stripFormattingCodes } from "./vanilla-control.js";

// Paper's `tps` reply is "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0"
// (older Paper) or "...5s, 1m, 5m, 15m: 20.0, 20.0, 20.0, 20.0" (1.21+).
// Values may carry a `*` prefix when the sample is capped and §-color
// codes. We take the numbers after the final colon: 3 values map to
// 1m/5m/15m, 4 values drop the leading 5s sample.
export function parseTps(raw: string): ServerTps | null {
  const clean = stripFormattingCodes(raw);
  const colon = clean.lastIndexOf(":");
  const tail = colon === -1 ? clean : clean.slice(colon + 1);
  const nums = (tail.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (nums.length === 4) {
    return { m1: nums[1]!, m5: nums[2]!, m15: nums[3]! };
  }
  if (nums.length === 3) {
    return { m1: nums[0]!, m5: nums[1]!, m15: nums[2]! };
  }
  return null;
}

// Paper's `mspt` reply reports avg/min/max tick times across three
// windows, e.g. "Server tick times (avg/min/max) from last 5s, 10s, 1m:
// 4.32/3.10/8.40, 4.50/3.20/9.10, 4.60/3.30/12.0". The literal header
// "(avg/min/max)" carries no digits so it never matches; we take the
// first numeric N/N/N triple: the most recent (5s) window. Returns null
// on any malformed read (older Paper without the command, console noise).
export function parseMspt(raw: string): ServerMspt | null {
  const clean = stripFormattingCodes(raw);
  const match = clean.match(
    /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/,
  );
  if (!match) return null;
  const avg = Number(match[1]);
  const min = Number(match[2]);
  const max = Number(match[3]);
  if (![avg, min, max].every(Number.isFinite)) return null;
  return { avg, min, max };
}

export async function readTps(run: CommandRunner): Promise<ServerTps | null> {
  return parseTps(await run("tps"));
}

export async function readMspt(run: CommandRunner): Promise<ServerMspt | null> {
  return parseMspt(await run("mspt"));
}
