"use client";

import * as React from "react";

import {
  MOD_PROVIDERS,
  modProviderLabel,
  type ModProviderId,
} from "@beacon/shared/mod-provider";
import type { ProviderOption } from "@/components/project-browser";

// Modrinth needs no configuration, so it is the safe fallback while the
// availability fetch is in flight (or if it fails): the picker simply
// doesn't offer the other sources yet.
const FALLBACK: readonly ProviderOption[] = [
  {
    id: "modrinth" as ModProviderId,
    label: modProviderLabel("modrinth"),
    available: true,
    hint: null,
  },
];

// Runtime provider availability for the picker (the `mods.providers`
// verb via its proxy route). Registration is static — MOD_PROVIDERS —
// but whether CurseForge is usable depends on the beacon's CF_API_KEY,
// which only the RPC layer can see. One fetch per mount; errors degrade
// to Modrinth-only rather than blocking the browse UI.
// `playerInstallable` limits the list to sources players can install from
// (client packs): the custom library is server-only.
export function useModProviders(
  options: { playerInstallable?: boolean } = {},
): readonly ProviderOption[] {
  const playerOnly = options.playerInstallable === true;
  const [providers, setProviders] =
    React.useState<readonly ProviderOption[]>(FALLBACK);

  React.useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/mods/providers", {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`providers fetch failed: ${res.status}`);
        return (await res.json()) as { providers: ProviderOption[] };
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        // Guard against a malformed payload: the picker must always offer
        // at least Modrinth.
        if (Array.isArray(data.providers) && data.providers.length > 0) {
          setProviders(data.providers);
        }
      })
      .catch(() => {
        // Fallback already in place.
      });
    return () => controller.abort();
  }, []);

  // Keep registry order stable regardless of payload order.
  return React.useMemo(() => {
    const byId = new Map(providers.map((p) => [p.id, p] as const));
    return MOD_PROVIDERS.filter((info) => !playerOnly || info.playerInstallable).map(
      (info) =>
        byId.get(info.id) ?? {
          id: info.id,
          label: info.label,
          available: false,
          hint: null,
        },
    );
  }, [providers, playerOnly]);
}
