import { Hono, type Context } from "hono";
import {
  type Caller,
  requestEnvelopeSchema,
  type RpcResponse,
} from "@beacon/shared/rpc";
import { writeAudit } from "./lib/audit.js";
import { resolveCaller } from "./lib/authz.js";
import { RateLimiter, type RateLimitSpec } from "./lib/rate-limit.js";
import type { DB } from "./db/client.js";
import { VerbRegistry } from "./verbs/registry.js";
import * as systemVerbs from "./verbs/system.js";
import { add, remove, reconcile, list } from "./verbs/allowlist.js";
import * as consoleVerbs from "./verbs/console.js";
import * as opsVerbs from "./verbs/ops.js";
import * as summaryVerbs from "./verbs/summary.js";
import * as operationsVerbs from "./verbs/operations.js";
import * as lifecycleVerbs from "./verbs/lifecycle.js";
import * as snapshotVerbs from "./verbs/snapshot.js";
import * as modsVerbs from "./verbs/mods.js";
import * as customModsVerbs from "./verbs/custom-mods.js";
import * as voiceVerbs from "./verbs/voice.js";
import * as bedrockVerbs from "./verbs/bedrock.js";
import * as sparkVerbs from "./verbs/spark.js";
import * as loaderVerbs from "./verbs/loader.js";
import * as clientModsVerbs from "./verbs/client-mods.js";
import * as mapVerbs from "./verbs/map.js";
import * as atlasVerbs from "./verbs/atlas.js";
import * as worldsVerbs from "./verbs/worlds.js";
import * as loadoutsVerbs from "./verbs/loadouts.js";
import { announcerGet, announcerSet, bridgeSay } from "./verbs/chat.js";
import * as gameVerbs from "./verbs/game.js";
import * as configVerbs from "./verbs/config.js";
import { configSectionForCall } from "@beacon/shared/config";
import { getConfigManaged } from "@beacon/shared/config-managed-service";
import {
  posture as securityPosture,
  connections as securityConnections,
  banlist as securityBanlist,
  ban as securityBan,
  pardon as securityPardon,
  banIp as securityBanIp,
  pardonIp as securityPardonIp,
  setNetworkHardening as securitySetNetworkHardening,
} from "./verbs/security.js";

export function buildRegistry(): VerbRegistry {
  const registry = new VerbRegistry();
  for (const verb of Object.values(systemVerbs)) registry.register(verb);
  registry.register(add);
  registry.register(remove);
  registry.register(reconcile);
  registry.register(list);
  registry.register(consoleVerbs.execute);
  registry.register(consoleVerbs.catalog);
  registry.register(opsVerbs.reconcile);
  registry.register(opsVerbs.list);
  for (const verb of Object.values(summaryVerbs)) registry.register(verb);
  for (const verb of Object.values(operationsVerbs)) registry.register(verb);
  for (const verb of Object.values(lifecycleVerbs)) registry.register(verb);
  for (const verb of Object.values(snapshotVerbs)) registry.register(verb);
  for (const verb of Object.values(modsVerbs)) registry.register(verb);
  for (const verb of Object.values(customModsVerbs)) registry.register(verb);
  for (const verb of Object.values(voiceVerbs)) registry.register(verb);
  for (const verb of Object.values(bedrockVerbs)) registry.register(verb);
  for (const verb of Object.values(sparkVerbs)) registry.register(verb);
  for (const verb of Object.values(loaderVerbs)) registry.register(verb);
  for (const verb of Object.values(clientModsVerbs)) registry.register(verb);
  for (const verb of Object.values(mapVerbs)) registry.register(verb);
  for (const verb of Object.values(atlasVerbs)) registry.register(verb);
  for (const verb of Object.values(worldsVerbs)) registry.register(verb);
  for (const verb of Object.values(loadoutsVerbs)) registry.register(verb);
  registry.register(bridgeSay);
  registry.register(announcerGet);
  registry.register(announcerSet);
  for (const verb of Object.values(gameVerbs)) registry.register(verb);
  for (const verb of Object.values(configVerbs)) registry.register(verb);
  registry.register(securityPosture);
  registry.register(securityConnections);
  registry.register(securityBanlist);
  registry.register(securityBan);
  registry.register(securityPardon);
  registry.register(securityBanIp);
  registry.register(securityPardonIp);
  registry.register(securitySetNetworkHardening);
  registry.assertComplete();
  return registry;
}

