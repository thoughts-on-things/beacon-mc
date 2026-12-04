import { skinProxyResponse } from "@thoughts-on-things/beacon-minecraft/mc-skin";

// Same-origin proxy for a player's raw 64×64 skin PNG, resolved from Mojang's
// own endpoints — no third-party head renderer. @thoughts-on-things/beacon-ui crops the head
// (PlayerFace / MinecraftHead) client-side from this. All logic (resolution +
// layered caching) lives in @beacon/shared so web and atlas share one copy.
export const runtime = "nodejs";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ seed: string }> },
): Promise<Response> {
  const { seed } = await ctx.params;
  return skinProxyResponse(seed);
}
