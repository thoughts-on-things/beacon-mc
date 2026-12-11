import { CONFIG_SECTION_KEYS, exportConfig, type ConfigSectionKey } from "@beacon/shared/config";
import { apiError, apiJson, authenticate, engineError } from "@/lib/config-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/v1/config[?sections=loadouts,map] — the beacon's current
// configuration as a complete beacon.yaml document (JSON).
export async function GET(req: Request): Promise<Response> {
  const ctx = authenticate(req);
  if (ctx instanceof Response) return ctx;

  const raw = new URL(req.url).searchParams.get("sections");
  const sections = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const unknown = sections.filter((s) => !(CONFIG_SECTION_KEYS as readonly string[]).includes(s));
  if (unknown.length > 0) {
    return apiError(400, "BAD_REQUEST", `Unknown sections: ${unknown.join(", ")}`);
  }
  try {
    return apiJson({
      config: await exportConfig(ctx.rpc, { sections: sections as ConfigSectionKey[] }),
    });
  } catch (err) {
    return engineError(err);
  }
}
