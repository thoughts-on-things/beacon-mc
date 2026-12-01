import type { ModProviderId } from "@beacon/shared/mod-provider";

import type {
  ModDependencySuggestion,
  ModsResolution,
  ModWarning,
} from "@/app/(admin)/admin/server/mods/types";

// One staged server mod, the selection's unit of truth in the editor. Carries
// optimistic metadata (title/icon/version) captured when it was staged so a
// row renders instantly, before the dependency-aware resolver enriches it.
export type StagedServerMod = {
  // The source the mod was staged from; part of its identity (the same
  // slug on two providers is two different mods).
  provider: ModProviderId;
  slug: string;
  title: string;
  iconUrl: string | null;
  versionId: string | null;
  versionNumber: string | null;
  description: string;
};

// Selection identity within the editor — mirrors `serverModKey` in
// @beacon/shared/server-mods-service.
export function stagedModKey(
  mod: Pick<StagedServerMod, "provider" | "slug">,
): string {
  return `${mod.provider}:${mod.slug.toLowerCase()}`;
}

export type ServerModSeverity = "error" | "warning";

// A staged mod resolved against the live target: real metadata, the
// compatibility warnings scoped to it, and the staged mods that require it
// (so a dependency can't be removed out from under its dependent).
export type ServerModRow = {
  provider: ModProviderId;
  slug: string;
  title: string;
  iconUrl: string | null;
  versionId: string | null;
  versionNumber: string | null;
  description: string;
  pinned: boolean;
  warnings: ModWarning[];
  // Titles of staged mods whose pinned version requires this one. Non-empty
  // ⇒ this row is an (auto-added) dependency.
  requiredBy: string[];
};

export type ServerModView = {
  rows: ServerModRow[];
  // The reconciled dependency graph: every project required by a staged mod,
  // whether it's already in the selection or proposed for it.
  dependencies: ModDependencySuggestion[];
  // Missing required dependencies the resolver couldn't auto-pin (the editor
  // auto-adds the `resolved` ones; these need a manual pick or are unknown).
  unresolvableDependencies: ModDependencySuggestion[];
  // Shared dependencies where the requirers disagree on an exact version — the
  // resolver picked one, but the operator should confirm.
  conflicts: ModDependencySuggestion[];
  total: number;
  dependencyCount: number;
  issueCount: number;
  status: "clean" | "warnings" | "errors" | "unknown";
};

// Severity split mirrors the catalog warnings banner: a hard "won't load"
// problem is an error; a "might not" or "should pin" is a warning. The
// dependency-shaped warnings (missing / conflict) are represented through the
// dependency graph instead, so they're excluded here to avoid double-counting.
export function warningSeverity(kind: ModWarning["kind"]): ServerModSeverity | null {
  switch (kind) {
    case "loader-mismatch":
    case "server-side-unsupported":
    case "unresolved":
    case "duplicate":
      return "error";
    case "version-mismatch":
    case "unpinned":
      return "warning";
    case "missing-dependency":
    case "dependency-version-conflict":
      return null;
  }
}

export function buildServerModView(
  staged: StagedServerMod[],
  resolution: ModsResolution | null,
): ServerModView {
  const entryByKey = new Map<
    string,
    ModsResolution["entries"][number]
  >();
  const projectIdByKey = new Map<string, string>();
  const warningsBySlug = new Map<string, ModWarning[]>();

  if (resolution) {
    for (const entry of resolution.entries) {
      const key = stagedModKey(entry.entry);
      entryByKey.set(key, entry);
      if (entry.project) projectIdByKey.set(key, entry.project.projectId);
    }
    // Warnings carry only the slug; within one selection a cross-provider
    // slug collision would share the badge row — acceptable for display.
    for (const warning of resolution.warnings) {
      const key = warning.slug.toLowerCase();
      const list = warningsBySlug.get(key);
      if (list) list.push(warning);
      else warningsBySlug.set(key, [warning]);
    }
  }

  // projectId → titles of staged mods whose version requires it.
  const requirersByProjectId = new Map<string, Set<string>>();
  if (resolution) {
    for (const entry of resolution.entries) {
      const requirerTitle = entry.project?.title ?? entry.entry.slug;
      for (const dep of entry.version?.dependencies ?? []) {
        if (dep.dependencyType !== "required" || !dep.projectId) continue;
        const set = requirersByProjectId.get(dep.projectId) ?? new Set();
        set.add(requirerTitle);
        requirersByProjectId.set(dep.projectId, set);
      }
    }
  }

  const rows: ServerModRow[] = staged.map((mod) => {
    const key = stagedModKey(mod);
    const entry = entryByKey.get(key);
    const project = entry?.project ?? null;
    const version = entry?.version ?? null;
    const projectId = projectIdByKey.get(key);
    const title = project?.title ?? mod.title;
    const requiredBy = projectId
      ? [...(requirersByProjectId.get(projectId) ?? [])].filter(
          (t) => t.toLowerCase() !== title.toLowerCase(),
        )
      : [];
    return {
      provider: mod.provider,
      slug: mod.slug,
      title,
      iconUrl: project?.iconUrl ?? mod.iconUrl,
      versionId: mod.versionId,
      versionNumber: version?.versionNumber ?? mod.versionNumber,
      description: project?.description ?? mod.description,
      pinned: Boolean(mod.versionId),
      warnings: warningsBySlug.get(mod.slug.toLowerCase()) ?? [],
      requiredBy,
    };
  });

  // Server-only surfaces drop client-only dependency nodes: a `server_side:
  // unsupported` library a mod requires is the client pack's concern, not a
  // server dependency to reconcile, auto-add, or flag missing.
  const dependencies = (resolution?.dependencies ?? []).filter(
    (dep) => dep.serverSide !== "unsupported",
  );
  const unresolvableDependencies = dependencies.filter(
    (dep) => dep.resolution !== "resolved",
  );
  const conflicts = dependencies.filter((dep) => dep.conflict !== null);

  const dependencyCount = rows.filter((r) => r.requiredBy.length > 0).length;

  let errorCount = 0;
  let warningCount = 0;
  for (const row of rows) {
    for (const w of row.warnings) {
      const severity = warningSeverity(w.kind);
      if (severity === "error") errorCount += 1;
      else if (severity === "warning") warningCount += 1;
    }
  }
  // Each problematic dependency node — unresolvable OR in conflict — is one
  // issue to act on; count distinct nodes so a node that is somehow both isn't
  // tallied twice.
  errorCount += dependencies.filter(
    (dep) => dep.resolution !== "resolved" || dep.conflict !== null,
  ).length;

  const status: ServerModView["status"] =
    resolution === null
      ? staged.length === 0
        ? "clean"
        : "unknown"
      : errorCount > 0
        ? "errors"
        : warningCount > 0
          ? "warnings"
          : "clean";

  return {
    rows,
    dependencies,
    unresolvableDependencies,
    conflicts,
    total: rows.length,
    dependencyCount,
    issueCount: errorCount + warningCount,
    status,
  };
}
