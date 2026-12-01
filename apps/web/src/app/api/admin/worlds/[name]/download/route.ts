import { NextResponse } from "next/server";

import { requireEnv } from "@beacon/shared/util";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only world download. `web` can't see the world bytes (only `admin-rpc`
// mounts `./data` + the backup repo), so this authenticates the admin and
// pipes `admin-rpc`'s streaming archive endpoint straight back to the browser —
// the public door for a privileged-side stream. Never buffers: a world can be
// many GB, so the upstream body is forwarded chunk-by-chunk.
const WORLD_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export async function GET(
  req: Request,
  ctx: { params: Promise<{ name: string }> },
): Promise<Response> {
  const me = await getCurrentUser();
  if (
    !me ||
    me.profile.status !== "approved" ||
    me.profile.role !== "admin"
  ) {
    return new NextResponse("forbidden", { status: 403 });
  }

  const { name } = await ctx.params;
  if (!WORLD_NAME.test(name)) {
    return new NextResponse("invalid world name", { status: 400 });
  }

  const snapshot = new URL(req.url).searchParams.get("snapshot");
  const base = requireEnv("ADMIN_RPC_URL").replace(/\/$/, "");
  const query = snapshot ? `?snapshot=${encodeURIComponent(snapshot)}` : "";

  const upstream = await fetch(
    `${base}/server/worlds/${encodeURIComponent(name)}/archive${query}`,
    {
      headers: {
        authorization: `Bearer ${requireEnv("ADMIN_RPC_TOKEN")}`,
        // Forward the authenticated admin so admin-rpc can audit the export.
        "x-beacon-user-id": me.session.user.id,
        "x-beacon-request-id": crypto.randomUUID(),
      },
    },
  );

  if (!upstream.ok || !upstream.body) {
    // admin-rpc returns a plain-text reason (e.g. "take a full snapshot
    // first") with a meaningful status; pass both through to the operator.
    const detail = await upstream.text().catch(() => "");
    return new NextResponse(detail || "world download failed", {
      status: upstream.status || 502,
    });
  }

  return new NextResponse(upstream.body, {
    status: 200,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/gzip",
      "content-disposition":
        upstream.headers.get("content-disposition") ??
        `attachment; filename="${name}.tar.gz"`,
      "cache-control": "no-store",
    },
  });
}
