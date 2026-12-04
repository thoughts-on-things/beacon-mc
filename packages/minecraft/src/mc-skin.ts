// Resolve a Minecraft skin texture for a username or UUID using only Mojang's
// own public endpoints — no third-party head renderer (mc-heads et al.). The
// actual head cropping happens client-side in @thoughts-on-things/beacon-ui; this module just
// yields the raw 64×64 skin PNG URL so a route handler can proxy it over https.
//
// Two hops:
//   username -> UUID   GET api.mojang.com/users/profiles/minecraft/<name>
//   UUID -> skin url   GET sessionserver.mojang.com/session/minecraft/profile/<uuid>
//                      (skin url lives in a base64 `textures` property)
// Most callers already hold a UUID (call sites prefer mc_uuid over mc_username),
// so the username hop is the uncommon path.

const NAMES_API = "https://api.mojang.com/users/profiles/minecraft/";
const SESSION_API =
  "https://sessionserver.mojang.com/session/minecraft/profile/";
// Skins are content-addressed on this host. The texture URL comes back inside
// Mojang's session-server response and we then fetch it server-side, so we pin
// the host: a tampered/unexpected response can't point our fetch elsewhere.
const TEXTURE_HOST = "textures.minecraft.net";

/** A name safe to use as a seed: Minecraft usernames or a (un)dashed UUID. */
export const SKIN_SEED_RE = /^[A-Za-z0-9_-]{1,36}$/;
const UUID_RE = /^[0-9a-fA-F]{32}$/;

export function normalizeUuid(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

export function isUuidSeed(value: string): boolean {
  return UUID_RE.test(normalizeUuid(value));
}

type FetchInit = RequestInit & { next?: { revalidate?: number } };
type FetchImpl = (url: string, init?: FetchInit) => Promise<Response>;

function init(revalidate?: number): FetchInit {
  return {
    signal: AbortSignal.timeout(4000),
    ...(revalidate != null ? { next: { revalidate } } : {}),
  };
}

/** Resolve a username to its current (undashed) UUID, or null. */
export async function usernameToUuid(
  name: string,
  fetchImpl: FetchImpl = fetch,
  revalidate?: number,
): Promise<string | null> {
  const res = await fetchImpl(NAMES_API + encodeURIComponent(name), init(revalidate));
  if (!res.ok) return null;
  const json = (await res.json()) as { id?: string };
  // Only trust a well-formed UUID back from Mojang: this value is interpolated
  // into the session-server path, so reject anything that isn't 32 hex chars.
  return json.id && isUuidSeed(json.id) ? normalizeUuid(json.id) : null;
}

/** Resolve a UUID to its current skin texture URL (forced to https), or null. */
export async function uuidToSkinUrl(
  uuid: string,
  fetchImpl: FetchImpl = fetch,
  revalidate?: number,
): Promise<string | null> {
  const res = await fetchImpl(SESSION_API + normalizeUuid(uuid), init(revalidate));
  if (!res.ok) return null;
  const json = (await res.json()) as {
    properties?: Array<{ name: string; value: string }>;
  };
  const textures = json.properties?.find((p) => p.name === "textures");
  if (!textures) return null;
  try {
    const decoded = JSON.parse(
      Buffer.from(textures.value, "base64").toString("utf8"),
    ) as { textures?: { SKIN?: { url?: string } } };
    const url = decoded.textures?.SKIN?.url;
    if (typeof url !== "string") return null;
    // Force https (so the proxy never makes a mixed-content request) and pin the
    // host before returning a URL the server will fetch.
    const parsed = new URL(url.replace(/^http:/, "https:"));
    return parsed.hostname === TEXTURE_HOST ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a seed (username or UUID) to its current skin PNG URL, or null when
 * it can't be resolved. `usernameTtl` / `profileTtl` are passed to the Next
 * fetch cache as `revalidate` seconds (ignored by a plain fetch).
 */
export async function resolveSkinUrl(
  seed: string,
  opts: {
    fetchImpl?: FetchImpl;
    usernameTtl?: number;
    profileTtl?: number;
  } = {},
): Promise<string | null> {
  if (!SKIN_SEED_RE.test(seed)) return null;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const uuid = isUuidSeed(seed)
    ? normalizeUuid(seed)
    : await usernameToUuid(seed, fetchImpl, opts.usernameTtl);
  if (!uuid) return null;
  return uuidToSkinUrl(uuid, fetchImpl, opts.profileTtl);
}

// ---------------------------------------------------------------------------
// Same-origin skin proxy.
//
// The single source of truth for the `/api/skin/[seed]` route handler, which is
// otherwise identical in every app. Caching is layered: Mojang lookups are
// cached server-side via the Next fetch cache (revalidate), and the response
// carries a browser cache bounded by the profile TTL — so a player changing
// their skin propagates within that window rather than being pinned forever the
// way a stored hash would be.
// ---------------------------------------------------------------------------

const USERNAME_TTL = 60 * 60 * 24; // names rarely change
const PROFILE_TTL = 60 * 60 * 6; // skin freshness knob
const TEXTURE_TTL = 60 * 60 * 24 * 30; // texture URLs are content-addressed
// Short, so a transient Mojang outage can't pin an empty avatar for a real
// player: a fresh request retries within a minute.
const FALLBACK_TTL = 60;

// 1×1 fully-transparent PNG (RGBA 0,0,0,0): served on any miss so the
// <img>/face degrades to its background block rather than a broken-image glyph.
// (The previous constant was mislabeled — it was an OPAQUE black pixel, which
// painted skinless avatars solid black instead of showing the fallback block.)
const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64",
);

function transparent(): Response {
  return new Response(TRANSPARENT_PNG, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "cache-control": `public, max-age=${FALLBACK_TTL}`,
    },
  });
}

/**
 * Resolve `seed` to its skin and return the raw PNG as a same-origin `Response`
 * (or a transparent 1×1 on any miss). Runs on the Node.js runtime. This is the
 * entire body of each app's `/api/skin/[seed]` route — the route file just
 * awaits its `params` and returns this.
 */
export async function skinProxyResponse(seed: string): Promise<Response> {
  const f: FetchImpl = fetch;
  try {
    const skinUrl = await resolveSkinUrl(seed, {
      usernameTtl: USERNAME_TTL,
      profileTtl: PROFILE_TTL,
    });
    if (!skinUrl) return transparent();
    const tex = await f(skinUrl, init(TEXTURE_TTL));
    if (!tex.ok) return transparent();
    const body = await tex.arrayBuffer();
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": tex.headers.get("content-type") ?? "image/png",
        "cache-control": `public, max-age=${PROFILE_TTL}, stale-while-revalidate=${TEXTURE_TTL}`,
      },
    });
  } catch {
    return transparent();
  }
}
