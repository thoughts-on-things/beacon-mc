/**
 * Native `@beacon/launch` ports for the Tauri launcher.
 *
 * The launch engine is pure and runs in the webview; these adapters give it the
 * real world. JSON metadata (the loadout manifest, Mojang/Fabric version meta)
 * comes through the http plugin (`Fetcher`); artifact bytes, Java discovery, and
 * the JVM spawn go to the Rust commands in `src-tauri/` — so big downloads never
 * cross the IPC boundary as bytes (see `instance_fetch`). Build the bundle with
 * `createNativePorts` and hand it to `runLaunch`.
 */
import {
  createVersionResolver,
  type Fetcher,
  type FileStore,
  type InstalledLoaderProfile,
  type JavaProvider,
  type LoaderInstaller,
  type LoaderInstallerSpec,
  type LaunchHandle,
  type LaunchPorts,
  type LaunchProgress,
  type LaunchSpec,
  type LocalFile,
  type Platform,
  type ProcessSpawner,
  type ProgressSink,
  type ResolvedArtifact,
} from "@beacon/launch";
import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import { getLocalManifest } from "./local-manifest";
import { isTauri } from "./tauri";

const CONNECT_TIMEOUT_MS = 30_000;

/** Where to attach the launcher's Beacon session: only requests to this beacon
 *  origin carry the bearer (the engine also fetches Mojang/Fabric, which must
 *  NOT see it). */
interface FetcherAuth {
  origin: string;
  token: string | null;
}

/** JSON-only fetcher over the CORS-exempt http plugin (relative `fetch` in dev).
 *  When `auth` is given, same-origin requests carry `Authorization: Bearer` so
 *  the engine's member-only manifest fetch is authorized like a web member. */
function createFetcher(auth?: FetcherAuth): Fetcher {
  // Native: bound the connect phase so an unreachable host fails the resolve
  // step with an error instead of leaving the launch screen spinning.
  const doFetch: typeof fetch = isTauri()
    ? (input, init) => tauriFetch(input, { ...init, connectTimeout: CONNECT_TIMEOUT_MS })
    : fetch;
  const headersFor = (url: string): Record<string, string> | undefined => {
    if (!auth?.token) return undefined;
    try {
      if (new URL(url).origin === auth.origin) {
        return { Authorization: `Bearer ${auth.token}` };
      }
    } catch {
      /* a non-absolute URL never matches the beacon origin */
    }
    return undefined;
  };
  return {
    async getJson<T>(url: string): Promise<T> {
      const local = localManifestForUrl(url, auth?.origin);
      if (local) return local as T;
      const headers = headersFor(url);
      const res = await doFetch(url, headers ? { headers } : undefined);
      if (!res.ok) throw new Error(`GET ${url} responded ${res.status}`);
      return (await res.json()) as T;
    },
    async getText(url: string): Promise<string> {
      const headers = headersFor(url);
      const res = await doFetch(url, headers ? { headers } : undefined);
      if (!res.ok) throw new Error(`GET ${url} responded ${res.status}`);
      return await res.text();
    },
    async getContentLength(url: string): Promise<number | undefined> {
      const headers = headersFor(url);
      // Only a progress hint: a failed HEAD must not fail the whole resolve
      // (the download itself surfaces real network errors).
      let res: Response;
      try {
        res = await doFetch(url, { method: "HEAD", ...(headers ? { headers } : {}) });
      } catch {
        return undefined;
      }
      if (!res.ok) return undefined;
      const value = res.headers.get("content-length");
      if (!value) return undefined;
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
    },
  };
}

function localManifestForUrl(url: string, origin?: string): unknown | null {
  if (!origin) return null;
  let loadoutId: string;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) return null;
    const match = parsed.pathname.match(/^\/i\/([^/]+)\/manifest\.json$/);
    if (!match) return null;
    loadoutId = decodeURIComponent(match[1] ?? "");
  } catch {
    return null;
  }
  return getLocalManifest({ beaconOrigin: origin, loadoutId });
}

