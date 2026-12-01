// The injected seams. The launch core depends only on these interfaces; each
// host (the Tauri launcher, the Node CLI, the test harness) supplies concrete
// implementations. This is what keeps the engine pure and testable: nothing in
// the core reaches the filesystem, the network, or a JVM directly.

import type { LaunchLoader } from "@beacon/shared/client-pack";
import type {
  InstalledLoaderProfile,
  LoaderInstallerSpec,
  LaunchProgress,
  LaunchSpec,
  LocalFile,
  ResolvedArtifact,
  VersionResolution,
} from "./types.js";

/** Fetches JSON metadata (the loadout manifest, the Mojang/Fabric version meta).
 *  The launcher uses the Tauri http plugin (CORS-exempt); the CLI uses `fetch`;
 *  tests use an in-memory map. Artifact bytes are NOT fetched here — they go
 *  through `FileStore.fetch`, so a host can stream a download straight to disk
 *  (and verify/extract it) without routing every byte through the engine. */
export interface Fetcher {
  getJson<T>(url: string): Promise<T>;
  getText(url: string): Promise<string>;
  /** Best-effort HTTP content length for progress/planning. */
  getContentLength?(url: string): Promise<number | undefined>;
}

/**
 * Resolve a Minecraft version + loader to its concrete artifacts and launch
 * metadata (Mojang version manifest + Fabric meta / NeoForge installer). The
 * bulk of the remaining real work lives behind this port.
 */
export interface VersionResolver {
  resolve(input: {
    minecraftVersion: string;
    loader: LaunchLoader;
    loaderVersion: string;
  }): Promise<VersionResolution>;
}

/**
 * The instance directory: the files of one install under a single root.
 *
 * `fetch` is the materialize step — it downloads the artifact straight to its
 * path, verifies the sha1, and performs any kind-specific post-step (a `natives`
 * jar is extracted into the natives dir). Keeping download+verify+extract behind
 * one call lets the native host do it all in Rust, so artifact bytes never cross
 * the IPC boundary into the engine — which matters when an install is thousands
 * of asset objects.
 */
export interface FileStore {
  /** The absolute instance directory, used for the game dir + classpath. */
  instanceDir(): string;
  list(): Promise<LocalFile[]>;
  /** Download `artifact.url` into `artifact.path`, verifying its sha1 when one
   *  is given; extract a `natives` artifact into the natives dir. Throws on a
   *  hash mismatch, leaving nothing partial behind. Idempotent. */
  fetch(artifact: ResolvedArtifact): Promise<void>;
  remove(path: string): Promise<void>;
}

/** Ensure a JRE of the given major version exists; return its `java` path. */
export interface JavaProvider {
  ensure(major: number): Promise<string>;
}

/** Runs an official Forge/NeoForge installer inside the instance directory. */
export interface LoaderInstaller {
  install(input: {
    javaPath: string;
    spec: LoaderInstallerSpec;
  }): Promise<InstalledLoaderProfile>;
}

/** Spawn the JVM. The handle lets the host wait on / kill the process. */
export interface ProcessSpawner {
  spawn(spec: LaunchSpec): Promise<LaunchHandle>;
}

export interface LaunchHandle {
  /** Host-local launch id — correlates the host's log stream/tail with this
   *  process (the Tauri host emits `launch-log` events carrying it). */
  id?: number;
  /** OS process id, when the host exposes one. */
  pid?: number;
  /** Resolves with the process exit code. */
  wait(): Promise<number>;
  /** Force-stop the game process, when the host supports it. */
  kill?(): Promise<void>;
}

/** Receives progress updates through the run. */
export interface ProgressSink {
  report(progress: LaunchProgress): void;
}

/** Everything the orchestrator needs, in one bundle. */
export interface LaunchPorts {
  fetcher: Fetcher;
  versionResolver: VersionResolver;
  files: FileStore;
  java: JavaProvider;
  loaderInstaller?: LoaderInstaller;
  spawner: ProcessSpawner;
  progress: ProgressSink;
}

export type { ResolvedArtifact };
