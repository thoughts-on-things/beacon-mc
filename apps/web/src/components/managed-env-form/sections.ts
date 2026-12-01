// The managed-env editor's sections, derived from the shared settings catalog
// (`@beacon/shared` — most of it generated from itzg + minecraft.wiki). This
// module only maps each catalog category to an icon and keeps the small bits
// of UI logic the form needs (field validation, raw-editor error checks).
//
// Both the live server-settings page (recreates the container on apply) and
// the loadout editor (saves the declared state for later) consume this. Adding
// a setting upstream lights it up in both — no edits here.

import {
  FIELD_RANGES,
  classifyEnvKey,
  isEnforcedEnvKey,
  isValidEnvKeyName,
  settingUnavailableNote,
  settingsByCategory,
  type ManagedEnvKey,
  type ServerSettingDescriptor,
  type SettingCategoryId,
} from "@beacon/shared/server-env-spec";

import {
  Cpu,
  Eye,
  Globe,
  MemoryStick,
  Network,
  Package,
  SlidersHorizontal,
  Sprout,
  Swords,
  type LucideIcon,
} from "lucide-react";

// A form field is just a catalog descriptor. Re-exported under the old name so
// existing importers keep working.
export type FieldDef = ServerSettingDescriptor;
export type FieldKind = ServerSettingDescriptor["kind"];

export interface SectionDef {
  title: string;
  description: string;
  icon: LucideIcon;
  fields: readonly FieldDef[];
}

const CATEGORY_ICONS: Record<SettingCategoryId, LucideIcon> = {
  world: Globe,
  worldgen: Sprout,
  gameplay: Swords,
  performance: Cpu,
  network: Network,
  presentation: Eye,
  resourcepack: Package,
  jvm: MemoryStick,
  advanced: SlidersHorizontal,
};

// Build the section list for a given server version. Settings that don't
// exist on that release (added later / removed earlier) are dropped — unless
// they currently carry a value (`presentKeys`), in which case they stay
// visible so the operator can see and clear them; `fieldUnavailableNote`
// supplies the warning badge text for those.
export function buildSections(options?: {
  mcVersion?: string | null;
  presentKeys?: ReadonlySet<string>;
}): SectionDef[] {
  return settingsByCategory(options)
    .map(({ category, settings }) => ({
      title: category.title,
      description: category.description,
      icon: CATEGORY_ICONS[category.id],
      fields: settings.filter((field) => !isEnforcedEnvKey(field.envKey)),
    }))
    .filter((s) => s.fields.length > 0);
}

// The unfiltered section list (no version context). Kept for callers that
// don't know the server version.
export const SECTIONS: readonly SectionDef[] = buildSections();

// Why a field is inert on the given server version, or null when it applies.
// Rendered as the per-field warning badge.
export function fieldUnavailableNote(
  field: FieldDef,
  mcVersion: string | null | undefined,
): string | null {
  return settingUnavailableNote(field, mcVersion);
}

// Numeric bounds for a field, from the shared FIELD_RANGES spec.
export function numberRange(envKey: string): { min?: number; max?: number } {
  return FIELD_RANGES[envKey] ?? {};
}

// Client-side mirror of the verb-boundary numeric checks in
// `validateEnvOverrides`. Returns an error string, or null when valid. Empty
// means "no override" so it never errors.
export function validateField(field: FieldDef, value: string): string | null {
  if (value === "") return null;
  if (field.kind.type === "number") {
    const n = Number(value.trim());
    if (!Number.isInteger(n)) return "Enter a whole number.";
    const { min, max } = numberRange(field.envKey);
    if (min !== undefined && n < min) return `Must be at least ${min}.`;
    if (max !== undefined && n > max) return `Must be at most ${max}.`;
  }
  return null;
}

export const ALL_CURATED_KEYS: readonly ManagedEnvKey[] = SECTIONS.flatMap((s) =>
  s.fields.map((f) => f.envKey),
);

const CURATED_KEY_SET: ReadonlySet<string> = new Set<string>(ALL_CURATED_KEYS);

// Validation for the advanced (raw) editor's rows. An empty key is an
// incomplete row, not an error: simply ignored. Ownership comes from the one
// shared classifier (`classifyEnvKey`): keys curated in the form route to
// their typed field; world keys to the Worlds page; Beacon-owned keys are
// never settable.
export function computeRawErrors(
  entries: { id: string; key: string; value: string }[],
): Record<string, string> {
  const out: Record<string, string> = {};
  const counts = new Map<string, number>();
  for (const e of entries) {
    const k = e.key.trim();
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const e of entries) {
    const k = e.key.trim();
    if (!k) continue;
    if (!isValidEnvKeyName(k)) {
      out[e.id] = "Not a valid environment variable name.";
      continue;
    }
    const scope = classifyEnvKey(k);
    if (scope === "beacon-protected") {
      out[e.id] = `${k} is protected and can't be set from here.`;
    } else if (scope === "beacon-enforced" || scope === "beacon-internal") {
      out[e.id] = `${k} is managed by Beacon and can't be changed here.`;
    } else if (scope === "world") {
      out[e.id] = `${k} is set per world on the Worlds page, not here.`;
    } else if (scope === "loadout") {
      // Curated keys have a typed field; the rest (TYPE/VERSION, loader
      // versions, MODRINTH_PROJECTS) are managed through dedicated flows.
      out[e.id] = CURATED_KEY_SET.has(k.toUpperCase())
        ? `${k} has a field in the form above: edit it there.`
        : `${k} is managed by Beacon and can't be set as a raw variable.`;
    } else if ((counts.get(k) ?? 0) > 1) {
      out[e.id] = "Duplicate key.";
    }
  }
  return out;
}
