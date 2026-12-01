"use server";

import { revalidatePath } from "next/cache";
import type { VerbOutput } from "@beacon/shared/rpc";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

export type EngineConfig = VerbOutput<"snapshot.engine.get">;

// Persists the engine choice + encryption toggle. The response may carry a
// freshly-minted repo password (revealed once) when encryption is enabled.
export async function saveEngine(input: {
  engine: "restic" | "tar";
  encrypted: boolean;
}): Promise<{ ok: true; config: EngineConfig } | { ok: false; error: string }> {
  const me = await requireAdmin();
  try {
    const config = await rpc.call("snapshot.engine.set", input, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/snapshots");
    return { ok: true, config };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

// Reveals (and, if needed, mints) the restic repository password so the admin
// can store it for disaster recovery.
export async function revealRepoPassword(): Promise<
  { ok: true; encrypted: boolean; password: string } | { ok: false; error: string }
> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "snapshot.engine.revealPassword",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return { ok: true, encrypted: res.encrypted, password: res.password };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

// Repairs access to an existing local restic repository after the saved engine
// settings were lost or poisoned. admin-rpc verifies the supplied settings
// unlock the repo before saving them.
export async function repairEngineAccess(input: {
  encrypted: boolean;
  password: string;
}): Promise<{ ok: true; config: EngineConfig } | { ok: false; error: string }> {
  const me = await requireAdmin();
  try {
    const config = await rpc.call("snapshot.engine.repairAccess", input, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/snapshots");
    return { ok: true, config };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
