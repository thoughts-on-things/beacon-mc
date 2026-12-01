// Client-side DTO mirror of mods.search + mods.getProject outputs.
// Kept narrower than the verb output so the client component doesn't
// over-import server types and so the JSON the route hands back stays
// stable across server-side refactors.

import type { VerbOutput } from "@beacon/shared/rpc";

export type ProjectHit = VerbOutput<"mods.search">["hits"][number];
export type ProjectVersionHit = VerbOutput<"mods.getProject">["versions"][number];
export type ModsCatalog = VerbOutput<"mods.getCatalog">;
export type ModsCatalogEntry = VerbOutput<"mods.getCatalog">["entries"][number];
export type ModsTarget = VerbOutput<"mods.getCatalog">["target"];
export type ModsHistoryEntry = VerbOutput<"mods.history">["applies"][number];
// A loadout record from loadouts.list, carrying its full saved mod state — the
// unit the mods hub's loadout switcher scopes every surface to.
export type LoadoutSummary = VerbOutput<"loadouts.list">["loadouts"][number];

// One available upgrade for a pinned entry (mods.getCatalog → updates): the
// newest compatible build beyond the current pin. Powers the Updates panel.
export type ModsUpdate = VerbOutput<"mods.getCatalog">["updates"][number];

// Client-pack dependency resolution (clientMods.resolveDependencies): the
// required dependencies a staged client mod pulls in that aren't yet in the
// pack — including loader-required libraries that must ship for the pack to
// launch.
export type ClientDepsResolution = VerbOutput<"clientMods.resolveDependencies">;
export type ClientModDependency = ClientDepsResolution["dependencies"][number];

// Dependency-aware resolution of a server-mod selection (mods.resolveSelection):
// enriched entries + per-slug compatibility warnings + the missing required
// dependencies, each pre-resolved to a version to pin where we can.
export type ModsResolution = VerbOutput<"mods.resolveSelection">;
export type ModsResolutionEntry = ModsResolution["entries"][number];
export type ModWarning = ModsResolution["warnings"][number];
// A node in the reconciled dependency graph: the dependency, every mod that
// requires it (with each requirer's pin), and the reconciled/conflict state.
export type ModDependencySuggestion = ModsResolution["dependencies"][number];
export type ModDependencyRequirer = ModDependencySuggestion["requiredBy"][number];

// The noun the /admin/mods UI uses for an installable unit: "plugin"
// on Bukkit-API (Paper-family) loaders, "mod" on the mod loaders. Driven
// off the active loader's `kind` so every surface stays consistent.
export function modNoun(kind: ModsTarget["loaderKind"]): {
  one: string;
  many: string;
} {
  return kind === "mod"
    ? { one: "mod", many: "mods" }
    : { one: "plugin", many: "plugins" };
}