// Turn a Zod parse failure into a readable one-line message instead of the
// raw issues JSON (which leaks straight into the client's error toast). Each
// issue becomes `<path>: <message>`; pathless (root) issues drop the prefix.
export function formatZodError(error: {
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>;
}): string {
  const parts = error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
  return parts.length > 0 ? parts.join("; ") : "invalid request";
}

type Deps = { db: DB; registry: VerbRegistry; rateLimiter?: RateLimiter };

const MAX_RPC_BODY_BYTES = 128 * 1024;

export function buildRpcRouter({ db, registry, rateLimiter }: Deps): Hono {
  const app = new Hono();
  const limiter = rateLimiter ?? new RateLimiter();

  app.post("/rpc/:verb", async (c) => {
    const verbName = c.req.param("verb");
    const verb = registry.get(verbName);
    if (!verb) return errorJson(c, 404, "NOT_FOUND", `unknown verb: ${verbName}`);

    let rawBody: unknown;
    try {
      rawBody = await readLimitedJson(c.req.raw, MAX_RPC_BODY_BYTES);
    } catch (err) {
      const status = err instanceof RpcBodyTooLargeError ? 413 : 400;
      const message =
        err instanceof RpcBodyTooLargeError ? "request body too large" : "invalid envelope";
      return errorJson(c, status, "BAD_REQUEST", message);
    }

    const parsed = requestEnvelopeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorJson(c, 400, "BAD_REQUEST", "invalid envelope");
    }
    const { args: rawArgs, caller } = parsed.data;

    const resolvedCaller = resolveCaller(db, caller.userId);
    if (!resolvedCaller) {
      return auditAndError(
        db,
        c,
        verbName,
        rawArgs,
        caller,
        null,
        403,
        "FORBIDDEN",
        "caller not found",
      );
    }
    if (resolvedCaller.status !== "approved") {
      return auditAndError(
        db,
        c,
        verbName,
        rawArgs,
        caller,
        resolvedCaller.userId,
        403,
        "FORBIDDEN",
        `caller status: ${resolvedCaller.status}`,
      );
    }
    if (
      !(verb.spec.allowedRoles as readonly string[]).includes(
        resolvedCaller.role,
      )
    ) {
      return auditAndError(
        db,
        c,
        verbName,
        rawArgs,
        caller,
        resolvedCaller.userId,
        403,
        "FORBIDDEN",
        `role ${resolvedCaller.role} not allowed for ${verbName}`,
      );
    }

    const argsParsed = verb.spec.input.safeParse(rawArgs);
    if (!argsParsed.success) {
      return auditAndError(
        db,
        c,
        verbName,
        rawArgs,
        caller,
        resolvedCaller.userId,
        400,
        "BAD_REQUEST",
        formatZodError(argsParsed.error),
      );
    }

    // A section a `beacon.yaml` manages is changed only by applying the file.
    // Dashboard edits would be silently reverted by the next apply, so they
    // are refused here, at the one boundary every write crosses.
    if (caller.channel !== "config") {
      const section = configSectionForCall(verbName, argsParsed.data);
      if (section) {
        const managed = getConfigManaged(db);
        if (managed.sections.includes(section)) {
          const where = managed.source ? ` (${managed.source})` : "";
          return auditAndError(
            db,
            c,
            verbName,
            argsParsed.data,
            caller,
            resolvedCaller.userId,
            409,
            "CONFLICT",
            `${section} is managed in beacon.yaml${where}. Change it there, or stop managing it from Admin → Config as code.`,
          );
        }
      }
    }

    const rateSpec = (verb.spec as { rateLimit?: RateLimitSpec }).rateLimit;
    if (rateSpec) {
      const decision = limiter.check(resolvedCaller.userId, verbName, rateSpec);
      if (!decision.allowed) {
        const retryAfterSec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
        const auditId = writeAudit(db, {
          actorUserId: resolvedCaller.userId,
          verb: verbName,
          argsJson: auditArgsJson(verbName, argsParsed.data),
          resultStatus: "error",
          resultSummary: `rate limit exceeded; retry after ${retryAfterSec}s`,
          ...auditCaller(caller),
        });
        c.header("Retry-After", String(retryAfterSec));
        return c.json(
          {
            ok: false,
            auditId,
            error: {
              code: "RATE_LIMITED",
              message: `rate limit exceeded; retry after ${retryAfterSec}s`,
            },
          },
          429,
        );
      }
    }

    try {
      const result = await verb.handler(argsParsed.data as never, {
        db,
        caller: resolvedCaller,
        requestId: caller.requestId,
      });
      const auditId = writeAudit(db, {
        actorUserId: resolvedCaller.userId,
        verb: verbName,
        argsJson: auditArgsJson(verbName, argsParsed.data),
        resultStatus: "ok",
        resultSummary: null,
        ...auditCaller(caller),
      });
      const response: RpcResponse<unknown> = { ok: true, result, auditId };
      return c.json(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const auditId = writeAudit(db, {
        actorUserId: resolvedCaller.userId,
        verb: verbName,
        argsJson: auditArgsJson(verbName, argsParsed.data),
        resultStatus: "error",
        resultSummary: message.slice(0, 500),
        ...auditCaller(caller),
      });
      const response: RpcResponse<unknown> = {
        ok: false,
        auditId,
        error: { code: "INTERNAL", message },
      };
      return c.json(response, 500);
    }
  });

  return app;
}

