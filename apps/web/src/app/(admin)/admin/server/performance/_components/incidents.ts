// Maps the real `operations` rows into the incidents/events timeline. Pure and
// client-safe (only a `type` import from the server module, which is erased),
// so it runs after the server component hands the operations array over.

import type { Operation } from "@/lib/operations";
import { C } from "./palette";

export type IncidentItem = {
  id: string;
  at: number;
  active: boolean;
  color: string;
  sevLabel: string;
  title: string;
  detail?: string;
  durationLabel?: string;
};

const COLORS: Record<"danger" | "warn" | "ok" | "faint", string> = {
  danger: C.danger,
  warn: C.warn,
  ok: C.accent,
  faint: C.faint,
};

const KIND_LABEL: Record<string, string> = {
  "lifecycle.restart": "Restart",
  "lifecycle.stop": "Stop",
  "lifecycle.start": "Start",
  "lifecycle.recreate": "Recreate",
  "snapshot.create": "Backup",
  "snapshot.restore": "Restore",
  "snapshot.offsiteSync": "Offsite copy",
  "mods.apply": "Mods apply",
  "loader.switch": "Loader switch",
  "worlds.activate": "World switch",
  "loadout.activate": "Loadout",
};

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

export function toIncidents(operations: Operation[]): IncidentItem[] {
  return operations.map((op) => {
    const active = op.status === "running" || op.status === "queued";
    const kindLabel = KIND_LABEL[op.kind] ?? op.kind;
    const at = (op.endedAt ?? op.startedAt ?? op.createdAt).getTime();

    let color = COLORS.faint;
    let sevLabel = "EVENT";
    let title = kindLabel;
    let detail: string | undefined;
    let durationLabel: string | undefined;

    if (op.status === "failed") {
      color = COLORS.danger;
      sevLabel = "FAILED";
      title = `${kindLabel} failed`;
      detail = op.errorMessage ?? "The operation did not complete.";
    } else if (active) {
      color = COLORS.warn;
      sevLabel = op.status === "queued" ? "QUEUED" : "RUNNING";
      title = `${kindLabel} in progress`;
      detail = op.phase ? `Phase: ${op.phase}` : undefined;
      durationLabel = "ongoing";
    } else if (op.status === "canceled") {
      color = COLORS.faint;
      sevLabel = "CANCELED";
      title = `${kindLabel} canceled`;
    } else {
      // succeeded
      color = COLORS.ok;
      sevLabel = "DONE";
      title = `${kindLabel} completed`;
      if (op.startedAt && op.endedAt) {
        durationLabel = fmtDuration(op.endedAt.getTime() - op.startedAt.getTime());
      }
    }

    return { id: op.id, at, active, color, sevLabel, title, detail, durationLabel };
  });
}
