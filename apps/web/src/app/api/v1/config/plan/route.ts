import { planConfig } from "@beacon/shared/config";
import { apiJson, authenticate, engineError, readConfigBody } from "@/lib/config-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/v1/config/plan { config } — what applying the document would
// change. Reads only; changes nothing.
export async function POST(req: Request): Promise<Response> {
  const ctx = authenticate(req);
  if (ctx instanceof Response) return ctx;
  const input = await readConfigBody(req);
  if (input instanceof Response) return input;
  try {
    return apiJson({ plan: await planConfig(ctx.rpc, input.config) });
  } catch (err) {
    return engineError(err);
  }
}
