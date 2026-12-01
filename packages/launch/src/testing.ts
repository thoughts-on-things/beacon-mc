// In-memory port implementations. They make the whole launch pipeline
// exercisable in a unit test (and let the launcher demo the flow before the
// native ports exist). Pure — no `node:*` — so this is browser-safe too.

import type {
  Fetcher,
  FileStore,
  LoaderInstaller,
  JavaProvider,
  LaunchHandle,
  LaunchPorts,
  ProcessSpawner,
  ProgressSink,
  VersionResolver,
} from "./ports.js";
import type {
  LaunchProgress,
  LaunchSpec,
  LocalFile,
  InstalledLoaderProfile,
  ResolvedArtifact,
  VersionResolution,
} from "./types.js";

/** A small, deterministic, dependency-free digest. NOT cryptographic — only
 *  used so the in-memory store can produce stable "hashes" tests can match
 *  against. Real ports hash with `node:crypto` / Rust. */
export function simpleHash(bytes: Uint8Array): string {
  let h = 0x811c9dc5; // FNV-1a 32-bit
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i] ?? 0;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Fetcher backed by fixed url -> JSON/text maps. */
export class MemoryFetcher implements Fetcher {
  constructor(
    private readonly json: Record<string, unknown> = {},
    private readonly text: Record<string, string> = {},
    private readonly sizes: Record<string, number> = {},
  ) {}

  async getJson<T>(url: string): Promise<T> {
    if (!(url in this.json)) throw new Error(`MemoryFetcher: no json for ${url}`);
    return this.json[url] as T;
  }

  async getText(url: string): Promise<string> {
    if (!(url in this.text)) throw new Error(`MemoryFetcher: no text for ${url}`);
    return this.text[url]!;
  }

  async getContentLength(url: string): Promise<number | undefined> {
    return this.sizes[url];
  }
}

/** FileStore backed by an in-memory path -> bytes map. `fetch` stands in for the
 *  native download: a body deterministically derived from the artifact URL (so
 *  a test gets stable `simpleHash`es), or a pinned override, verified against
 *  the artifact's sha1 exactly as a real store would. */
export class MemoryFileStore implements FileStore {
  private readonly store = new Map<string, Uint8Array>();

  constructor(
    initial: Record<string, Uint8Array> = {},
    private readonly dir = "/instance",
    /** Optional pinned bytes per artifact URL; defaults to encoding the URL. */
    private readonly sources: Record<string, Uint8Array> = {},
  ) {
    for (const [path, bytes] of Object.entries(initial)) {
      this.store.set(path, bytes);
    }
  }

  instanceDir(): string {
    return this.dir;
  }

  async list(): Promise<LocalFile[]> {
    return [...this.store.entries()].map(([path, bytes]) => ({
      path,
      sizeBytes: bytes.length,
      sha1: simpleHash(bytes),
    }));
  }

  async fetch(artifact: ResolvedArtifact): Promise<void> {
    const bytes = this.sources[artifact.url] ?? new TextEncoder().encode(artifact.url);
    if (artifact.sha1 && simpleHash(bytes) !== artifact.sha1) {
      throw new Error(`Hash mismatch for ${artifact.path}`);
    }
    this.store.set(artifact.path, bytes);
  }

  async remove(path: string): Promise<void> {
    this.store.delete(path);
  }
}

/** Returns a fixed resolution for any input. */
export class StubVersionResolver implements VersionResolver {
  constructor(private readonly resolution: VersionResolution) {}
  async resolve(): Promise<VersionResolution> {
    return this.resolution;
  }
}

/** Hands back a fake `java` path per major version. */
export class StubJavaProvider implements JavaProvider {
  async ensure(major: number): Promise<string> {
    return `/jre/${major}/bin/java`;
  }
}

export class StubLoaderInstaller implements LoaderInstaller {
  readonly installs: Array<{ javaPath: string; specVersionId: string }> = [];

  constructor(private readonly profile: InstalledLoaderProfile) {}

  async install(input: Parameters<LoaderInstaller["install"]>[0]): Promise<InstalledLoaderProfile> {
    this.installs.push({
      javaPath: input.javaPath,
      specVersionId: input.spec.versionId,
    });
    return this.profile;
  }
}

/** Records the spec it was asked to spawn; the process exits 0. */
export class RecordingSpawner implements ProcessSpawner {
  lastSpec: LaunchSpec | null = null;
  async spawn(spec: LaunchSpec): Promise<LaunchHandle> {
    this.lastSpec = spec;
    return { pid: 1, wait: async () => 0 };
  }
}

/** Collects every progress event for assertions. */
export class CollectingProgress implements ProgressSink {
  readonly events: LaunchProgress[] = [];
  report(progress: LaunchProgress): void {
    this.events.push(progress);
  }
}

/** Assemble a full `LaunchPorts` bundle from in-memory parts, overriding any. */
export function memoryPorts(overrides: Partial<LaunchPorts> = {}): LaunchPorts {
  return {
    fetcher: new MemoryFetcher(),
    versionResolver: new StubVersionResolver({
      artifacts: [],
      mainClass: "net.minecraft.client.main.Main",
      classpath: [],
      assetIndexId: "0",
      javaMajor: 21,
      jvmArgs: [],
      gameArgs: [],
    }),
    files: new MemoryFileStore(),
    java: new StubJavaProvider(),
    spawner: new RecordingSpawner(),
    progress: new CollectingProgress(),
    ...overrides,
  };
}
