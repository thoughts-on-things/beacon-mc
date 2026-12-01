import { NextResponse } from "next/server";
import { requireApprovedUser } from "@/lib/auth-guards";
import { getWorldPulse } from "@/lib/server-pulse";
import { getMinecraftStatus } from "@/lib/server-status";

export const dynamic = "force-dynamic";

// Lean poll target for the map HUD: world pulse + an explicit liveness
// flag. The full /api/live also gathers presence and the activity feed,
// which the HUD never reads — this route skips that work.
export async function GET() {
  await requireApprovedUser();
  const [pulse, status] = await Promise.all([
    getWorldPulse(),
    getMinecraftStatus(),
  ]);
  return NextResponse.json({ pulse, online: status.status === "online" });
}
