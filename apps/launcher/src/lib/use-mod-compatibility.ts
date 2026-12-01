import { useEffect, useState } from "react";

import type { ClientModEntry } from "@beacon/shared/client-pack";

import {
  resolveModCompatibility,
  type ModCompatibilityReport,
} from "./mod-compatibility";
import type { ModUpdatePolicy } from "./settings";

export type ModCompatibilityState =
  | { status: "idle" | "loading" }
  | { status: "ready"; report: ModCompatibilityReport };

/** Shared React adapter for the pure compatibility resolver. Provider clients
 * cache identical catalog reads, so a confirmation preflight, detail view, and
 * subsequent launch reuse one network result instead of multiplying requests. */
export function useModCompatibility(input: {
  pack: { mods: ClientModEntry[]; loader: string; mcVersion: string } | null;
  policy: ModUpdatePolicy;
  overrides?: Readonly<Record<string, string>>;
}): ModCompatibilityState {
  const [state, setState] = useState<ModCompatibilityState>({ status: "idle" });
  const overridesKey = JSON.stringify(input.overrides ?? {});

  useEffect(() => {
    const pack = input.pack;
    if (!pack || pack.mods.length === 0 || pack.loader === "vanilla") {
      setState({ status: "idle" });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    void resolveModCompatibility({
      mods: pack.mods,
      loader: pack.loader,
      mcVersion: pack.mcVersion,
      policy: input.policy,
      overrides: input.overrides,
    }).then((report) => {
      if (active) setState({ status: "ready", report });
    });
    return () => {
      active = false;
    };
    // The serialized key makes in-place-equivalent records stable while still
    // re-checking immediately after a persisted version choice changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.pack, input.policy, overridesKey]);

  return state;
}
