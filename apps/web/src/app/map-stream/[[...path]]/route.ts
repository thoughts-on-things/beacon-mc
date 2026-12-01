import { getMapConfig } from "@beacon/shared/map-config-service";

import { db } from "@/db/client";
import { getLiveMapAccess } from "@/lib/live-map";
import { proxyLiveArtifact } from "@/lib/live-map-proxy";
import {
  isMapStreamArtifact,
  mapStreamDimension,
  mapStreamWorlds,
  MAP_STREAM_DISCOVERY,
  MAP_STREAM_LEGACY_DISCOVERY,
  MAP_STREAM_OPENAPI,
  MAP_STREAM_WORLD_ID,
  MAP_STREAM_WORLDS,
} from "@/lib/map-stream";
import { resolveMapClientToken } from "@/lib/map-client-token";
import { MapClientPairingPolicyError } from "@/lib/map-client-pairing-core";
import { mapClientPairing } from "@/lib/map-client-pairing";
import { checkPairingRateLimit } from "@/lib/map-client-pairing-rate-limit";
import { bearerToken } from "@/lib/requester";
import { RequestBodyTooLargeError, readLimitedJson } from "@/lib/read-limited-json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ path?: string[] }> };

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  const path = (await context.params).path ?? [];
  if (path.length !== 1 || path[0] !== "pair") return notFound();
  if (!getMapConfig(db).mapDesktopClients) return notFound();
  const rateLimit = checkPairingRateLimit();
  if (!rateLimit.allowed) {
    return jsonError("too many pairing attempts", 429, {
      "retry-after": String(rateLimit.retryAfterSeconds),
    });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return jsonError("invalid pairing request", 415);
  }
  let input: unknown;
  try {
    input = await readLimitedJson(request, 4096);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return jsonError("invalid pairing request", 413);
    }
    return jsonError("invalid pairing request", 400);
  }
  if (!input || typeof input !== "object") return jsonError("invalid pairing request", 400);
  const { code, deviceId, deviceLabel } = input as Record<string, unknown>;
  if (
    typeof code !== "string" ||
    typeof deviceId !== "string" ||
    typeof deviceLabel !== "string"
  ) {
    return jsonError("invalid pairing request", 400);
  }

  try {
    const paired = mapClientPairing.redeem(code, deviceId, deviceLabel);
    if (!paired) return jsonError("invalid or expired pairing code", 400);
    return json({ token: paired.token, expires_at: paired.expiresAt.toISOString() });
  } catch (error) {
    if (error instanceof MapClientPairingPolicyError) return jsonError(error.message, 409);
    console.error("Vantage pairing redemption failed", error);
    return jsonError("pairing failed", 500);
  }
}

/**
 * Vantage's host-facing protocol. New clients save `/map-stream/` once and
 * receive every healthy dimension from its world list. The old
 * `/map-stream/<slug>/` shape remains read-only for one release.
 */
export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const path = (await context.params).path ?? [];
  const legacyDimension = mapStreamDimension(path[0] ?? "");
  const legacy = Boolean(legacyDimension);
  const protocolPath = legacy ? path.slice(1) : path;
  const config = getMapConfig(db);
  if (!config.mapDesktopClients) return notFound();

  if (protocolPath.join("/") === ".well-known/vantage") {
    return json(legacy ? MAP_STREAM_LEGACY_DISCOVERY : MAP_STREAM_DISCOVERY);
  }

  const caller = resolveMapClientToken(bearerToken(request));
  if (!caller) return unauthorized();
  if (caller.status !== "approved") return forbidden();

  const joined = protocolPath.join("/");
  if (joined === "v1/openapi.json") return json(MAP_STREAM_OPENAPI);
  if (joined === "v1/worlds") {
    if (legacy) return json(MAP_STREAM_WORLDS);
    try {
      const access = await getLiveMapAccess(caller.userId);
      if (!access.enabled) return unavailable();
      return json(mapStreamWorlds(access.dimensions.map((dimension) => dimension.slug)));
    } catch {
      return unavailable();
    }
  }

  const target = legacy
    ? legacyArtifact(protocolPath, legacyDimension!.slug)
    : unifiedArtifact(protocolPath);
  if (!target || !isMapStreamArtifact(target.artifact)) return notFound();
  if (target.artifact === "players.json" && !config.mapLivePlayers) return notFound();

  return proxyLiveArtifact({
    request,
    actingUserId: caller.userId,
    slug: target.slug,
    artifact: target.artifact,
  });
}

function legacyArtifact(path: string[], slug: string) {
  const prefix = ["v1", "worlds", MAP_STREAM_WORLD_ID];
  if (!prefix.every((part, index) => path[index] === part)) return null;
  return { slug, artifact: path.slice(prefix.length).join("/") };
}

function unifiedArtifact(path: string[]) {
  if (path[0] !== "v1" || path[1] !== "worlds") return null;
  const dimension = mapStreamDimension(path[2] ?? "");
  if (!dimension) return null;
  return { slug: dimension.slug, artifact: path.slice(3).join("/") };
}

function json(body: unknown): Response {
  return new Response(`${JSON.stringify(body)}\n`, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function jsonError(
  error: string,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(`${JSON.stringify({ error })}\n`, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function notFound(): Response {
  return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
}

function unauthorized(): Response {
  return new Response("unauthorized", {
    status: 401,
    headers: { "cache-control": "no-store", "www-authenticate": "Bearer" },
  });
}

function forbidden(): Response {
  return new Response("forbidden", { status: 403, headers: { "cache-control": "no-store" } });
}

function unavailable(): Response {
  return new Response("map unavailable", {
    status: 503,
    headers: { "cache-control": "no-store", "retry-after": "5" },
  });
}
