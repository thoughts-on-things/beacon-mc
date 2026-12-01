import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { readUpgradeStatusSnapshot } from "@/lib/upgrade-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }

  return NextResponse.json(readUpgradeStatusSnapshot(), {
    headers: { "cache-control": "no-store" },
  });
}
