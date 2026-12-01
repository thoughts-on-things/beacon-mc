// Server mods that a dedicated Beacon feature owns end-to-end: their presence
// in the loadout is toggled by that feature's own page, not the generic mod
// picker. The pickers render these read-only with a link to where they're
// actually configured, so an operator can't half-remove a feature's mod from
// the loadout and desync it from the feature's own state (e.g. voice left
// "enabled" with its server mod gone).

import {
  DEFAULT_MOD_PROVIDER,
  type ModProviderId,
} from "./mod-provider.js";
import { SPARK_SLUG } from "./spark.js";
import { SIMPLE_VOICE_CHAT_SLUG } from "./voice-chat.js";

export type ManagedServerMod = {
  // The provider the feature installs its mod from. Beacon's managed
  // features ship as Modrinth projects.
  provider: ModProviderId;
  // Provider slug, lower-case.
  slug: string;
  // Human label for the mod.
  label: string;
  // The feature that owns it, woven into "managed by …" copy.
  feature: string;
  // Where the operator adds/removes it.
  manageHref: string;
  // Link text for that destination.
  manageLabel: string;
};

export const MANAGED_SERVER_MODS: readonly ManagedServerMod[] = [
  {
    provider: "modrinth",
    slug: SPARK_SLUG,
    label: "spark",
    feature: "the CPU profiler",
    manageHref: "/admin/server/performance",
    manageLabel: "Manage on Performance",
  },
  {
    provider: "modrinth",
    slug: SIMPLE_VOICE_CHAT_SLUG,
    label: "Simple Voice Chat",
    feature: "voice chat",
    manageHref: "/admin/server/loadouts",
    manageLabel: "Manage on Loadouts",
  },
];

const BY_SLUG = new Map(
  MANAGED_SERVER_MODS.map((mod) => [mod.slug.toLowerCase(), mod] as const),
);

// The feature that owns this slug, or null for a plain operator-managed
// mod. Managed mods are provider-scoped: a same-named project on another
// provider is NOT the feature's mod.
export function managedServerMod(
  slug: string,
  provider: ModProviderId = DEFAULT_MOD_PROVIDER,
): ManagedServerMod | null {
  const managed = BY_SLUG.get(slug.toLowerCase());
  return managed && managed.provider === provider ? managed : null;
}
