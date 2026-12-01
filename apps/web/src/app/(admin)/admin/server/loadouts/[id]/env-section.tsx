"use client";

import * as React from "react";

import {
  ALL_CURATED_KEYS,
  ManagedEnvForm,
  type RawEntry,
} from "@/components/managed-env-form";
import {
  isAllowedEnvKey,
  isProtectedEnvKey,
  WORLD_CREATE_ENV_KEYS,
  type ManagedEnvKey,
} from "@beacon/shared/server-env-spec";

// Declarative env editor for a loadout: same form fields the live
// settings page uses, but with no container values to compare against.
// Empty fields read as "use .env default"; the loadout's saved env is
// the source of truth on its own.
//
// The advanced editor accepts arbitrary itzg env vars the curated form
// doesn't cover. MODRINTH_PROJECTS lives on the loadout's modsEnv field, and
// the world-generation keys (LEVEL, SEED, world type, hardcore, structures)
// are owned by the world the loadout points at (its worldName), not bundled
// into its env — so they're all excluded here too.
const HIDDEN_KEYS = new Set<string>([
  ...WORLD_CREATE_ENV_KEYS,
  "MODRINTH_PROJECTS",
]);

export function EnvSection({
  env,
  onChange,
  mcVersion,
}: {
  env: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  // The loadout's effective Minecraft version (its VERSION pin, falling back
  // to live). Filters the form to settings that exist on that release.
  mcVersion: string;
}) {
  // The form needs both the curated values map and the advanced rows.
  // Both flow back to the parent as a single combined env map: empty
  // values get stripped on save by `buildLoadout`.
  const curatedValues = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const key of ALL_CURATED_KEYS) {
      out[key] = env[key] ?? "";
    }
    return out;
  }, [env]);

  const rawInitial = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) {
      if (HIDDEN_KEYS.has(k.toUpperCase())) continue;
      if (isAllowedEnvKey(k)) continue; // curated, owned by the form
      if (isProtectedEnvKey(k)) continue;
      if (v === "") continue;
      out[k] = v;
    }
    return out;
  }, [env]);

  // The advanced editor rows. We mirror them to local state so each row
  // has a stable id while keys/values flow back to the parent on every
  // change.
  const [rawEntries, setRawEntries] = React.useState<RawEntry[]>(() =>
    Object.entries(rawInitial).map(([key, value]) => ({
      id:
        typeof globalThis.crypto?.randomUUID === "function"
          ? globalThis.crypto.randomUUID()
          : `raw-${Math.random().toString(36).slice(2, 10)}`,
      key,
      value,
    })),
  );

  function handleCuratedChange(envKey: ManagedEnvKey, value: string) {
    const next = { ...env };
    if (value === "") {
      delete next[envKey];
    } else {
      next[envKey] = value;
    }
    // Strip any raw entries that collide with the curated key — the
    // curated value wins.
    const upper = envKey.toUpperCase();
    setRawEntries((prev) =>
      prev.filter((e) => e.key.trim().toUpperCase() !== upper),
    );
    onChange(next);
  }

  function handleRawChange(nextRows: RawEntry[]) {
    setRawEntries(nextRows);
    // Rebuild env: every allowlisted key passes through untouched — that
    // covers the curated form fields AND the dedicated-flow keys (TYPE /
    // VERSION / loader versions) the raw editor doesn't own. Rebuilding from
    // curated keys alone used to silently drop the loader pins from the
    // draft whenever a raw row changed. Raw rows then replace the old raw
    // mappings.
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined || v === "") continue;
      if (isAllowedEnvKey(k)) next[k] = v;
    }
    for (const row of nextRows) {
      const k = row.key.trim();
      if (!k) continue;
      if (HIDDEN_KEYS.has(k.toUpperCase())) continue;
      // The form surfaces errors inline; we still write the row so the
      // operator's intent persists in the loadout. Verb-side validation
      // is the safety net.
      next[k] = row.value;
    }
    onChange(next);
  }

  return (
    <ManagedEnvForm
      values={curatedValues}
      initial={curatedValues}
      onChange={handleCuratedChange}
      rawEntries={rawEntries}
      onRawChange={handleRawChange}
      initialRaw={rawInitial}
      hiddenKeys={HIDDEN_KEYS}
      mcVersion={mcVersion}
    />
  );
}
