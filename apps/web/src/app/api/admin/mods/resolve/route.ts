import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only resolver proxy. Takes a `MODRINTH_PROJECTS` string and an
// optional loader/MC target, and returns the dependency-aware resolution
// (enriched entries + compatibility warnings + missing required deps).
// POST because the selection string is too long for a query param to be
// comfortable; the body stays small and structured.
export async function POST(req: Request): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new NextResponse("forbidden", { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new NextResponse("invalid body", { status: 400 });
  }
  const input = body as {
    modsEnv?: unknown;
    loaderId?: unknown;
    mcVersion?: unknown;
  };
  const modsEnv = typeof input.modsEnv === "string" ? input.modsEnv : "";
  if (modsEnv.length > 4000) {
    return new NextResponse("selection too long", { status: 400 });
  }
  const loaderId =
    typeof input.loaderId === "string" && input.loaderId.length <= 40
      ? input.loaderId
      : undefined;
  const mcVersion =
    typeof input.mcVersion === "string" && input.mcVersion.length <= 40
      ? input.mcVersion
      : undefined;

  try {
    const result = await rpc.call(
      "mods.resolveSelection",
      {
        modsEnv,
        ...(loaderId ? { loaderId } : {}),
        ...(mcVersion ? { mcVersion } : {}),
      },
      { userId: me.session.user.id, requestId: randomUUID() },
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message.slice(0, 200) }, { status: 502 });
  }
}
