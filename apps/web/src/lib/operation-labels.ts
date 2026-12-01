// User-facing labels for in-flight server operations. Lives outside
// `operations.ts` (which is server-only) so the status pill — a client
// component — can render maintenance copy without pulling in the db.
//
// The activity page (`lifecycle-stream.tsx`) keeps its own per-kind phase
// scripts because it needs ordering + icons; these flat maps are the
// friendly, surface-agnostic phrasing for the compact status pill.

export type ServerMaintenance = {
  operationId: string;
  kind: string;
  kindLabel: string;
  phase: string | null;
  phaseLabel: string | null;
  progress: number | null;
  startedAt: string | null;
};

const KIND_LABELS: Record<string, string> = {
  "lifecycle.restart": "Restarting server",
  "lifecycle.stop": "Stopping server",
  "lifecycle.start": "Starting server",
  "lifecycle.recreate": "Updating server",
  "snapshot.create": "Backing up",
  "snapshot.restore": "Restoring backup",
  "snapshot.offsiteSync": "Copying offsite",
  "mods.apply": "Applying mods",
  "loader.switch": "Switching loader",
  "worlds.activate": "Switching world",
  "loadout.activate": "Activating loadout",
};

export function operationKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? "Server update";
}

const PHASE_LABELS: Record<string, string> = {
  warning: "Warning players",
  backup: "Backing up world",
  "safety-snapshot": "Safety snapshot",
  preparing: "Preparing",
  inspecting: "Inspecting",
  flushing: "Flushing world",
  archiving: "Archiving",
  finalizing: "Finalizing backup",
  "writing-manifest": "Writing manifest",
  uploading: "Uploading backup",
  pruning: "Pruning old backups",
  "capturing-config": "Capturing config",
  "applying-config": "Applying config",
  "restoring-world": "Restoring world",
  "applying-mods": "Applying mods",
  "switching-world": "Switching world",
  "applying-loadout": "Applying loadout",
  "switching-loader": "Switching loader",
  stopping: "Stopping",
  removing: "Removing container",
  creating: "Recreating container",
  starting: "Starting",
  "waiting-healthcheck": "Booting",
  "verifying-rcon": "Verifying connection",
  "verifying-stop": "Saving world",
  done: "Ready",
  running: "Working",
};

export function operationPhaseLabel(phase: string | null): string | null {
  if (!phase) return null;
  return PHASE_LABELS[phase] ?? null;
}
