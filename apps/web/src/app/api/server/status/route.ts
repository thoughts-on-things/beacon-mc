import { NextResponse } from "next/server";
import { requireApprovedUser } from "@/lib/auth-guards";
import { getMinecraftStatus } from "@/lib/server-status";
import { getServerMaintenance } from "@/lib/operations";

export const dynamic = "force-dynamic";

export async function GET() {
  const me = await requireApprovedUser();
  const [status, maintenance] = await Promise.all([
    getMinecraftStatus(),
    Promise.resolve(getServerMaintenance()),
  ]);
  const httpStatus = status.status === "online" ? 200 : 503;

  if (me.profile.role === "admin") {
    return NextResponse.json({ ...status, maintenance }, { status: httpStatus });
  }

  const playerStatus = {
    status: status.status,
    source: status.source,
    sleeping: status.sleeping,
    stealth: status.stealth,
    checkedAt: status.checkedAt,
    latencyMs: status.latencyMs,
    version: status.version,
    motd: status.motd,
    players: status.players,
    maintenance,
  };
  return NextResponse.json(playerStatus, { status: httpStatus });
}
