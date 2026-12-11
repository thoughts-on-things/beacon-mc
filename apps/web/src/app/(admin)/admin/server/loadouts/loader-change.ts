// Loader-change consequences for the activate/apply dialogs.
//
// Under the loadouts-as-source-of-truth model there is no separate
// "switch loader" action: changing the loader means editing a loadout's
// TYPE and applying it. When an activate/apply would change the loader
// kind, the confirm dialog still owes the operator the same heads-up the
// old destructive loader-switch card gave — plugins/mods don't carry
// across loader kinds, and the previous loader's jars are wiped. This pure
// helper computes that from the running loader and a loadout's env.

import {
  SERVER_LOADERS,
  getLoaderById,
  getLoaderByType,
  loaderRuntime,
  loaderSwitchNeedsWorldMigration,
  type ServerLoader,
} from "@beacon/shared/server-loader";

export type LoaderChange = {
  from: ServerLoader;
  to: ServerLoader;
  /** The loaders differ in kind (plugin ↔ mod ↔ vanilla) — the destructive case. */
  kindChanges: boolean;
  /** A world written by `from` can't be loaded by `to` (Bukkit-family →
   *  vanilla-family). Applying this on an existing world is blocked server-side
   *  unless the loadout targets a fresh world; the reverse (vanilla → Paper) is
   *  a supported conversion and stays false. */
  needsWorldMigration: boolean;
};

const FALLBACK_LOADER = SERVER_LOADERS[1]!; // paper

// The loader transition applying `loadoutEnv` would cause, or null when the
// loadout keeps the running loader.
export function resolveLoaderChange(
  runningLoaderId: string,
  loadoutEnv: Record<string, string>,
): LoaderChange | null {
  const from = getLoaderById(runningLoaderId) ?? FALLBACK_LOADER;
  const to =
    (loadoutEnv.TYPE ? getLoaderByType(loadoutEnv.TYPE) : undefined) ?? from;
  if (to.id === from.id) return null;
  return {
    from,
    to,
    kindChanges: from.kind !== to.kind,
    needsWorldMigration: loaderSwitchNeedsWorldMigration(from, to),
  };
}

// Plain-language list of what doesn't carry over, for the confirm dialog.
export function loaderChangeConsequences(change: LoaderChange): string[] {
  const { from, to, kindChanges } = change;
  const out: string[] = [];
  if (kindChanges) {
    const fromUnit = from.installDir ?? "server content";
    out.push(
      `Plugins and mods don't carry across loader kinds: the current ${from.label} ${fromUnit} won't load on ${to.label}.`,
    );
  }
  out.push(
    `Only this loadout's declared mods are installed on ${to.label}; the previous loader's jars are wiped on the next boot.`,
  );
  out.push(
    "Blocks or items added by the previous loader's mods may fail to load; affected chunks can error or revert.",
  );
  const runtime = loaderRuntime(to);
  if (runtime.caveat && runtime.id !== loaderRuntime(from).id) {
    out.push(runtime.caveat);
  }
  return out;
}
