import { z } from "zod";

export const RPC_PROTOCOL_VERSION = 1;

// Caller context that web sends to admin-rpc. admin-rpc re-reads the user
// from its own DB to validate role; the role here is informational, not
// trusted.
export const callerSchema = z.object({
  userId: z.string(),
  requestId: z.string(),
});
export type Caller = z.infer<typeof callerSchema>;

export const requestEnvelopeSchema = z.object({
  args: z.unknown(),
  caller: callerSchema,
});
export type RequestEnvelope = z.infer<typeof requestEnvelopeSchema>;

export const ERROR_CODES = [
  "UNAUTHORIZED",
  "FORBIDDEN",
  "BAD_REQUEST",
  "NOT_FOUND",
  "CONFLICT",
  "INTERNAL",
  "UNAVAILABLE",
  "RATE_LIMITED",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type RpcResponse<T> =
  | { ok: true; result: T; auditId: string | null }
  | {
      ok: false;
      error: { code: ErrorCode; message: string };
      auditId: string | null;
    };
