import { applyConfig } from "@beacon/shared/config";
import { apiJson, authenticate, engineError, readConfigBody } from "@/lib/config-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/v1/config/apply { config, source?, planHash? } — apply the
// document. With planHash (from a plan), refuses with 409 PLAN_CHANGED when the
// beacon moved since. Needs an admin token. Returns
// the plan it applied and any server restart operations to follow
// (GET /api/v1/operations/<id>). `source` (e.g. the repo URL) is shown next to
// managed sections in the dashboard.
export async function POST(req: Request): Promise<Response> {
  const ctx = authenticate(req, "admin");
  if (ctx instanceof Response) return ctx;
  const input = await readConfigBody(req);
  if (input instanceof Response) return input;
  const source = typeof input.body.source === "string" ? input.body.source.slice(0, 500) : undefined;
  const planHash = typeof input.body.planHash === "string" ? input.body.planHash.slice(0, 64) : undefined;
  try {
    return apiJson(await applyConfig(ctx.rpc, input.config, { source, planHash }));
  } catch (err) {
    return engineError(err);
  }
}
