// Which config section a verb call writes, so admin-rpc can refuse dashboard
// edits to a section a `beacon.yaml` manages. Derived from each section's own
// guard list: the section that writes a verb is the one that locks it.

import type { VerbName } from "../rpc/verbs.js";
import { CONFIG_SECTIONS, type ConfigSectionKey } from "./sections.js";

const GUARDS = new Map<VerbName, { section: ConfigSectionKey; when?: (args: unknown) => boolean }[]>();
for (const [section, def] of Object.entries(CONFIG_SECTIONS) as [
  ConfigSectionKey,
  (typeof CONFIG_SECTIONS)[ConfigSectionKey],
][]) {
  for (const guard of def.guards) {
    const list = GUARDS.get(guard.verb) ?? [];
    list.push({ section, when: guard.when });
    GUARDS.set(guard.verb, list);
  }
}

/** The section this call would change, or null when no section owns it. */
export function configSectionForCall(verb: string, args: unknown): ConfigSectionKey | null {
  const guards = GUARDS.get(verb as VerbName);
  if (!guards) return null;
  return guards.find((g) => !g.when || g.when(args))?.section ?? null;
}

/** Every verb some section locks (for docs and tests). */
export function guardedVerbs(): VerbName[] {
  return [...GUARDS.keys()];
}
