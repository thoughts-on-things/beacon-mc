import "server-only";

import { NextResponse } from "next/server";
import {
  ConfigApplyError,
  ConfigPlanChangedError,
  ConfigPlanError,
  parseBeaconConfig,
  type BeaconConfig,
  type ConfigRpc,
} from "@beacon/shared/config";
import { bearerToken } from "./requester";
import { resolveApiToken, type ApiTokenScope } from "./api-token";
import { rpc, RpcError } from "./rpc";

// The machine API behind `beacon config` and the OpenTofu provider. Every
// route authenticates an admin API token and talks to admin-rpc as that admin
// on the "config" channel — the one channel allowed to write sections a
// beacon.yaml manages. admin-rpc still checks role, validates input and audits
// each verb, exactly as for a dashboard edit.

export type ConfigApiContext = { userId: string; scope: ApiTokenScope; rpc: ConfigRpc };

type ErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT" | "PLAN_CHANGED" | "UPSTREAM";

export function apiError(
  status: number,
  code: ErrorCode | string,
  message: string,
  extra?: { issues?: string[]; applied?: string[]; operationIds?: string[] },
): NextResponse {
  return NextResponse.json(
    { error: { code, message, ...extra } },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export function apiJson(body: unknown): NextResponse {
  return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
}

/**
 * Authenticate the request, or return the response to send. `need: "admin"`
 * refuses read-only tokens (they export and plan, never apply).
 */
export function authenticate(
  req: Request,
  need: ApiTokenScope = "read",
): ConfigApiContext | NextResponse {
  const resolved = resolveApiToken(bearerToken(req));
  if (!resolved) {
    return apiError(
      401,
      "UNAUTHORIZED",
      "Missing or invalid API token. Create one in Admin → Config as code.",
    );
  }
  if (need === "admin" && resolved.scope !== "admin") {
    return apiError(
      403,
      "FORBIDDEN",
      "This API token is read-only: it can export and plan, not apply. Use an admin token for apply.",
    );
  }
  const requestId = req.headers.get("x-request-id")?.slice(0, 100) || crypto.randomUUID();
  return {
    userId: resolved.userId,
    scope: resolved.scope,
    rpc: (verb, args) =>
      rpc.call(verb, args, {
        userId: resolved.userId,
        requestId,
        channel: "config",
        apiTokenId: resolved.tokenId,
      }),
  };
}

/** Read `{ config }` from the body and validate it as a beacon.yaml document. */
export async function readConfigBody(
  req: Request,
): Promise<{ config: BeaconConfig; body: Record<string, unknown> } | NextResponse> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError(400, "BAD_REQUEST", "Body must be JSON: { \"config\": { ... } }");
  }
  if (!body || typeof body !== "object" || !("config" in body)) {
    return apiError(400, "BAD_REQUEST", "Body must be JSON: { \"config\": { ... } }");
  }
  const parsed = parseBeaconConfig((body as { config: unknown }).config);
  if (!parsed.ok) {
    return apiError(400, "BAD_REQUEST", "beacon.yaml is not valid", { issues: parsed.issues });
  }
  return { config: parsed.config, body: body as Record<string, unknown> };
}

/** Map an engine or admin-rpc failure to a response. */
export function engineError(err: unknown): NextResponse {
  if (err instanceof ConfigPlanError) return apiError(400, "BAD_REQUEST", err.message);
  if (err instanceof ConfigPlanChangedError) return apiError(409, "PLAN_CHANGED", err.message);
  if (err instanceof ConfigApplyError) {
    // Say what was already written, so a failed CI run can be picked up.
    const upstream = findRpcError(err.cause);
    const { status, code } = upstream ? rpcStatus(upstream) : { status: 500, code: "INTERNAL" };
    return apiError(status, code, err.message, { applied: err.applied, operationIds: err.operationIds });
  }
  if (err instanceof RpcError) {
    const { status, code } = rpcStatus(err);
    return apiError(status, code, err.message);
  }
  console.error("config api failed", err);
  return apiError(500, "INTERNAL", err instanceof Error ? err.message : String(err));
}

function rpcStatus(err: RpcError): { status: number; code: string } {
  const status =
    err.code === "BAD_REQUEST" ? 400 : err.code === "CONFLICT" ? 409 : err.code === "FORBIDDEN" ? 403 : 502;
  return { status, code: err.code };
}

/** The admin-rpc error behind a failure, through any wrapping `cause`s. */
function findRpcError(err: unknown): RpcError | null {
  for (let e = err; e; e = e instanceof Error ? e.cause : undefined) {
    if (e instanceof RpcError) return e;
  }
  return null;
}
