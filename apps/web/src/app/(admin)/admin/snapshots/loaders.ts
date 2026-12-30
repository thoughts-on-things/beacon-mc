// Shared server-side data loaders for the Snapshots section. The section is
// split across three tab routes (library / schedule / storage); each loads only
// what it renders, so these helpers live here rather than in any one page.

import "server-only";

import type { RedactedRemote } from "@beacon/shared/backup-remotes-service";
import {
  getBackupAnnounce,
  getBackupSchedule,
} from "@beacon/shared/backup-policy-service";
import { db } from "@/db/client";
import { getBackupCaptureConfig } from "@beacon/shared/backup-capture-service";
import type { VerbOutput } from "@beacon/shared/rpc";
import { rpc, RpcError } from "@/lib/rpc";
import type { ScheduleState } from "@/lib/actions/snapshot-schedule";
import type { EngineConfig } from "@/lib/actions/snapshot-engine";
import type { CaptureConfig } from "@/lib/actions/snapshot-capture";

export type SnapshotListing = VerbOutput<"snapshot.list">["snapshots"][number];
export type DiskUsage = VerbOutput<"system.diskUsage">;

export async function loadSnapshots(actingUserId: string): Promise<{
  dir: string | null;
  snapshots: SnapshotListing[];
  error: string | null;
}> {
  try {
    const res = await rpc.call(
      "snapshot.list",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
    return { dir: res.dir, snapshots: res.snapshots, error: null };
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    return { dir: null, snapshots: [], error: msg };
  }
}

export async function loadRemotes(
  actingUserId: string,
): Promise<RedactedRemote[]> {
  try {
    const res = await rpc.call(
      "snapshot.remotes.list",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
    return res.remotes;
  } catch {
    return [];
  }
}

export async function loadEngine(
  actingUserId: string,
): Promise<EngineConfig | null> {
  try {
    return await rpc.call(
      "snapshot.engine.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch {
    return null;
  }
}

export async function loadCapture(
  actingUserId: string,
): Promise<CaptureConfig> {
  try {
    return await rpc.call(
      "snapshot.capture.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch {
    return getBackupCaptureConfig(db);
  }
}

export async function loadDiskUsage(
  actingUserId: string,
): Promise<DiskUsage | null> {
  try {
    return await rpc.call(
      "system.diskUsage",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch {
    return null;
  }
}

export async function loadSchedule(
  actingUserId: string,
): Promise<ScheduleState> {
  try {
    return await rpc.call(
      "snapshot.schedule.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch {
    return {
      schedule: getBackupSchedule(db),
      lastRunAt: null,
      lastStatus: null,
      nextRunAt: null,
      offsiteLastRunAt: null,
      offsiteNextRunAt: null,
    };
  }
}

export async function loadAnnounce(actingUserId: string) {
  try {
    return await rpc.call(
      "snapshot.announce.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] snapshot.announce.get failed:", msg);
    return getBackupAnnounce(db);
  }
}
