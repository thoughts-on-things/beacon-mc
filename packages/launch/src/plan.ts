// The pure install diff. Given a fully-resolved install and what's already on
// disk, decide what to download, what to keep, and what to remove. No I/O —
// the orchestrator executes the plan through the file + fetch ports.

import type {
  FileAction,
  InstancePlan,
  LocalFile,
  ResolvedArtifact,
  ResolvedInstance,
} from "./types.js";

/** Files under this prefix are loadout-controlled, so an on-disk file the
 *  resolved install no longer references is a stale mod to remove. Other dirs
 *  (libraries, assets) are shared/content-addressed and are never pruned here —
 *  a leftover library is harmless, and removing one could break another
 *  instance that shares the directory. */
const MANAGED_PREFIX = "mods/";

/**
 * Diff `resolved` against `local`. An artifact is kept when a local file at the
 * same path already matches (by sha1 when both sides have it, else by size);
 * otherwise it's downloaded. Stale mods (local `mods/*` the install no longer
 * lists) are removed.
 */
export function planInstance(
  resolved: ResolvedInstance,
  local: LocalFile[],
): InstancePlan {
  const localByPath = new Map(local.map((f) => [f.path, f]));
  const resolvedPaths = new Set(resolved.artifacts.map((a) => a.path));
  const actions: FileAction[] = [];
  let downloadBytes = 0;

  for (const artifact of resolved.artifacts) {
    const present = localByPath.get(artifact.path);
    if (present && fileMatches(artifact, present)) {
      actions.push({ kind: "keep", artifact });
    } else {
      actions.push({ kind: "download", artifact });
      downloadBytes += artifact.sizeBytes;
    }
  }

  for (const file of local) {
    if (file.path.startsWith(MANAGED_PREFIX) && !resolvedPaths.has(file.path)) {
      actions.push({ kind: "remove", path: file.path });
    }
  }

  const upToDate = !actions.some(
    (a) => a.kind === "download" || a.kind === "remove",
  );
  return { actions, downloadBytes, java: resolved.java, upToDate };
}

/** Whether a local file already satisfies a resolved artifact. Prefers a sha1
 *  match; falls back to an exact size match when a hash isn't available on
 *  both sides. */
function fileMatches(artifact: ResolvedArtifact, local: LocalFile): boolean {
  if (artifact.sha1 && local.sha1) return artifact.sha1 === local.sha1;
  return artifact.sizeBytes === local.sizeBytes;
}
