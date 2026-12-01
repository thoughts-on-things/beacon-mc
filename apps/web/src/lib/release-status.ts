import "server-only";
import { rpc } from "./rpc";
import type { CurrentUser } from "./session";

export type ReleaseStatus = Awaited<ReturnType<typeof fetchReleaseStatus>>;

function fetchReleaseStatus(me: CurrentUser) {
  return rpc.call(
    "system.releaseStatus",
    {},
    { userId: me.session.user.id, requestId: crypto.randomUUID() },
  );
}

// Safe for the nav chrome: any failure collapses to null so an outage never
// breaks page render.
export async function getReleaseStatusSafe(
  me: CurrentUser,
): Promise<ReleaseStatus | null> {
  try {
    return await fetchReleaseStatus(me);
  } catch {
    return null;
  }
}
