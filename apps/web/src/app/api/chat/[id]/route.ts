import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth-guards";
import { deleteChat } from "@/lib/chat";

export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const me = await requireAdmin();
  const { id } = await ctx.params;
  const result = deleteChat({
    messageId: id,
    byUserId: me.session.user.id,
  });
  return NextResponse.json(result);
}
