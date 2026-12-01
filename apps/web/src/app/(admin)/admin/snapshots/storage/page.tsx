import { requireAdmin } from "@/lib/auth-guards";
import { REGENERABLE_CACHE_RULES } from "@beacon/shared/backup-capture-service";

import { StorageCard } from "../storage-card";
import { CaptureCard } from "../capture-card";
import { RemoteStorageCard } from "../remote-storage-card";
import { loadCapture, loadEngine, loadRemotes } from "../loaders";

export const dynamic = "force-dynamic";

// The Storage tab — how bytes are stored locally (engine + encryption), what's
// captured (skip regenerable mod caches without touching real save data), and
// the offsite copies plus the recovery path back from them.
export default async function SnapshotsStoragePage() {
  const me = await requireAdmin();

  const [engine, capture, remotes] = await Promise.all([
    loadEngine(me.session.user.id),
    loadCapture(me.session.user.id),
    loadRemotes(me.session.user.id),
  ]);

  return (
    <div className="space-y-6">
      {engine ? <StorageCard engine={engine} /> : null}
      <CaptureCard
        capture={capture}
        rules={REGENERABLE_CACHE_RULES.map((r) => ({
          id: r.id,
          label: r.label,
          description: r.description,
        }))}
      />
      <RemoteStorageCard remotes={remotes} />
    </div>
  );
}
