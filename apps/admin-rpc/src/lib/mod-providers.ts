// Process-wide provider clients with per-provider TRANSPORT resolution.
//
// Two ways to reach a provider's catalog:
//
//   direct  — straight at the provider's API. Modrinth needs nothing;
//             CurseForge needs a local CF_API_KEY (the power-user
//             override).
//   relay   — through the Atlas's mod relay (@thoughts-on-things/beacon-protocol/mod-relay)
//             using the beacon's registration credentials. The Atlas
//             holds the CurseForge key, caches responses across the
//             whole fleet, and rate-limits per beacon — the default so
//             no beacon operator ever signs up for an upstream key.
//
// Per provider the choice is: local CF_API_KEY wins for CurseForge;
// otherwise the relay when the beacon is registered AND the relay
// reports the provider available (status probe, cached); Modrinth falls
// back to direct when there's no usable relay so browsing never breaks
// for unregistered beacons.
//
// `getModProvider` stays synchronous (verb call sites are sync) by
// returning a thin switching wrapper whose methods resolve the transport
// lazily; concrete clients are memoized per (provider, transport) so
// cache + rate-limit state persists.

import {
  MOD_RELAY_BEACON_ID_HEADER,
  MOD_RELAY_STATUS_PATH,
  modRelayProviderBasePath,
  parseModRelayStatus,
  type ModRelayStatus,
} from "@thoughts-on-things/beacon-protocol/mod-relay";
import {
  DEFAULT_MOD_PROVIDER,
  MOD_PROVIDERS,
  modProviderLabel,
  type ModProvider,
  type ModProviderFetcher,
  type ModProviderId,
  type PlayerModProviderId,
  type ProviderProjectSummary,
  type ProviderSearchInput,
  type ProviderSearchResult,
  type ProviderVersion,
} from "@beacon/shared/mod-provider";
import type { ModProviderLookup } from "@beacon/shared/server-mods-service";
import { CurseForgeClient } from "@beacon/shared/curseforge-client";
import { ModrinthClient } from "@beacon/shared/modrinth-client";
import { defaultFetcher } from "@beacon/shared/provider-http";

import { resolveAtlasCredentials } from "./beacon-publisher.js";
import { getCustomModProvider } from "./custom-mod-provider.js";

const USER_AGENT = "thoughts-on-things/beacon (admin-rpc; mc-stack)";

export const CURSEFORGE_UNAVAILABLE_HINT =
  "Register this beacon with the Atlas (`beacon auth register`) to use its CurseForge relay, or set CF_API_KEY locally.";
const CURSEFORGE_RELAY_UNCONFIGURED_HINT =
  "The Atlas this beacon is registered with has no CurseForge key configured (ATLAS_CF_API_KEY). Set CF_API_KEY locally to go direct.";

function localCurseforgeKey(): string | null {
  const key = process.env.CF_API_KEY?.trim();
  return key ? key : null;
}

// ---- Relay status probe ----
//
// One authenticated GET against the Atlas, cached (success or failure)
// so transport resolution never storms the relay. A null status means
// "no usable relay": missing credentials, unreachable Atlas, or a
// malformed response.

const RELAY_PROBE_TTL_MS = 5 * 60_000;

let probeCache: { at: number; status: ModRelayStatus | null } | null = null;
let probeInFlight: Promise<ModRelayStatus | null> | null = null;

async function relayStatus(): Promise<ModRelayStatus | null> {
  const now = Date.now();
  if (probeCache && now - probeCache.at < RELAY_PROBE_TTL_MS) {
    return probeCache.status;
  }
  if (probeInFlight) return probeInFlight;
  probeInFlight = probeRelayStatus()
    .then((status) => {
      probeCache = { at: Date.now(), status };
      return status;
    })
    .finally(() => {
      probeInFlight = null;
    });
  return probeInFlight;
}

