// server.properties as a managed surface.
//
// itzg rewrites a property from env on every boot — but only for env keys
// that are SET. An env key that Beacon stops declaring leaves the old value
// sitting in `data/server.properties` forever: "cleared" in every UI while
// the file (shared by every world and loadout on the data dir) still runs the
// stale value. Two pieces close that gap:
//
//   1. The applied-properties LEDGER: the list of property names Beacon's
//      declared env was managing at the last apply (persisted alongside the
//      managed-env cache). When a key leaves the declared set, the recreate
//      writes the property's vanilla default back into the file during the
//      stopped window — "unset = actual default", end to end.
//   2. The drift PROBE: compare the file's current values against the
//      declared env for every property-mapped key, so out-of-band edits to
//      a declared property surface in the UI instead of hiding under the
//      env-only comparison. The probe is scoped to DECLARED keys: a stale
//      value whose key left the declared set before the ledger existed (or
//      whose write-back failed) is invisible to it — only the ledger reset
//      path heals those, on the next apply.
//
// Pure module: parsing, diffing, and patch computation only. File I/O stays
// in admin-rpc (the only service with the data dir mounted).

import { SERVER_SETTINGS } from "./server-settings-catalog.js";

// env key (UPPER) -> its server.properties key + vanilla default, for every
// catalog setting that maps to a property. JVM/runtime extras don't.
const PROPERTY_BY_ENV_KEY: ReadonlyMap<
  string,
  { property: string; mcDefault: string | null }
> = new Map(
  SERVER_SETTINGS.filter((s) => s.property).map((s) => [
    s.envKey,
    { property: s.property!, mcDefault: s.mcDefault ?? null },
  ]),
);

export function propertyForEnvKey(envKey: string): string | null {
  return PROPERTY_BY_ENV_KEY.get(envKey.toUpperCase())?.property ?? null;
}

// The property names Beacon's declared env is currently managing — the
// ledger persisted after every healthy apply.
export function ledgerFromDeclaredEnv(
  declaredEnv: Record<string, string>,
): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(declaredEnv)) {
    if (value === "") continue;
    const mapped = PROPERTY_BY_ENV_KEY.get(key.toUpperCase());
    if (mapped) out.push(mapped.property);
  }
  return [...new Set(out)].sort();
}

// ---- file parsing ----

// Java's Properties escape rules, single pass: \uXXXX unicode escapes
// (the server writes every non-ASCII char this way — a MOTD with § color
// codes is the common case), the \n/\t/\r/\f controls, and "unknown escape
// = the char itself" which covers \: \= \\ \# \!. Without this, an escaped
// value reads as permanent drift no apply can ever clear.
function unescapePropertyValue(raw: string): string {
  return raw.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, esc: string) => {
    if (esc.length === 5 && esc.startsWith("u")) {
      return String.fromCharCode(parseInt(esc.slice(1), 16));
    }
    switch (esc) {
      case "n":
        return "\n";
      case "t":
        return "\t";
      case "r":
        return "\r";
      case "f":
        return "\f";
      default:
        return esc;
    }
  });
}

// Minimal .properties reader: `key=value` lines, `#`/`!` comments, full
// value unescaping (see above). Multi-line continuations aren't used by
// server.properties, so they're not handled.
export function parseServerProperties(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = unescapePropertyValue(line.slice(0, idx).trim());
    const value = unescapePropertyValue(line.slice(idx + 1));
    out.set(key, value);
  }
  return out;
}

function escapePropertyValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/=/g, "\\=");
}

// ---- default write-back (the "unset = default" reset) ----

export type PropertyReset = {
  property: string;
  /** The vanilla default to write, or null when the catalog doesn't know one
   *  (the caller logs and leaves the line alone). */
  resetTo: string | null;
};

// Properties the previous apply managed that the new declared env no longer
// does. itzg won't touch them (no env key), so the recreate writes the
// vanilla default back during the stopped window.
export function computePropertiesReset(
  previousLedger: readonly string[],
  declaredEnv: Record<string, string>,
): PropertyReset[] {
  const stillManaged = new Set(ledgerFromDeclaredEnv(declaredEnv));
  const defaultsByProperty = new Map<string, string | null>();
  for (const { property, mcDefault } of PROPERTY_BY_ENV_KEY.values()) {
    defaultsByProperty.set(property, mcDefault);
  }
  const resets: PropertyReset[] = [];
  for (const property of new Set(previousLedger)) {
    if (stillManaged.has(property)) continue;
    resets.push({
      property,
      resetTo: normalizePropertyValue(defaultsByProperty.get(property) ?? null),
    });
  }
  resets.sort((a, b) => a.property.localeCompare(b.property));
  return resets;
}

// Catalog defaults use itzg's TRUE/FALSE; the properties file uses
// lowercase. Everything else passes through.
function normalizePropertyValue(value: string | null): string | null {
  if (value === null) return null;
  if (/^(TRUE|FALSE)$/i.test(value)) return value.toLowerCase();
  return value;
}

// Apply resets to the file text, replacing matching `key=...` lines in
// place (comments and unrelated lines untouched). Properties without a line
// or without a known default are skipped — there is nothing to reset.
// Returns null when nothing changed, so callers can skip the write.
export function applyPropertiesReset(
  text: string,
  resets: readonly PropertyReset[],
): string | null {
  const byProperty = new Map(
    resets
      .filter((r) => r.resetTo !== null)
      .map((r) => [r.property, r.resetTo!]),
  );
  if (byProperty.size === 0) return null;
  let changed = false;
  const lines = text.split(/\r?\n/).map((line) => {
    const idx = line.indexOf("=");
    if (idx <= 0 || line.trimStart().startsWith("#")) return line;
    const key = line.slice(0, idx).trim();
    const resetTo = byProperty.get(key);
    if (resetTo === undefined) return line;
    const current = unescapePropertyValue(line.slice(idx + 1));
    if (current === resetTo) return line;
    changed = true;
    return `${key}=${escapePropertyValue(resetTo)}`;
  });
  return changed ? lines.join("\n") : null;
}

// ---- drift probe (declared env vs the file) ----

export type PropertyDrift = {
  envKey: string;
  property: string;
  /** What the declared env says the property should be. */
  declared: string;
  /** What the file actually carries. Absent properties never report drift
   *  (a fresh server hasn't written the file yet), so this is non-empty. */
  file: string;
};

// Where the live server.properties disagrees with the declared env, for
// every declared key with a property mapping. Comparison is conservative:
// values normalize TRUE/FALSE case and `\:` escaping so formatting alone
// never reads as drift.
export function computePropertiesDrift(
  fileText: string,
  declaredEnv: Record<string, string>,
): PropertyDrift[] {
  const file = parseServerProperties(fileText);
  const drift: PropertyDrift[] = [];
  for (const [envKey, declaredRaw] of Object.entries(declaredEnv)) {
    if (declaredRaw === "") continue;
    const mapped = PROPERTY_BY_ENV_KEY.get(envKey.toUpperCase());
    if (!mapped) continue;
    const fileValue = file.get(mapped.property);
    if (fileValue === undefined) continue; // not written yet (fresh server)
    const declared = normalizePropertyValue(declaredRaw) ?? declaredRaw;
    const actual = normalizePropertyValue(fileValue) ?? fileValue;
    if (declared.trim() !== actual.trim()) {
      drift.push({
        envKey,
        property: mapped.property,
        declared: declaredRaw,
        file: fileValue,
      });
    }
  }
  drift.sort((a, b) => a.property.localeCompare(b.property));
  return drift;
}
