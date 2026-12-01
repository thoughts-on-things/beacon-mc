import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, normalize, resolve, sep } from "node:path";
import { Readable } from "node:stream";

import { requireEnv } from "@beacon/shared/util";

import { getLiveMapAccess, vantageIndexUrl } from "@/lib/live-map";
import { liveOffline, proxyLiveArtifact } from "@/lib/live-map-proxy";
import { resolveRequester, type Requester } from "@/lib/requester";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MIME: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".vtile": "application/octet-stream",
  ".bin": "application/octet-stream",
};

// The live prefix proxies the `vantage server` protocol instead of reading
// the shared volume: `/map-app/live/<world>/[<dimension>/]<artifact>`. The
// artifact set is exactly protocol v1's read surface — nothing else can reach
// a sidecar, and only manifest-advertised coordinates can trigger a bake
// there. `world.json` is the one path web answers itself: each sidecar knows
// only its own dimension, so the index across them is web's to write.
const LIVE_PATH =
  /^live\/[^/]{1,64}\/(?:(the_nether|the_end)\/)?(world\.json|manifest\.json|players\.json|terrain\.vtexarr|tiles\/t\.-?\d+\.-?\d+\.vtile|tiles\/l\d+\.-?\d+\.-?\d+\.vlr)$/;

// The roster is the one artifact this route serves that is not terrain, and
// it is the only one with a higher bar than "signed in".
//
// Terrain is deliberately readable by a pending invitee: /pending renders the
// map as a backdrop while they wait, which is why this route admits any
// non-revoked member rather than using the approved-user guard /map itself
// has. Where real people are standing right now is not backdrop material, and
// an invite that has not been accepted yet is not a reason to hand it over —
// so both branches below re-check the caller's status for exactly this file.
const ROSTER_FILE = "players.json";

// The world index is a small JSON document admin-rpc assembles from the
// sidecars it supervises; unlike a tile it never waits on a bake.
const INDEX_FETCH_TIMEOUT_MS = 10_000;

function isRosterPath(path: string): boolean {
  return path === ROSTER_FILE || path.endsWith(`/${ROSTER_FILE}`);
}

function rosterForbidden(): Response {
  return new Response("forbidden", {
    status: 403,
    headers: { "cache-control": "no-store" },
  });
}

// Who is asking, by cookie or by native bearer.
//
// `resolveRequester` treats a launcher-session bearer exactly like a signed-in
// web cookie — the same `user_profile` status, so approval and revocation are
// enforced identically. That is what lets a native client (Beacon's launcher,
// or Vantage Desktop pointed at this origin) stream the map through the one
// proxy that already exists, which is upstream's recommended host integration:
// keep the host's session middleware and let the native client present its
// existing session header rather than inventing a second player identity.
//
// This route answers 401/403 rather than redirecting: every caller here is a
// fetch from a viewer or a native app, and a 302 to /join is a parse error to
// all of them.
async function mapRequester(request: Request): Promise<Requester | null> {
  const requester = await resolveRequester(request);
  return requester && requester.status !== "revoked" ? requester : null;
}

function unauthorized(): Response {
  return new Response("unauthorized", {
    status: 401,
    headers: { "cache-control": "no-store" },
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  const joined = (await context.params).path?.join("/") ?? "";
  if (joined === "live" || joined.startsWith("live/")) {
    return serveLive(request, joined);
  }

  const requester = await mapRequester(request);
  if (!requester) return unauthorized();

  const safe = normalize(joined).replace(/^[/\\]+/, "");
  if (!safe || safe.includes("..")) return new Response("not found", { status: 404 });

  // Scheduled mode writes the roster into the render tree, so it is served
  // from this branch as an ordinary static file — which makes this the same
  // boundary the live proxy enforces below, on the same artifact.
  if (isRosterPath(safe) && requester.status !== "approved") {
    return rosterForbidden();
  }

  // The render tree is a runtime volume, not part of the build: tell Turbopack
  // not to trace these paths, or it pulls the whole project (public/ and all)
  // into this route's server bundle.
  const root = resolve(
    /*turbopackIgnore: true*/ process.env.MAP_OUTPUT_DIR?.trim() || "/map-output",
  );
  const file = resolve(/*turbopackIgnore: true*/ root, safe);
  if (!file.startsWith(`${root}${sep}`)) return new Response("not found", { status: 404 });

  let info;
  try {
    info = await stat(/*turbopackIgnore: true*/ file);
  } catch {
    return new Response("not found", { status: 404 });
  }
  if (!info.isFile()) return new Response("not found", { status: 404 });

  const etag = `"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
  const headers = new Headers({
    "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
    // `private` because every byte on this route is behind a player session:
    // a shared cache has no way to key on that, and for the roster it would
    // be holding a live location feed. The browser cache still revalidates,
    // which is what keeps a reload cheap.
    "cache-control": "private, no-cache",
    "content-length": String(info.size),
    etag,
  });
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(Readable.toWeb(createReadStream(/*turbopackIgnore: true*/ file)) as ReadableStream, { headers });
}

// Session-gated streaming proxy for the live sidecars. The trust boundary
// from Vantage's host-integration guide: web validates the player's
// session, never forwards client-supplied Authorization, and attaches the
// internal bearer on the private hop. `If-None-Match` passes through both
// ways so an idle viewer's manifest poll costs a bodyless 304.
async function serveLive(request: Request, path: string): Promise<Response> {
  const requester = await mapRequester(request);
  if (!requester) return unauthorized();

  const match = LIVE_PATH.exec(path);
  if (!match) return new Response("not found", { status: 404 });
  // No dimension prefix means the overworld, which stays at the render root
  // exactly as `vantage render` writes it.
  const slug = match[1] ?? "overworld";
  const artifact = match[2]!;
  if (isRosterPath(artifact) && requester.status !== "approved") {
    return rosterForbidden();
  }

  if (artifact === "world.json") {
    // The index spans the sidecars, so admin-rpc builds it and both map
    // surfaces read the same one. A dimension whose process is down is
    // simply absent from it, rather than offered as a tab that fails.
    if (slug !== "overworld") return new Response("not found", { status: 404 });
    return serveWorldIndex(requester.userId);
  }

  return proxyLiveArtifact({
    request,
    actingUserId: requester.userId,
    slug,
    artifact,
  });
}

async function serveWorldIndex(actingUserId: string): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(vantageIndexUrl(), {
      headers: { authorization: `Bearer ${requireEnv("ADMIN_RPC_TOKEN")}` },
      cache: "no-store",
      signal: AbortSignal.timeout(INDEX_FETCH_TIMEOUT_MS),
    });
  } catch {
    return liveOffline();
  }
  if (!upstream.ok) return liveOffline();

  // The index is read live, but artifacts route through a 30s-cached access
  // snapshot — so a sidecar that came up during that window would be offered
  // as a tab whose manifest then 404s. Refreshing *after* reading the index
  // makes the routing table at least as new as the document it has to serve:
  // anything the index named either resolves, or has genuinely died since,
  // which is a real 404. Best-effort — a failed refresh just leaves the
  // pre-existing skew rather than costing the viewer its index.
  await getLiveMapAccess(actingUserId, { fresh: true }).catch(() => {});

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
    },
  });
}