async function probeRelayStatus(): Promise<ModRelayStatus | null> {
  const creds = resolveAtlasCredentials();
  if (!creds) return null;
  try {
    const res = await fetch(`${creds.baseUrl}${MOD_RELAY_STATUS_PATH}`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${creds.secret}`,
        [MOD_RELAY_BEACON_ID_HEADER]: creds.beaconId,
      },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status !== 200) return null;
    return parseModRelayStatus(await res.json());
  } catch {
    return null;
  }
}

// Test seam: drop the cached probe so a test (or a config change) can
// re-resolve transports immediately.
export function invalidateRelayProbe(): void {
  probeCache = null;
}

// ---- Concrete clients, memoized per (provider, transport) ----

type Transport = "direct" | "relay";

const instances = new Map<string, ModProvider>();

function memo(key: string, build: () => ModProvider): ModProvider {
  let instance = instances.get(key);
  if (!instance) {
    instance = build();
    instances.set(key, instance);
  }
  return instance;
}

// Adds the beacon's relay credentials to every request; the relay
// ignores client-supplied upstream headers and attaches its own.
function relayFetcher(): ModProviderFetcher {
  return async (url, init) => {
    const creds = resolveAtlasCredentials();
    return defaultFetcher(url, {
      ...init,
      headers: {
        ...init.headers,
        ...(creds
          ? {
              authorization: `Bearer ${creds.secret}`,
              [MOD_RELAY_BEACON_ID_HEADER]: creds.beaconId,
            }
          : {}),
      },
    });
  };
}

function concreteClient(id: PlayerModProviderId, transport: Transport): ModProvider {
  if (transport === "relay") {
    const creds = resolveAtlasCredentials();
    const baseUrl = `${creds?.baseUrl ?? ""}${modRelayProviderBasePath(id)}`;
    return memo(`${id}:relay`, () =>
      id === "modrinth"
        ? new ModrinthClient({
            baseUrl,
            userAgent: USER_AGENT,
            fetcher: relayFetcher(),
          })
        : new CurseForgeClient({
            // The relay holds the real key; this placeholder header is
            // stripped and replaced on the Atlas.
            apiKey: "atlas-relay",
            baseUrl,
            userAgent: USER_AGENT,
            fetcher: relayFetcher(),
          }),
    );
  }
  if (id === "modrinth") {
    return memo("modrinth:direct", () =>
      new ModrinthClient({
        userAgent: process.env.MODRINTH_USER_AGENT ?? USER_AGENT,
      }),
    );
  }
  const apiKey = localCurseforgeKey();
  if (!apiKey) {
    throw new Error(`CurseForge is not available. ${CURSEFORGE_UNAVAILABLE_HINT}`);
  }
  return memo("curseforge:direct", () =>
    new CurseForgeClient({ apiKey, userAgent: USER_AGENT }),
  );
}

async function resolveTransport(id: PlayerModProviderId): Promise<Transport> {
  if (id === "curseforge" && localCurseforgeKey()) return "direct";
  const status = await relayStatus();
  if (status?.providers[id]?.available) return "relay";
  if (id === "modrinth") return "direct";
  throw new Error(`CurseForge is not available. ${CURSEFORGE_UNAVAILABLE_HINT}`);
}

// ---- The switching wrapper ----
//
// Keeps `getModProvider` synchronous: every call resolves the transport
// (cached probe) and delegates to the memoized concrete client.

class SwitchingProvider implements ModProvider {
  constructor(public readonly id: PlayerModProviderId) {}

  private async delegate(): Promise<ModProvider> {
    return concreteClient(this.id, await resolveTransport(this.id));
  }

  async searchProjects(input: ProviderSearchInput): Promise<ProviderSearchResult> {
    return (await this.delegate()).searchProjects(input);
  }
  async getProject(idOrSlug: string): Promise<ProviderProjectSummary> {
    return (await this.delegate()).getProject(idOrSlug);
  }
  async listVersions(
    idOrSlug: string,
    filter?: { loaders?: readonly string[]; gameVersions?: readonly string[] },
  ): Promise<ProviderVersion[]> {
    return (await this.delegate()).listVersions(idOrSlug, filter);
  }
  async getVersion(versionId: string): Promise<ProviderVersion> {
    return (await this.delegate()).getVersion(versionId);
  }
  async resolveProjects(
    idsOrSlugs: readonly string[],
  ): Promise<Map<string, ProviderProjectSummary | null>> {
    return (await this.delegate()).resolveProjects(idsOrSlugs);
  }
  invalidate(path?: string): void {
    // Both transports may hold cached responses.
    for (const transport of ["direct", "relay"] as const) {
      instances.get(`${this.id}:${transport}`)?.invalidate(path);
    }
  }
}

const switchers = new Map<PlayerModProviderId, SwitchingProvider>();

export function getModProvider(
  id: ModProviderId = DEFAULT_MOD_PROVIDER,
): ModProvider {
  // The operator's own library: local, no transport to choose.
  if (id === "custom") return getCustomModProvider();
  let switcher = switchers.get(id);
  if (!switcher) {
    switcher = new SwitchingProvider(id);
    switchers.set(id, switcher);
  }
  return switcher;
}

// The lookup shape `loadServerModCatalog` / the resolver fan out with.
export function getModProviderLookup(): ModProviderLookup {
  return (id) => getModProvider(id);
}

export type ModProviderAvailability = {
  id: ModProviderId;
  label: string;
  available: boolean;
  hint: string | null;
};

// Availability per registered provider, in registry order — the
// `mods.providers` verb's payload. Modrinth is always available (direct
// fallback); CurseForge needs a local key OR a relay that has one.
export async function modProviderAvailability(): Promise<
  ModProviderAvailability[]
> {
  const status = await relayStatus();
  return MOD_PROVIDERS.map((info) => {
    let available = true;
    let hint: string | null = null;
    if (info.id === "curseforge") {
      available =
        localCurseforgeKey() !== null ||
        status?.providers.curseforge?.available === true;
      if (!available) {
        hint =
          status !== null
            ? CURSEFORGE_RELAY_UNCONFIGURED_HINT
            : CURSEFORGE_UNAVAILABLE_HINT;
      }
    }
    return { id: info.id, label: modProviderLabel(info.id), available, hint };
  });
}

// True when every entry-bearing provider in a selection is usable —
// `mods.apply` refuses a selection whose provider can't actually deliver
// files.
export async function unavailableProviders(
  providers: Iterable<ModProviderId>,
): Promise<ModProviderId[]> {
  const availability = new Map(
    (await modProviderAvailability()).map((p) => [p.id, p.available] as const),
  );
  return [...new Set(providers)].filter((id) => availability.get(id) !== true);
}
