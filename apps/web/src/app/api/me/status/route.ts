import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Polled by /pending so the page can transition the moment the admin
// approves. Cheap (one cookie parse + one indexed SELECT) and only fires
// for signed-in users.
export async function GET(): Promise<Response> {
  const me = await getCurrentUser();
  if (!me) {
    return NextResponse.json({ status: "signed-out" }, { status: 401 });
  }
  return NextResponse.json({
    status: me.profile.status,
    role: me.profile.role,
  });
}
