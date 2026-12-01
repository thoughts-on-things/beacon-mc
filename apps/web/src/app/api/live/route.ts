import { NextResponse } from "next/server";
import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerPresence } from "@/lib/presence";
import { getWorldPulse } from "@/lib/server-pulse";
import { getRecentActivity } from "@/lib/activity";
import { getMinecraftStatus } from "@/lib/server-status";

export const dynamic = "force-dynamic";

// One request backs the whole home dashboard: live presence, the activity
// feed, the world pulse, and the live MC version (from the server-list
// ping, since the running container can drift from the .env-seeded
// MC_VERSION). Replaces separately polled endpoints with one poll per cycle.
export async function GET() {
  await requireApprovedUser();
  const [presence, pulse, status] = await Promise.all([
    getServerPresence(),
    getWorldPulse(),
    getMinecraftStatus(),
  ]);
  const liveVersion =
    status.status === "online" ? (status.version.name ?? null) : null;
  return NextResponse.json({
    presence,
    pulse,
    activity: getRecentActivity(),
    liveVersion,
  });
}