/** Files of one install, scoped to a loadout id by the Rust side. */
class NativeFileStore implements FileStore {
  constructor(
    private readonly loadoutId: string,
    private readonly dir: string,
  ) {}

  instanceDir(): string {
    return this.dir;
  }

  list(): Promise<LocalFile[]> {
    return invoke<LocalFile[]>("instance_list", { loadoutId: this.loadoutId });
  }

  async fetch(artifact: ResolvedArtifact): Promise<void> {
    await invoke("instance_fetch", { loadoutId: this.loadoutId, artifact });
  }

  async remove(path: string): Promise<void> {
    await invoke("instance_remove", { loadoutId: this.loadoutId, path });
  }
}

class NativeJavaProvider implements JavaProvider {
  constructor(private readonly preferBundled: boolean) {}
  ensure(major: number): Promise<string> {
    return invoke<string>("java_ensure", { major, preferBundled: this.preferBundled });
  }
}

class NativeLoaderInstaller implements LoaderInstaller {
  constructor(private readonly loadoutId: string) {}

  install(input: {
    javaPath: string;
    spec: LoaderInstallerSpec;
  }): Promise<InstalledLoaderProfile> {
    return invoke<InstalledLoaderProfile>("loader_install", {
      loadoutId: this.loadoutId,
      javaPath: input.javaPath,
      spec: input.spec,
    });
  }
}

class NativeProcessSpawner implements ProcessSpawner {
  async spawn(spec: LaunchSpec): Promise<LaunchHandle> {
    const { id, pid } = await invoke<{ id: number; pid: number }>("launch_spawn", {
      spec,
    });
    return {
      id,
      pid,
      wait: () => invoke<number>("launch_wait", { id }),
      kill: () => invoke<void>("launch_kill", { id }),
    };
  }
}

class CallbackProgress implements ProgressSink {
  constructor(private readonly onReport: (progress: LaunchProgress) => void) {}
  report(progress: LaunchProgress): void {
    this.onReport(progress);
  }
}

/** The host OS/arch in the resolver's vocabulary. The webview has no `process`,
 *  so it can't detect this itself — Rust reports it. */
export async function launcherTarget(): Promise<Platform> {
  const target = await invoke<{ os: string; arch: string }>("launcher_target");
  return { os: target.os as Platform["os"], arch: target.arch };
}

export interface NativePortsInput {
  loadoutId: string;
  /** Absolute instance dir from the `instance_dir` command (resolved first). */
  instanceDir: string;
  /** Host target from `launcherTarget`, pinned for the resolver's rules. */
  platform: Platform;
  /** Settings' "Java runtime": bundled = download a managed JRE; system = use
   *  the user's own `java`. */
  preferBundled: boolean;
  onProgress: (progress: LaunchProgress) => void;
  /** The beacon this loadout resolves from — its manifest fetch carries the
   *  launcher session bearer. Omit for a public/shared loadout that needs none. */
  beaconOrigin?: string;
  /** The launcher's Beacon session for `beaconOrigin` (already linked by the
   *  caller before launch). */
  beaconSession?: string | null;
}

/** Assemble the full port bundle for a real, native launch. */
export function createNativePorts(input: NativePortsInput): LaunchPorts {
  const fetcher = createFetcher(
    input.beaconOrigin
      ? { origin: input.beaconOrigin, token: input.beaconSession ?? null }
      : undefined,
  );
  return {
    fetcher,
    versionResolver: createVersionResolver(fetcher, input.platform),
    files: new NativeFileStore(input.loadoutId, input.instanceDir),
    java: new NativeJavaProvider(input.preferBundled),
    loaderInstaller: new NativeLoaderInstaller(input.loadoutId),
    spawner: new NativeProcessSpawner(),
    progress: new CallbackProgress(input.onProgress),
  };
}
