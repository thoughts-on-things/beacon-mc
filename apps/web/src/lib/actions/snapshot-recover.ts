"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { SnapshotManifest } from "@beacon/shared/snapshot-manifest";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage, isRedirectError } from "./_shared";

// A bare S3 connection the operator enters on a fresh host. Mirrors
// remoteConnectionSchema on the server.
export type RemoteConnection = {
  provider: "AWS" | "Cloudflare" | "Backblaze" | "Wasabi" | "Other";
  bucket: string;
  endpoint: string;
  region: string;
  prefix: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export type BrowseResult =
  | { ok: true; snapshots: SnapshotManifest[] }
  | { ok: false; error: string };

// Lists the snapshots stored in a bucket (manifest sidecars only, no password).
export async function browseRemoteSnapshots(
  connection: RemoteConnection,
): Promise<BrowseResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call("snapshot.remotes.browse", connection, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    return { ok: true, snapshots: res.snapshots };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

// Lists the snapshots stored in an already-configured remote (by id). The
// stored secret never reaches the browser, so the server loads it.
export async function browseSavedSnapshots(
  remoteId: string,
): Promise<BrowseResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "snapshot.remotes.browseSaved",
      { id: remoteId },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return { ok: true, snapshots: res.snapshots };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

// Restores a snapshot from an already-configured remote onto this host. No
// connection or repository password is re-entered. On success, redirects to the
// operation stream; errors come back inline.
export async function restoreFromSaved(input: {
  remoteId: string;
  snapshotId: string;
  restoreWorld: boolean;
  restoreConfig: boolean;
  safetySnapshot: boolean;
  reconcileLoadout: boolean;
}): Promise<{ ok: false; error: string }> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call("snapshot.restoreFromSaved", input, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/snapshots");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: errorMessage(err) };
  }
  return { ok: false, error: "unreachable" };
}

// Restores a snapshot from the bucket onto this host. On success, redirects to
// the operation stream (so the caller never returns); errors come back inline.
export async function restoreFromRemote(input: {
  connection: RemoteConnection;
  repoPassword: string;
  encrypted: boolean;
  snapshotId: string;
  restoreWorld: boolean;
  restoreConfig: boolean;
  safetySnapshot: boolean;
  reconcileLoadout: boolean;
}): Promise<{ ok: false; error: string }> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "snapshot.restoreFromRemote",
      {
        ...input.connection,
        repoPassword: input.repoPassword,
        encrypted: input.encrypted,
        snapshotId: input.snapshotId,
        restoreWorld: input.restoreWorld,
        restoreConfig: input.restoreConfig,
        safetySnapshot: input.safetySnapshot,
        reconcileLoadout: input.reconcileLoadout,
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/snapshots");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: errorMessage(err) };
  }
  return { ok: false, error: "unreachable" };
}
