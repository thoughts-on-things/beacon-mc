// Atlas mod relay: the wire contract between a beacon and the Atlas's
// central mod-provider gateway.
//
// The Atlas fronts every provider's catalog API for registered beacons:
// one place holds upstream credentials (CurseForge's key never leaves
// the Atlas), responses are cached across ALL beacons, and per-beacon
// rate limits protect the shared upstream quota. A beacon calls
//
//   {atlas}/api/mods/{provider}/{upstream path}?{query}
//
// with its registration credentials (`Authorization: Bearer <secret>` +
// `X-Beacon-Id`), and the relay forwards the allowlisted subset below to
// the provider's real API. The allowlist lives HERE — shared by the
// Atlas (enforcement) and admin-rpc (so a client change that needs a new
// route shows up as a contract change, not a mysterious 404).

export const MOD_RELAY_BASE_PATH = "/api/mods";
export const MOD_RELAY_STATUS_PATH = "/api/mods/status";

// Beacon identity header accompanying the bearer secret. The heartbeat
// carries its beacon id in the body; relay calls are mostly GETs, so the
// id rides a header instead.
export const MOD_RELAY_BEACON_ID_HEADER = "x-beacon-id";

// Upstream base URLs, owned by the relay — a beacon cannot point the
// Atlas at an arbitrary origin.
export const MOD_RELAY_UPSTREAMS = {
  modrinth: "https://api.modrinth.com/v2",
  curseforge: "https://api.curseforge.com/v1",
} as const;

export type ModRelayProvider = keyof typeof MOD_RELAY_UPSTREAMS;

export const MOD_RELAY_PROVIDERS = Object.keys(
  MOD_RELAY_UPSTREAMS,
) as readonly ModRelayProvider[];

export function isModRelayProvider(value: string): value is ModRelayProvider {
  return Object.prototype.hasOwnProperty.call(MOD_RELAY_UPSTREAMS, value);
}

// The relay path a beacon-side client uses as its API base for one
// provider (append the provider client's usual upstream paths).
export function modRelayProviderBasePath(provider: ModRelayProvider): string {
  return `${MOD_RELAY_BASE_PATH}/${provider}`;
}

// ---- Route allowlist ----
//
// Exactly the calls the shared provider clients make (see
// modrinth-client.ts / curseforge-client.ts): search, project lookup,
// version/file listing, and CurseForge's bulk file + category lookups.
// Patterns match the UPSTREAM subpath (no query string); id/slug
// segments tolerate percent-encoding.

export type ModRelayMethod = "GET" | "POST";

export type ModRelayRoute = {
  method: ModRelayMethod;
  pattern: RegExp;
};

// One URL-encoded path segment (slug, id, or percent-escaped bytes).
const SEG = "[A-Za-z0-9._%!\\-~]+";

export const MOD_RELAY_ROUTES: Record<
  ModRelayProvider,
  readonly ModRelayRoute[]
> = {
  modrinth: [
    { method: "GET", pattern: new RegExp(`^/search$`) },
    { method: "GET", pattern: new RegExp(`^/project/${SEG}$`) },
    { method: "GET", pattern: new RegExp(`^/project/${SEG}/version$`) },
    { method: "GET", pattern: new RegExp(`^/version/${SEG}$`) },
  ],
  curseforge: [
    { method: "GET", pattern: new RegExp(`^/mods/search$`) },
    { method: "GET", pattern: new RegExp(`^/mods/\\d+$`) },
    { method: "GET", pattern: new RegExp(`^/mods/\\d+/files$`) },
    { method: "POST", pattern: new RegExp(`^/mods/files$`) },
    { method: "GET", pattern: new RegExp(`^/categories$`) },
  ],
};

export function isAllowedModRelayRoute(
  provider: ModRelayProvider,
  method: string,
  upstreamPath: string,
): boolean {
  const normalizedMethod = method.toUpperCase();
  return MOD_RELAY_ROUTES[provider].some(
    (route) =>
      route.method === normalizedMethod && route.pattern.test(upstreamPath),
  );
}

// Cap for relayed POST bodies (CurseForge bulk file lookups are tiny;
// anything larger is not a legitimate relay call).
export const MOD_RELAY_MAX_BODY_BYTES = 16 * 1024;

// ---- Status ----
//
// What the relay can serve RIGHT NOW. Registration is static; CurseForge
// availability depends on the Atlas holding an API key. Beacons probe
// this (cached) to decide relay vs direct transport and what the picker
// should offer.

export type ModRelayStatus = {
  providers: Record<ModRelayProvider, { available: boolean }>;
};

export function parseModRelayStatus(raw: unknown): ModRelayStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const providers = (raw as { providers?: unknown }).providers;
  if (!providers || typeof providers !== "object") return null;
  const out = {} as ModRelayStatus["providers"];
  for (const provider of MOD_RELAY_PROVIDERS) {
    const entry = (providers as Record<string, unknown>)[provider];
    if (!entry || typeof entry !== "object") return null;
    const available = (entry as { available?: unknown }).available;
    if (typeof available !== "boolean") return null;
    out[provider] = { available };
  }
  return { providers: out };
}
