import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";
import { isClientPackLoader } from "@beacon/shared/client-pack";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only client-mod dependency resolver proxy. Given the staged client
// pack (a `MODRINTH_PROJECTS` string) + the client loader/MC version, returns
// the client-side dependencies to auto-stage and the server-only ones to merely
// surface. Owns server-side auth so the editor can resolve dependencies without
// the RPC token. Mirrors /api/admin/client-mods/search.
export async function POST(req: NextRequest): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new NextResponse("forbidden", { status: 403 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new NextResponse("invalid json", { status: 400 });
  }
  const { modsEnv, loader, mcVersion } = (body ?? {}) as {
    modsEnv?: unknown;
    loader?: unknown;
    mcVersion?: unknown;
  };
  if (typeof modsEnv !== "string" || modsEnv.length > 8192) {
    return new NextResponse("invalid modsEnv", { status: 400 });
  }
  if (typeof loader !== "string" || !isClientPackLoader(loader)) {
    return new NextResponse("invalid loader", { status: 400 });
  }
  if (typeof mcVersion !== "string" || !mcVersion.trim() || mcVersion.length > 40) {
    return new NextResponse("invalid mcVersion", { status: 400 });
  }
  if (!modsEnv.trim()) {
    return NextResponse.json({ dependencies: [], serverOnly: [] });
  }
  try {
    const result = await rpc.call(
      "clientMods.resolveDependencies",
      { modsEnv, loader, mcVersion },
      { userId: me.session.user.id, requestId: randomUUID() },
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message.slice(0, 200) }, { status: 502 });
  }
}
