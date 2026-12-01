import type { MiddlewareHandler } from "hono";
import { createHash, timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";

// Constant-time string comparison to avoid timing-distinguishing the token.
function timingSafeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return nodeTimingSafeEqual(left, right) && a.length === b.length;
}

export function bearerAuth(token: string): MiddlewareHandler {
  if (!token) {
    throw new Error("ADMIN_RPC_TOKEN must be a non-empty string");
  }
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const expected = `Bearer ${token}`;
    if (!timingSafeEqual(header, expected)) {
      return c.json(
        {
          ok: false,
          auditId: null,
          error: { code: "UNAUTHORIZED", message: "invalid bearer token" },
        },
        401,
      );
    }
    await next();
  };
}
