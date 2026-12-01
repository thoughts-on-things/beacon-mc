// Pure helpers for Beacon's optional spark integration. No `node:*` / drizzle
// imports so this ships in the browser bundle too (the Performance page's
// profiler card reads the slug + bounds from here).
//
// spark (https://spark.lucko.me) is the canonical Minecraft profiler, but how
// it reaches a server is LOADER-DEPENDENT, and the integration has to respect
// that:
//
//   - Mod loaders (Fabric/Quilt/Forge/NeoForge): spark is published on the
//     Modrinth `spark` project, so Beacon carries it as a PINNED mod in the
//     active loadout's server mods — opt-in and managed through the loadout
//     source of truth, exactly like voice chat.
//   - Plugin family (Paper/Purpur/Folia): the Modrinth `spark` project has NO
//     plugin build (it lists only fabric/forge/neoforge/quilt), so the loadout
//     can't carry it. spark is instead BUNDLED with Paper/Purpur from 1.21+, or
//     installed as a standalone plugin — detected live, not via the loadout.
//
// With spark present (either way) the dashboard can run a short CPU profile over
// RCON and link the report.

import { compareMinecraftReleaseVersions } from "./minecraft-version.js";
import { parseModrinthProjectsEnv } from "./server-mods-service.js";

// The Modrinth slug for spark. NOTE: this Modrinth project publishes only the
// MOD-loader builds (Fabric/Quilt/Forge/NeoForge). There is no Paper/Bukkit
// build here — the plugin lives on Hangar/the spark site and ships bundled with
// Paper/Purpur 1.21+ — so this slug is only ever added to the loadout on a mod
// loader (see `spark.setEnabled`).
export const SPARK_SLUG = "spark";

// Paper (and its Purpur fork) bundle spark from this release on, so the `/spark`
// command works with no install. Used for honest UI copy; the running server's
// `/spark` command is still the source of truth for readiness on the plugin
// family.
export const SPARK_BUNDLED_SINCE = "1.21";

// Whether spark ships with the server itself (Paper/Purpur 1.21+), so no plugin
// or mod install is needed. `loaderId` is a `ServerLoader.id`; kept as a string
// to avoid coupling this browser-safe module to the loader registry.
export function sparkBundledWithServer(
  loaderId: string,
  mcVersion: string | null | undefined,
): boolean {
  if (loaderId !== "paper" && loaderId !== "purpur") return false;
  const cmp = compareMinecraftReleaseVersions(
    (mcVersion ?? "").trim(),
    SPARK_BUNDLED_SINCE,
  );
  return cmp !== null && cmp >= 0;
}

// Whether a `MODRINTH_PROJECTS` value carries spark.
export function hasSpark(modsEnv: string | null | undefined): boolean {
  return parseModrinthProjectsEnv(modsEnv ?? "").entries.some(
    (entry) => entry.slug.toLowerCase() === SPARK_SLUG,
  );
}

// Bounds for a dashboard-driven profile. The run blocks the request while spark
// samples, so it's kept short on purpose — deeper profiles belong to the
// in-game `/spark profiler` command, which can run for minutes.
export const SPARK_PROFILE_MIN_SECONDS = 5;
export const SPARK_PROFILE_MAX_SECONDS = 30;
export const SPARK_PROFILE_DEFAULT_SECONDS = 15;

/** Clamp a requested profile duration into the supported range. */
export function clampSparkProfileSeconds(value: number | undefined | null): number {
  if (value == null || !Number.isFinite(value)) return SPARK_PROFILE_DEFAULT_SECONDS;
  return Math.min(
    SPARK_PROFILE_MAX_SECONDS,
    Math.max(SPARK_PROFILE_MIN_SECONDS, Math.round(value)),
  );
}

/**
 * Pull the spark report link out of a `/spark profiler stop` reply. spark
 * prints the viewer URL (`https://spark.lucko.me/<id>`) in the command output;
 * we strip Minecraft's `§`-formatting codes first, prefer the spark host, and
 * fall back to any URL. Returns null when no link is present (older spark, an
 * upload failure, or an unknown-command reply).
 *
 * Pass `sparkHostOnly` when scanning lines that AREN'T spark's own command
 * reply — e.g. the live console feed, where spark's async upload broadcast
 * lands a beat after `stop` returns. There the generic any-URL fallback would
 * happily match an unrelated link some other plugin logged, so restrict to the
 * spark host.
 */
export function parseSparkReportUrl(
  reply: string,
  opts: { sparkHostOnly?: boolean } = {},
): string | null {
  const clean = reply.replace(/§./g, "");
  const sparkHost = clean.match(/https?:\/\/spark\.lucko\.me\/\S+/i);
  const match = opts.sparkHostOnly ? sparkHost : (sparkHost ?? clean.match(/https?:\/\/\S+/i));
  if (!match) return null;
  // Trim trailing punctuation spark or a sentence might append to the link.
  return match[0].replace(/[)\].,'"]+$/, "");
}
