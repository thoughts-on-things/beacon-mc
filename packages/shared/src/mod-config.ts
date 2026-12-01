// Per-mod configuration Beacon materializes into the server's data dir.
//
// Minecraft mods/plugins keep their settings in their OWN files — Bukkit
// plugins under `plugins/<Plugin>/`, mods under `config/` — in a zoo of
// formats. Beacon stores only the keys an operator set through the dashboard
// and MERGES them into whatever the mod wrote, so the mod's defaults and any
// hand-edits survive; only the keys Beacon manages are reconciled. This is the
// contract the Simple Voice Chat integration established, generalised so any
// mod can carry an operator-authored config on its loadout.
//
// Dependency-free on purpose (no `node:*` / drizzle): the codec + types are
// imported by the privileged admin-rpc materializer AND by client code (the
// loadout editor + a future config preview), so this stays browser-safe.

import { z } from "zod";

// Config-file formats Beacon can materialize. Only `properties` is wired up
// today — the format Simple Voice Chat uses, and the simplest to merge without
// a real parser. Structured formats (json/yaml/toml) land with the typed
// config editor, each with a comment-preserving codec.
export const MOD_CONFIG_FORMATS = ["properties"] as const;
export type ModConfigFormat = (typeof MOD_CONFIG_FORMATS)[number];

const MAX_CONFIG_PATH = 200;
const MAX_CONFIG_KEYS = 200;
const MAX_CONFIG_VALUE = 4000;

// A POSIX-relative path under the loader's config base (`plugins/` or
// `config/`), e.g. `voicechat/voicechat-server.properties`. No absolute paths,
// no `..` traversal, no backslashes — these become real filesystem paths in the
// privileged admin-rpc, so the constraint is a security boundary, not a nicety.
export function isSafeModConfigPath(path: string): boolean {
  if (!path || path.length > MAX_CONFIG_PATH) return false;
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    return false;
  }
  return path
    .split("/")
    .every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

// One managed config file: the owning mod, the file (relative to the loader
// install base), its format, and the flat key=value overrides Beacon owns.
export const modConfigFileSchema = z.object({
  // Lower-cased Modrinth slug of the owning mod.
  slug: z.string().min(1).max(96),
  path: z.string().min(1).max(MAX_CONFIG_PATH),
  format: z.enum(MOD_CONFIG_FORMATS).default("properties"),
  // Dotted keys will address nested structure once structured formats land;
  // `properties` keys are flat. "" = unset (don't write a managed line).
  values: z.record(z.string(), z.string()).default({}),
});
export type ModConfigFile = z.infer<typeof modConfigFileSchema>;

// The operator-authored per-mod config carried on a loadout (declared state).
// Empty by default so loadout rows saved before this feature round-trip.
export const loadoutModConfigSchema = z.array(modConfigFileSchema).default([]);
export type LoadoutModConfig = ModConfigFile[];

// Validate + normalize the stored shape: lower-case slugs, reject unsafe paths
// (throws — a traversal attempt is a bug/attack, not something to silently
// drop), drop empty-string values (= "unset"), and drop files that end up with
// nothing Beacon manages. Mirrors how `buildLoadout` sanitises env.
export function sanitizeLoadoutModConfig(
  input: LoadoutModConfig | undefined,
): LoadoutModConfig {
  if (!input || input.length === 0) return [];
  const out: ModConfigFile[] = [];
  for (const file of input) {
    const slug = file.slug.trim().toLowerCase();
    if (!slug) continue;
    const path = file.path.trim();
    if (!isSafeModConfigPath(path)) {
      throw new Error(`unsafe mod-config path: '${file.path}'`);
    }
    const values: Record<string, string> = {};
    for (const [rawKey, value] of Object.entries(file.values)) {
      const key = rawKey.trim();
      if (!key || typeof value !== "string" || value === "") continue;
      if (value.length > MAX_CONFIG_VALUE) {
        throw new Error(`mod-config value too long for key '${key}'`);
      }
      values[key] = value;
    }
    if (Object.keys(values).length > MAX_CONFIG_KEYS) {
      throw new Error(`too many keys in mod-config for '${slug}'`);
    }
    if (Object.keys(values).length === 0) continue;
    out.push({ slug, path, format: file.format, values });
  }
  return out;
}

// Order-insensitive equality of two per-mod config sets: files compared by
// slug+path, each file's managed values compared by key. Mod config is declared
// state that lives in files, not the container env, so the recreate's env no-op
// gate is blind to it — this lets the gate treat a modConfig-only change as a
// real change (rewrite the files + restart so the mod re-reads them).
export function modConfigEqual(
  a: LoadoutModConfig,
  b: LoadoutModConfig,
): boolean {
  return canonicalModConfig(a) === canonicalModConfig(b);
}

function canonicalModConfig(list: LoadoutModConfig): string {
  const byKey = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const files = list
    .map((file) => ({
      slug: file.slug,
      path: file.path,
      format: file.format,
      values: Object.fromEntries(
        Object.entries(file.values).sort(([x], [y]) => byKey(x, y)),
      ),
    }))
    .sort((x, y) => byKey(`${x.slug}\0${x.path}`, `${y.slug}\0${y.path}`));
  return JSON.stringify(files);
}

// ---- Codecs ----
//
// Merge Beacon's managed key/values into an existing config body, preserving
// everything Beacon doesn't manage. One pure function per format.

// `.properties` (`key=value`, one per line): replace a managed key in place
// where it exists, append the rest under a Beacon banner. Comments (`#…`) and
// unmanaged keys are preserved verbatim. A fresh file gets just Beacon's keys;
// the mod fills the remaining defaults on first boot. Lifted from the original
// Simple Voice Chat writer and generalised.
export function mergeProperties(
  existing: string | null,
  managed: Record<string, string>,
): string {
  const remaining = new Map(Object.entries(managed));
  const lines = existing ? existing.split(/\r?\n/) : [];
  const out = lines.map((line) => {
    const eq = line.indexOf("=");
    if (eq <= 0 || line.trimStart().startsWith("#")) return line;
    const key = line.slice(0, eq).trim();
    if (!remaining.has(key)) return line;
    const value = remaining.get(key)!;
    remaining.delete(key);
    return `${key}=${value}`;
  });

  if (remaining.size > 0) {
    if (out.length > 0 && out[out.length - 1]!.trim() !== "") out.push("");
    out.push("# Managed by Beacon — overwritten on the next server recreate.");
    for (const [key, value] of remaining) out.push(`${key}=${value}`);
  }
  // Normalize to a single trailing newline.
  while (out.length > 0 && out[out.length - 1]!.trim() === "") out.pop();
  out.push("");
  return out.join("\n");
}
