// Input validation for the /api/admin/mods/* and /api/admin/client-mods/*
// proxy routes. Caps mirror the RPC verb schemas so a request the route
// accepts never bounces off the verb layer.

import {
  isModProviderId,
  isPlayerModProviderId,
  type ModProviderId,
  type PlayerModProviderId,
} from "@beacon/shared/mod-provider";

export const MOD_SEARCH_LIMIT_DEFAULT = 20;
export const MOD_SEARCH_LIMIT_MAX = 50;
export const MOD_SEARCH_QUERY_MAX = 120;
export const MOD_ID_OR_SLUG_MAX = 120;
export const MOD_MC_VERSION_MAX = 40;
export const MOD_FACET_MAX = 64;
export const MOD_FACET_COUNT_MAX = 20;

export function parseModSearchLimit(raw: string | null): number {
  if (!raw) return MOD_SEARCH_LIMIT_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return MOD_SEARCH_LIMIT_DEFAULT;
  return Math.min(
    Math.max(Math.trunc(n), 1),
    MOD_SEARCH_LIMIT_MAX,
  );
}

export function parseModSearchQuery(raw: string | null): string | null {
  const query = raw?.trim() ?? "";
  if (!query) return "";
  if (query.length > MOD_SEARCH_QUERY_MAX) return null;
  return query;
}

export function parseModIdOrSlug(raw: string): string | null {
  if (!raw || raw.length > MOD_ID_OR_SLUG_MAX) return null;
  return raw;
}

export function parseModMcVersion(raw: string | null): string | null | undefined {
  const version = raw?.trim();
  if (!version) return undefined;
  if (version.length > MOD_MC_VERSION_MAX) return null;
  return version;
}

// Which registered provider a search/detail request targets. Absent ⇒
// undefined (the verb defaults to Modrinth); an unknown value ⇒ null so
// the route can 400 instead of silently searching the wrong catalog.
export function parseModProviderId(
  raw: string | null,
): ModProviderId | null | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  return isModProviderId(value) ? value : null;
}

// The client-pack routes' variant: only sources players can install from.
export function parsePlayerModProviderId(
  raw: string | null,
): PlayerModProviderId | null | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  return isPlayerModProviderId(value) ? value : null;
}

// Splits a comma-separated query param into a bounded list. Per-item
// length cap matches what provider APIs treat as a sane facet value;
// the item cap stops one request from amplifying into a huge facet
// expression upstream.
export function parseModFacetList(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= MOD_FACET_MAX)
    .slice(0, MOD_FACET_COUNT_MAX);
}
