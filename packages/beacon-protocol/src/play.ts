// The `beacon://play` deep-link contract.
//
// A beacon's "Play" button encodes a loadout *and the beacon's own origin* so
// the launcher (or `beacon play`) knows which beacon to fetch the loadout
// manifest from — loadouts live on each beacon's web app, not on Atlas. This
// is a bilateral wire contract: apps/web builds the link, the launcher/CLI
// parse it. It lives in `@thoughts-on-things/beacon-protocol` (not the launch engine) so the web
// side can build links without depending on the launcher.
//
// Format: `beacon://play/<loadoutId>?host=<url-encoded beacon origin>`
// e.g.    `beacon://play/lo_8fa2c1?host=https%3A%2F%2Fplay.example`
//
// The link carries NO credential. Member-only access is authorized by the
// launcher's own first-party Beacon session — a silent, Atlas-brokered link the
// launcher establishes per beacon (see apps/launcher/src/lib/beacon-session.ts
// and apps/web/src/app/auth/launcher/*) and presents as `Authorization: Bearer`
// on the manifest fetch. So the same link works whether or not the loadout is
// public, and a stale link can never carry a dead token.

/** Where a play link points: a loadout on a specific beacon. */
export interface PlayTarget {
  /** Full origin of the beacon's web app (scheme + host + port), normalized —
   *  e.g. `http://localhost:3000`, `https://play.example`. */
  beaconOrigin: string;
  /** The loadout to resolve from `<beaconOrigin>/i/<loadoutId>`. */
  loadoutId: string;
}

/**
 * What a beacon advertises at `GET /api/play`: its current (active) loadout and
 * whether the launcher can one-click play it. Loadouts live on the beacon, not
 * Atlas, so the launcher resolves this from a directory beacon's `publicUrl` to
 * launch straight from Browse — no `beacon://play` deep link needed.
 *
 * This is the public, low-sensitivity descriptor (the same facts the beacon's
 * own home page shows on its Play button); the heavy mod list still comes from
 * the gated `/i/<loadoutId>/manifest.json` at launch time.
 */
export interface ActivePlayTarget {
  /** The active loadout's id — the deep-link target and the install-record key. */
  loadoutId: string;
  /** Display name of the client pack. */
  name: string;
  /** One-line summary, or null. */
  summary: string | null;
  /** Loader id (`fabric`/`quilt`/`vanilla`/…), for display. `vanilla` means
   *  nothing to install client-side — the stock client just connects. */
  loader: string;
  /** Minecraft version. */
  mcVersion: string;
  /** True when the launcher can resolve/install + boot the loadout (plain
   *  vanilla, Fabric/Quilt metadata, or Forge/NeoForge official installers). */
  launchable: boolean;
  /** True when the loadout's manifest is publicly fetchable (a `shared` loadout).
   *  A false value still may be playable: the launcher can authorize the gated
   *  manifest through its first-party Beacon session at launch time. */
  shared: boolean;
}

/**
 * Validate an untrusted `GET /api/play` payload into an {@link ActivePlayTarget},
 * or null if it isn't one. Mirrors the defensive parsing the launcher applies to
 * any beacon-served JSON.
 */
export function parseActivePlayTarget(data: unknown): ActivePlayTarget | null {
  if (typeof data !== "object" || data === null) return null;
  const raw = data as Record<string, unknown>;
  if (typeof raw.loadoutId !== "string" || !raw.loadoutId) return null;
  if (typeof raw.name !== "string") return null;
  if (typeof raw.loader !== "string") return null;
  if (typeof raw.mcVersion !== "string") return null;
  if (typeof raw.launchable !== "boolean") return null;
  if (typeof raw.shared !== "boolean") return null;
  return {
    loadoutId: raw.loadoutId,
    name: raw.name,
    summary: typeof raw.summary === "string" ? raw.summary : null,
    loader: raw.loader,
    mcVersion: raw.mcVersion,
    launchable: raw.launchable,
    shared: raw.shared,
  };
}

/** The `play` action segment — `beacon://play/...`. */
const PLAY_ACTION = "play";

/**
 * Build a `beacon://play` deep link. Throws if `beaconOrigin` is not a valid
 * http(s) origin or `loadoutId` is empty — both are programming errors at the
 * call site (the web Play button always has a real origin + id).
 */
export function buildPlayUri(target: PlayTarget): string {
  const origin = normalizeOrigin(target.beaconOrigin);
  if (!origin) {
    throw new Error(`buildPlayUri: invalid beacon origin "${target.beaconOrigin}"`);
  }
  const id = target.loadoutId.trim();
  if (!id) throw new Error("buildPlayUri: loadoutId is required");
  const params = new URLSearchParams({ host: origin });
  return `beacon://${PLAY_ACTION}/${encodeURIComponent(id)}?${params.toString()}`;
}

/**
 * Parse a `beacon://play` deep link. Returns null for anything that isn't a
 * well-formed play link carrying a loadout id and a valid http(s) `host`
 * origin — a malformed or hostile link simply doesn't resolve.
 */
export function parsePlayUri(uri: string): PlayTarget | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== "beacon:") return null;
  // `beacon://play/<id>` parses with hostname === "play".
  if (url.hostname !== PLAY_ACTION) return null;

  const firstSegment = url.pathname.split("/").filter(Boolean)[0];
  if (!firstSegment) return null;
  const loadoutId = safeDecode(firstSegment);
  if (!loadoutId) return null;

  const host = url.searchParams.get("host");
  if (!host) return null;
  const beaconOrigin = normalizeOrigin(host);
  if (!beaconOrigin) return null;

  return { beaconOrigin, loadoutId };
}

/** Validate + normalize an http(s) origin (drops any path/query/fragment).
 *  Returns null for anything that isn't http or https. */
function normalizeOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.origin;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}
