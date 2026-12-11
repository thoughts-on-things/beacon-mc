import { apiError, apiJson, authenticate, engineError } from "@/lib/config-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/v1/operations/<id>[?since=<seq>] — a long-running operation (a
// loadout apply's backup + restart) and its log, for `beacon config apply
// --wait` to follow.
export async function GET(
  req: Request,
  route: { params: Promise<{ id: string }> },
): Promise<Response> {
  const ctx = authenticate(req);
  if (ctx instanceof Response) return ctx;
  const { id } = await route.params;
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return apiError(400, "BAD_REQUEST", "Invalid operation id");
  const sinceRaw = Number(new URL(req.url).searchParams.get("since") ?? "");
  const since = Number.isInteger(sinceRaw) && sinceRaw >= 0 ? sinceRaw : undefined;
  try {
    const result = await ctx.rpc("operations.get", { id, ...(since !== undefined ? { since } : {}) });
    if (!result.operation) return apiError(404, "NOT_FOUND", "No such operation");
    return apiJson(result);
  } catch (err) {
    return engineError(err);
  }
}
