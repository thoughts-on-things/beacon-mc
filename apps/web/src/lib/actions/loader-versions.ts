"use server";

import type { VerbOutput } from "@beacon/shared/rpc";

import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";

export type LoaderVersions = VerbOutput<"loader.versions">;

/** Versions to suggest for a loader (default: the live one), or null when unknown. */
export async function fetchLoaderVersions(loaderId?: string): Promise<LoaderVersions | null> {
  const me = await requireAdmin();
  try {
    return await rpc.call(
      "loader.versions",
      loaderId ? { loaderId } : {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
  } catch {
    return null;
  }
}
