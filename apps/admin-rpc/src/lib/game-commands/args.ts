// Argument tokenizing + typed value parsing for chat commands. Pure functions:
// no I/O, fully unit-tested. The value parsers are the enforcement point for
// the custom-command security model — a value only parses if it matches a
// charset that is safe to splice into a server command as a single token.

import { SAFE_VALUE_RE } from "@beacon/shared/game-command-service";
import { MC_PLAYER_NAME_RE } from "@thoughts-on-things/beacon-minecraft/mc-identity";


// Split a raw argument string into tokens on whitespace, honouring
// "double-quoted" runs so a multi-word value (e.g. a waypoint name) can be
// passed as one token. Unterminated quotes are treated as running to the end.
export function tokenizeArgs(raw: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    tokens.push(m[1] !== undefined ? m[1] : m[2]!);
  }
  return tokens;
}

export type ValueResult = { ok: true; value: string } | { ok: false; error: string };

export function parseWordValue(token: string, label: string): ValueResult {
  if (!SAFE_VALUE_RE.test(token)) {
    return { ok: false, error: `${label} may only contain letters, digits, _ : . -` };
  }
  return { ok: true, value: token };
}

export function parsePlayerValue(token: string, label: string): ValueResult {
  if (!MC_PLAYER_NAME_RE.test(token)) {
    return { ok: false, error: `${label} must be a Minecraft username` };
  }
  return { ok: true, value: token };
}

export function parseEnumValue(
  token: string,
  options: readonly string[],
  label: string,
): ValueResult {
  if (!options.includes(token)) {
    return { ok: false, error: `${label} must be one of: ${options.join(", ")}` };
  }
  return { ok: true, value: token };
}

export function parseIntValue(
  token: string,
  bounds: { min?: number; max?: number },
  label: string,
): ValueResult {
  if (!/^-?\d+$/.test(token)) {
    return { ok: false, error: `${label} must be a whole number` };
  }
  const n = Number(token);
  if (!Number.isSafeInteger(n)) {
    return { ok: false, error: `${label} is out of range` };
  }
  if (bounds.min !== undefined && n < bounds.min) {
    return { ok: false, error: `${label} must be at least ${bounds.min}` };
  }
  if (bounds.max !== undefined && n > bounds.max) {
    return { ok: false, error: `${label} must be at most ${bounds.max}` };
  }
  // Return the normalised numeric string for substitution.
  return { ok: true, value: String(n) };
}
