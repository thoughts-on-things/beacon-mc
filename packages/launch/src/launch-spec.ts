// Assembling the JVM invocation from a resolved install.
//
// The version resolver hands us the OS-filtered jvm/game argument templates
// from the Mojang version JSON + the loader profile; here we substitute the
// `${...}` placeholders (paths, identity, classpath), cap the heap, and append
// the join args when the beacon advertises its server address. Pure, so it
// unit-tests without a real install. The spawner runs:
//   <java> <jvmArgs> <mainClass> <gameArgs>
// the version JSON's jvm args already include `-cp ${classpath}`, so the
// spawner must NOT add the classpath again.

import {
  formatServerAddress,
  type GameServerAddress,
} from "@beacon/shared/client-pack";
import { compareMinecraftReleaseVersions } from "@beacon/shared/minecraft-version";

import type { LaunchSpec, PlayerIdentity, ResolvedInstance } from "./types.js";

export interface BuildLaunchSpecInput {
  resolved: ResolvedInstance;
  /** Absolute instance directory (from the `FileStore`). */
  instanceDir: string;
  /** Absolute path to the `java` binary (from the `JavaProvider`). */
  javaPath: string;
  /** The signed-in player. Absent = an offline/demo launch. */
  identity?: PlayerIdentity;
  /** Max heap in MiB. Defaults to a sane 4 GiB until settings are wired. */
  maxMemoryMib?: number;
  /** Classpath separator: ":" on macOS/Linux (default), ";" on Windows. */
  classpathSeparator?: string;
  /** Extra JVM args from user settings, appended after the resolved/loader args
   *  (and after our `-Xmx`), so Java's last-wins resolution lets a power user
   *  override an earlier flag. */
  extraJvmArgs?: readonly string[];
  /** Initial window size from user settings — applied as `--width`/`--height`
   *  game args only when BOTH are positive integers (else the client uses its
   *  own default, as before). */
  windowWidth?: number;
  windowHeight?: number;
}

const DEFAULT_MAX_MEMORY_MIB = 4096;

/** The release that introduced quick play (`--quickPlayMultiplayer`) — the
 *  same release removed the old `--server`/`--port` flags. */
const QUICK_PLAY_SINCE = "1.20";

/**
 * The game args that open the client straight onto the beacon's server.
 * 1.20+ takes quick play; older clients take `--server`/`--port`. The
 * quick-play address omits the default port (`formatServerAddress`) so the
 * client still resolves an SRV record, exactly like a manual join.
 *
 * Appending is double-add-safe because the resolver drops the version JSON's
 * own feature-gated quick-play template (`ruleMatches` skips feature rules) —
 * pinned by a version-resolver test; revisit this if feature flags are added.
 */
export function serverJoinArgs(
  mcVersion: string,
  server: GameServerAddress,
): string[] {
  const cmp = compareMinecraftReleaseVersions(mcVersion, QUICK_PLAY_SINCE);
  // Unparseable versions get quick play: every manifest the engine accepts
  // pins an explicit release, so this is just the modern-client default.
  if (cmp === null || cmp >= 0) {
    return ["--quickPlayMultiplayer", formatServerAddress(server)];
  }
  return ["--server", server.host, "--port", String(server.port)];
}

/**
 * The `--width`/`--height` game args for a user-chosen window size. Both must be
 * positive integers to apply — a partial or invalid size yields no args, so the
 * client opens at its own default (the pre-settings behaviour).
 */
export function windowSizeArgs(
  width: number | undefined,
  height: number | undefined,
): string[] {
  if (!isPositiveInt(width) || !isPositiveInt(height)) return [];
  return ["--width", String(width), "--height", String(height)];
}

function isPositiveInt(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Resolve an instance-relative path against the instance dir. Instance paths
 *  use `/`; the host normalizes for the platform when spawning. */
function abs(instanceDir: string, relativePath: string): string {
  return `${instanceDir}/${relativePath}`;
}

/**
 * Build the launch command from the resolved install. Substitutes the version
 * JSON's argument-template placeholders and caps the heap.
 */
export function buildLaunchSpec(input: BuildLaunchSpecInput): LaunchSpec {
  const { resolved, instanceDir, javaPath, identity } = input;
  const maxMemoryMib = input.maxMemoryMib ?? DEFAULT_MAX_MEMORY_MIB;
  const sep = input.classpathSeparator ?? ":";

  const classpath = resolved.classpath.map((p) => abs(instanceDir, p));

  // The placeholders the Mojang/loader argument templates reference. Unknown
  // placeholders resolve to "" rather than leaking a literal `${...}`.
  const vars: Record<string, string> = {
    auth_player_name: identity?.username ?? "Player",
    auth_uuid: identity?.uuid ?? "00000000-0000-0000-0000-000000000000",
    auth_access_token: identity?.accessToken ?? "0",
    auth_xuid: "",
    clientid: "",
    user_type: "msa",
    version_name: resolved.versionName,
    version_type: "release",
    game_directory: instanceDir,
    assets_root: abs(instanceDir, "assets"),
    assets_index_name: resolved.assetIndexId,
    natives_directory: abs(instanceDir, "natives"),
    library_directory: abs(instanceDir, "libraries"),
    classpath: classpath.join(sep),
    classpath_separator: sep,
    launcher_name: "beacon",
    launcher_version: "0.0.0",
  };
  const subst = (s: string): string =>
    s.replace(/\$\{(\w+)\}/g, (_match, key: string) => vars[key] ?? "");

  // Always cap the heap; everything else comes from the resolved templates
  // (which already carry `-cp ${classpath}`, natives path, loader injection).
  // User-supplied args go last so Java's last-wins resolution lets them override.
  const jvmArgs = [
    `-Xmx${maxMemoryMib}M`,
    ...resolved.jvmArgs.map(subst),
    ...(input.extraJvmArgs ?? []),
  ];
  const gameArgs = resolved.gameArgs.map(subst);
  gameArgs.push(...windowSizeArgs(input.windowWidth, input.windowHeight));
  if (resolved.server) {
    gameArgs.push(...serverJoinArgs(resolved.minecraft.version, resolved.server));
  }

  return {
    javaPath,
    mainClass: resolved.mainClass,
    classpath,
    jvmArgs,
    gameArgs,
    gameDir: instanceDir,
  };
}
