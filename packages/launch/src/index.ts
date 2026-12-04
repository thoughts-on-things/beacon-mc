// @beacon/launch — the launch engine's pure core.
//
// Takes a `beacon://play` target (parsed via @thoughts-on-things/beacon-protocol/play) to a
// spawned modded Minecraft client, over injected ports. See
// docs/LAUNCH_ENGINE.md for the design. In-memory ports for tests/demos live
// in the `@beacon/launch/testing` subpath.

export * from "./types.js";
export * from "./ports.js";
export {
  manifestUrl,
  modArtifactsFromPack,
  javaMajorForMinecraft,
  resolveInstance,
  type LoadoutManifest,
} from "./manifest.js";
export { planInstance } from "./plan.js";
export {
  createVersionResolver,
  detectPlatform,
  parseVanillaVersion,
  parseLoaderProfile,
  parseAssetIndex,
  flattenArguments,
  rulesAllow,
  mavenPath,
  classpathSeparatorFor,
  applyInstalledLoaderProfile,
  installerArtifactUrl,
  installerMavenVersion,
  installedLoaderVersionId,
  forgeBuildVersion,
  type Platform,
  type OsName,
} from "./version-resolver.js";
export {
  buildLaunchSpec,
  serverJoinArgs,
  type BuildLaunchSpecInput,
} from "./launch-spec.js";
export {
  extraModsNotInPack,
  runLaunch,
  type RunLaunchOptions,
} from "./orchestrator.js";

// Re-export the wire contract so consumers get the launch model + the play
// link parser from one import.
export { parsePlayUri, buildPlayUri, type PlayTarget } from "@thoughts-on-things/beacon-protocol/play";