function errorJson(
  c: Context,
  status: 400 | 401 | 403 | 404 | 413 | 500,
  code: string,
  message: string,
) {
  return c.json({ ok: false, auditId: null, error: { code, message } }, status);
}

function auditAndError(
  db: DB,
  c: Context,
  verbName: string,
  args: unknown,
  caller: Caller,
  resolvedUserId: string | null,
  status: 400 | 403 | 409,
  code: string,
  message: string,
) {
  const auditId = writeAudit(db, {
    actorUserId: resolvedUserId,
    verb: verbName,
    argsJson: auditArgsJson(verbName, args),
    resultStatus: "error",
    resultSummary: message.slice(0, 500),
    ...auditCaller(caller),
  });
  return c.json(
    { ok: false, auditId, error: { code, message } },
    status,
  );
}

/** The caller fields every audit row carries: request, surface and token. */
function auditCaller(caller: Caller) {
  return {
    requestId: caller.requestId,
    channel: caller.channel ?? "dashboard",
    apiTokenId: caller.apiTokenId ?? null,
  };
}

function safeJson(value: unknown): string | null {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

const AUDIT_REDACTED = "[redacted]";
const SENSITIVE_AUDIT_FIELD_NAMES = new Set([
  "password",
  "repoPassword",
  "secretAccessKey",
  "clientSecret",
  "token",
  "accessToken",
  "refreshToken",
]);

function auditArgsJson(_verbName: string, value: unknown): string | null {
  return safeJson(redactAuditArgs(value));
}

function redactAuditArgs(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(redactAuditArgs);
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = SENSITIVE_AUDIT_FIELD_NAMES.has(key)
      ? AUDIT_REDACTED
      : redactAuditArgs(entry);
  }
  return out;
}

class RpcBodyTooLargeError extends Error {}

async function readLimitedJson(req: Request, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new RpcBodyTooLargeError();
  }

  if (!req.body) return null;

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new RpcBodyTooLargeError();
    }
    chunks.push(value);
  }

  try {
    return JSON.parse(new TextDecoder().decode(concatChunks(chunks, total)));
  } catch {
    return null;
  }
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
