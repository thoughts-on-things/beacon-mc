import { envArrayToMap } from "@beacon/shared/managed-env-service";
import {
  loaderSupports,
  resolveActiveLoader,
  type LoaderCapability,
  type ServerLoader,
} from "@beacon/shared/server-loader";
import { createDockerClient } from "./docker.js";

const CACHE_TTL_MS = 30_000;
let cache: { env: Record<string, string>; at: number } | null = null;

// The real inspect: hit the docker socket and read the MC container's env.
// Split out so unit tests can drive the cache without a live daemon.
async function inspectContainerEnv(): Promise<Record<string, string>> {
  const docker = createDockerClient();
  const raw = await docker.inspectRaw(
    process.env.MINECRAFT_CONTAINER ?? "minecraft",
  );
  return envArrayToMap(raw.Config?.Env);
}

// The live Minecraft container's resolved env. `TYPE`/`VERSION` and the
// rest change only on a recreate, so a short TTL spares the socket a
// round-trip per caller (mods search fires this per keystroke). A failed
// inspect is not cached and returns `{}`.
//
// The TTL alone is NOT enough: a background poller (the metrics sampler reads
// the live loader every ~5s) keeps this cache continuously warm, so right
// after Beacon recreates the container the next read would still return the
// PRE-recreate env for up to the TTL — long enough that a just-applied loadout
// reads as out-of-band drift ("Changed externally") and the editor's apply
// plan re-lists the change it just made. The recreate chokepoint calls
// `invalidateLiveContainerEnvCache` once it has committed the desired state, so
// the very next read inspects the real (new) container instead.
export async function getLiveContainerEnv(
  // Injectable for tests; production always uses the real socket inspect.
  inspect: () => Promise<Record<string, string>> = inspectContainerEnv,
): Promise<Record<string, string>> {
  return (await readLiveEnv(inspect)) ?? {};
}

// The last env a successful inspect returned. Outlives the TTL cache (and its
// invalidation) on purpose: see `getLiveLoader`.
let lastKnown: Record<string, string> | null = null;

async function readLiveEnv(
  inspect: () => Promise<Record<string, string>>,
): Promise<Record<string, string> | null> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.env;
  try {
    const env = await inspect();
    cache = { env, at: now };
    lastKnown = env;
    return env;
  } catch {
    return null;
  }
}

// Drop the cached live env so the next `getLiveContainerEnv` re-inspects. Called
// at the recreate chokepoint (commitDesiredState) the moment the container's env
// becomes the freshly-applied desired state, so drift/apply-plan reads taken
// right after an apply reflect the real container, not a pre-apply snapshot.
export function invalidateLiveContainerEnvCache(): void {
  cache = null;
}

// The loader the live container runs. RCON talks to the running
// container, so a pending managed `TYPE` override is intentionally
// ignored: telemetry must branch on what is actually up.
//
// A failed inspect falls back to the last env Beacon saw rather than to the
// default loader: a Docker hiccup on a Pumpkin server must not route calls to
// RCON and report an RCON failure that points at the wrong thing.
export async function getLiveLoader(
  inspect: () => Promise<Record<string, string>> = inspectContainerEnv,
): Promise<ServerLoader> {
  return resolveActiveLoader((await readLiveEnv(inspect)) ?? lastKnown ?? {});
}

// Whether the live server can do `capability`. Background cadences ask on
// every tick rather than once at start, so a loader switch under a long-lived
// admin-rpc turns them on or off without a restart.
export async function liveLoaderSupports(capability: LoaderCapability): Promise<boolean> {
  return loaderSupports(await getLiveLoader(), capability);
}
