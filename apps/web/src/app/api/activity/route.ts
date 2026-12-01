import { NextResponse, type NextRequest } from "next/server";
import { requireApprovedUser } from "@/lib/auth-guards";
import { getActivityPage, type ActivityKind } from "@/lib/activity";

export const dynamic = "force-dynamic";

const VALID_KINDS: readonly string[] = [
  "join",
  "leave",
  "death",
  "advancement",
  "broadcast",
];

// Paginated, kind-filterable server-wide activity for the `/today`
// activity stream. Approved-users only: same gate as `/api/live`.
export async function GET(req: NextRequest) {
  await requireApprovedUser();
  const sp = req.nextUrl.searchParams;

  const kindsParam = sp.get("kinds");
  const kinds = kindsParam
    ? kindsParam
        .split(",")
        .map((s) => s.trim())
        .filter((k): k is ActivityKind => VALID_KINDS.includes(k))
    : undefined;

  const beforeTs = sp.get("beforeTs");
  const beforeId = sp.get("beforeId");
  const before = beforeTs && beforeId ? { ts: beforeTs, id: beforeId } : null;

  const limitParam = Number(sp.get("limit"));
  // Cap the client-supplied page size. The service also clamps, but bounding it
  // here keeps a hostile `?limit=1e9` from ever reaching the query layer.
  const limit =
    Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(Math.floor(limitParam), 100)
      : undefined;

  return NextResponse.json(getActivityPage({ kinds, before, limit }));
}
