import { shouldPublishMap } from "@thoughts-on-things/beacon-protocol/publish";
import { requireEnv } from "@beacon/shared/util";

import { getAtlasListing } from "@/lib/atlas-listing";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The public federated read surface: the world index, and each dimension's
// terrain. `world.json` and the overworld sit at the root; the nether and the
// end are one directory down, exactly as `vantage render` writes them.
//
// `players.json` is deliberately absent, and must stay absent. A live player
// map is a live location feed for real people; the Atlas listing is public,
// and the beacon's own session-gated /map is the only place Beacon serves a
// roster.
const ARTIFACT =
  /^(?:(?:the_nether|the_end)\/)?(?:manifest\.json|terrain\.vtexarr|tiles\/t\.-?\d+\.-?\d+\.vtile|tiles\/l\d+\.-?\d+\.-?\d+\.vlr)$|^world\.json$/;
const FETCH_TIMEOUT_MS = 60_000;

export async function OPTIONS(request: Request): Promise<Response> {
  const cors = corsHeaders(request);
  if (!cors) return new Response("forbidden", { status: 403 });
  cors.set("access-control-allow-methods", "GET, OPTIONS");
  cors.set("access-control-allow-headers", "If-None-Match");
  cors.set("access-control-max-age", "86400");
  return new Response(null, { status: 204, headers: cors });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  const cors = corsHeaders(request);
  if (!cors) return new Response("forbidden", { status: 403 });

  const listing = getAtlasListing();
  if (!shouldPublishMap(listing)) return withCors(notFound(), cors);

  const artifact = (await context.params).path?.join("/") ?? "";
  if (!ARTIFACT.test(artifact)) return withCors(notFound(), cors);

  const base = requireEnv("ADMIN_RPC_URL").replace(/\/+$/, "");
  const headers = new Headers({
    authorization: `Bearer ${requireEnv("ADMIN_RPC_TOKEN")}`,
  });
  const revalidator = request.headers.get("if-none-match");
  if (revalidator) headers.set("if-none-match", revalidator);

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/server/vantage/${artifact}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return withCors(unavailable(), cors);
  }

  const responseHeaders = new Headers(cors);
  responseHeaders.set("cache-control", "public, no-cache, must-revalidate");
  for (const name of ["content-type", "etag"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  if (upstream.status === 304) {
    return new Response(null, { status: 304, headers: responseHeaders });
  }
  if (!upstream.ok) {
    return new Response(upstream.status === 404 ? "not found" : "unavailable", {
      status: upstream.status === 404 ? 404 : 503,
      headers: responseHeaders,
    });
  }
  return new Response(upstream.body, { status: 200, headers: responseHeaders });
}

function corsHeaders(request: Request): Headers | null {
  const allowed = atlasOrigin();
  const origin = request.headers.get("origin");
  if (origin && origin !== allowed) return null;
  return new Headers({
    "access-control-allow-origin": allowed,
    "access-control-expose-headers": "ETag",
    vary: "Origin",
  });
}

function atlasOrigin(): string {
  const raw = process.env.BEACON_ATLAS_URL?.trim() || requireEnv("BEACON_AUTH_ISSUER");
  return new URL(raw).origin;
}

function withCors(response: Response, cors: Headers): Response {
  const headers = new Headers(response.headers);
  cors.forEach((value, key) => headers.set(key, value));
  return new Response(response.body, { status: response.status, headers });
}

function notFound(): Response {
  return new Response("not found", {
    status: 404,
    headers: { "cache-control": "no-store" },
  });
}

function unavailable(): Response {
  return new Response("Vantage stream unavailable", {
    status: 503,
    headers: { "cache-control": "no-store" },
  });
}
