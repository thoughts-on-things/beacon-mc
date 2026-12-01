import { NextResponse, type NextRequest } from "next/server";
import { CHAT_BODY_MAX } from "@beacon/shared/chat";
import { requireApprovedUser } from "@/lib/auth-guards";
import { ChatValidationError, listChat, sendChat } from "@/lib/chat";
import { checkChatRate } from "@/lib/chat-rate-limit";

export const dynamic = "force-dynamic";

function parseCursor(
  at: string | null,
  id: string | null,
): { createdAt: string; id: string } | null {
  if (!at || !id) return null;
  return { createdAt: at, id };
}

function parseLimit(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return undefined;
  return Math.min(Math.floor(n), 200);
}

export async function GET(req: NextRequest) {
  const me = await requireApprovedUser();
  const sp = req.nextUrl.searchParams;
  const page = listChat({
    viewerRole: me.profile.role,
    limit: parseLimit(sp.get("limit")),
    before: parseCursor(sp.get("beforeAt"), sp.get("beforeId")),
    after: parseCursor(sp.get("afterAt"), sp.get("afterId")),
  });
  return NextResponse.json(page);
}

export async function POST(req: NextRequest) {
  const me = await requireApprovedUser();
  const json = (await req.json().catch(() => null)) as { body?: unknown } | null;
  const body = json && typeof json.body === "string" ? json.body : null;
  if (!body || body.trim().length === 0) {
    return NextResponse.json({ error: "body required" }, { status: 400 });
  }
  if (body.length > CHAT_BODY_MAX * 2) {
    // First-pass cap so we never even normalize a truly oversize payload.
    return NextResponse.json({ error: "body too long" }, { status: 400 });
  }

  const limit = checkChatRate(me.session.user.id);
  if (!limit.ok) {
    return NextResponse.json(
      {
        error: "Too many messages: slow down a touch.",
        code: "RATE_LIMITED",
        retryAfterMs: limit.retryAfterMs,
      },
      {
        status: 429,
        headers: {
          "retry-after": String(Math.ceil(limit.retryAfterMs / 1000)),
        },
      },
    );
  }

  const displayName = me.profile.mcUsername ?? me.session.user.name;
  try {
    const result = await sendChat({
      body,
      authorDisplayName: displayName,
      authorUserId: me.session.user.id,
      authorMcUsername: me.profile.mcUsername,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof ChatValidationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 },
      );
    }
    throw err;
  }
}
